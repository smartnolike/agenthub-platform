import hashlib
import io
import tarfile
import uuid

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, utcnow
from app.core.exceptions import AppError
from app.core.storage import get_storage
from app.modules.agents.models import Agent, AgentSkillBinding
from app.modules.iam.deps import (
    RequestContext,
    decrypt_secret,
    require_role,
    resolve_scope_and_tenant,
    validate_secret_access,
)
from app.modules.skills.models import Skill, SkillVersion
from app.modules.skills.parser import (
    discover_skills_in_github_repo,
    extract_uploaded_archive,
    fetch_multiple_skills_from_github,
    fetch_skill_from_github,
    pack_files_to_tar_gz,
    parse_skill_markdown,
    slugify_skill,
)

router = APIRouter(prefix="/skills", tags=["Skill Market"])


class InlineSkillCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    slug: str = Field(min_length=2, max_length=128)
    name: str
    description: str
    content: str
    version_label: str = "1.0.0"
    changelog: str | None = "Initial version"
    tags: list[str] = Field(default_factory=list)


class SkillVersionCreate(BaseModel):
    content: str
    version_label: str
    changelog: str | None = None


class GithubImportRequest(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    slug: str | None = None
    name: str | None = None
    description: str | None = None
    kind: str = Field(default="progressive", pattern="^(inline|progressive)$")
    github_repo_url: str
    github_branch: str | None = None
    github_subpath: str | None = None
    github_secret_id: uuid.UUID | None = None
    version_label: str = "1.0.0"
    tags: list[str] = Field(default_factory=list)


class GithubDiscoverRequest(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    github_repo_url: str
    github_branch: str | None = None
    root_subpath: str = "skills"
    github_secret_id: uuid.UUID | None = None


class GithubBatchSyncItem(BaseModel):
    subpath: str
    slug: str | None = None
    kind: str = Field(default="progressive", pattern="^(inline|progressive)$")


class GithubBatchSyncRequest(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    github_repo_url: str
    github_branch: str | None = None
    root_subpath: str = "skills"
    github_secret_id: uuid.UUID | None = None
    items: list[GithubBatchSyncItem] = Field(min_length=1)


class RollbackRequest(BaseModel):
    version_id: uuid.UUID


async def _get_visible_skill(db: AsyncSession, skill_id: uuid.UUID, ctx: RequestContext) -> Skill:
    skill = await db.get(Skill, skill_id)
    if not skill:
        raise AppError("RESOURCE_NOT_FOUND", "Skill not found", 404)
    if skill.scope == "tenant" and skill.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Skill belongs to another tenant", 403)
    return skill


@router.get("")
async def list_skills(
    q: str | None = Query(default=None),
    kind: str | None = Query(default=None),
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(Skill).where(
        Skill.enabled.is_(True),
        or_(Skill.scope == "global", Skill.tenant_id == ctx.tenant_id),
    )
    if kind:
        stmt = stmt.where(Skill.kind == kind)
    stmt = stmt.order_by(Skill.updated_at.desc())
    skills = list((await db.execute(stmt)).scalars())
    if q:
        ql = q.lower()
        skills = [s for s in skills if ql in s.name.lower() or ql in s.description.lower() or ql in s.slug.lower()]

    return {
        "items": [
            {
                "id": str(s.id),
                "scope": s.scope,
                "slug": s.slug,
                "name": s.name,
                "description": s.description,
                "kind": s.kind,
                "source_type": s.source_type,
                "github_repo_url": s.github_repo_url,
                "github_branch": s.github_branch,
                "github_subpath": s.github_subpath,
                "published_version_id": str(s.published_version_id) if s.published_version_id else None,
                "latest_version_number": s.latest_version_number,
                "tags": s.tags,
                "updated_at": s.updated_at,
            }
            for s in skills
        ]
    }


@router.post("/github/discover")
async def discover_github_skills(
    body: GithubDiscoverRequest,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    """Scan a GitHub repository directory (e.g., master/skills) and list all SKILL.md subdirectories with sync state."""
    resolved_scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    gh_token = None
    if body.github_secret_id:
        await validate_secret_access(
            db,
            body.github_secret_id,
            resource_scope=resolved_scope,
            resource_tenant_id=tenant_id,
            ctx=ctx,
        )
        sec = await decrypt_secret(db, body.github_secret_id, tenant_id, resource_scope=resolved_scope)
        gh_token = sec.get("token") or sec.get("api_key")

    discovered = await discover_skills_in_github_repo(
        body.github_repo_url,
        branch=body.github_branch,
        root_subpath=body.root_subpath,
        github_token=gh_token,
    )

    # Match against existing skills in the target scope to annotate new / update / up_to_date
    stmt = select(Skill).where(Skill.enabled.is_(True), Skill.scope == resolved_scope)
    if resolved_scope == "tenant":
        stmt = stmt.where(Skill.tenant_id == tenant_id)
    existing_skills = list((await db.execute(stmt)).scalars())
    by_slug = {s.slug: s for s in existing_skills}
    by_subpath = {
        (s.github_repo_url or "").rstrip("/").lower() + "::" + (s.github_subpath or "").strip("/"): s
        for s in existing_skills
        if s.source_type == "github"
    }

    pub_ver_ids = [s.published_version_id for s in existing_skills if s.published_version_id]
    commit_by_ver_id: dict[uuid.UUID, str | None] = {}
    if pub_ver_ids:
        v_rows = (await db.execute(select(SkillVersion).where(SkillVersion.id.in_(pub_ver_ids)))).scalars().all()
        commit_by_ver_id = {v.id: v.commit_sha for v in v_rows}

    norm_repo = discovered["repo_url"].rstrip("/").lower()
    enriched: list[dict] = []
    for item in discovered["items"]:
        match = by_subpath.get(f"{norm_repo}::{item['subpath'].strip('/')}") or by_slug.get(item["slug"])
        if match:
            cur_sha = commit_by_ver_id.get(match.published_version_id) if match.published_version_id else None
            sync_state = "up_to_date" if (cur_sha and cur_sha == discovered["commit_sha"]) else "update"
            enriched.append(
                {
                    **item,
                    "sync_state": sync_state,
                    "existing_skill_id": str(match.id),
                    "existing_commit_sha": cur_sha,
                }
            )
        else:
            enriched.append(
                {
                    **item,
                    "sync_state": "new",
                    "existing_skill_id": None,
                    "existing_commit_sha": None,
                }
            )

    discovered["items"] = enriched
    return discovered


@router.post("/github/batch-sync", status_code=201)
async def batch_sync_github_skills(
    body: GithubBatchSyncRequest,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    """Batch import or update selected skills from a GitHub repository directory in one tree scan."""
    resolved_scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    gh_token = None
    if body.github_secret_id:
        await validate_secret_access(
            db,
            body.github_secret_id,
            resource_scope=resolved_scope,
            resource_tenant_id=tenant_id,
            ctx=ctx,
        )
        sec = await decrypt_secret(db, body.github_secret_id, tenant_id, resource_scope=resolved_scope)
        gh_token = sec.get("token") or sec.get("api_key")

    subpaths = [it.subpath.strip("/") for it in body.items]
    resolved_branch, commit_sha, files_by_subpath = await fetch_multiple_skills_from_github(
        body.github_repo_url,
        subpaths=subpaths,
        branch=body.github_branch,
        github_token=gh_token,
    )

    stmt = select(Skill).where(Skill.enabled.is_(True), Skill.scope == resolved_scope)
    if resolved_scope == "tenant":
        stmt = stmt.where(Skill.tenant_id == tenant_id)
    existing_skills = list((await db.execute(stmt)).scalars())
    by_slug = {s.slug: s for s in existing_skills}
    norm_repo = body.github_repo_url.strip().rstrip("/").lower()
    by_subpath = {
        (s.github_repo_url or "").rstrip("/").lower() + "::" + (s.github_subpath or "").strip("/"): s
        for s in existing_skills
        if s.source_type == "github"
    }

    created = updated = skipped = failed = 0
    results: list[dict] = []

    for item in body.items:
        clean_sp = item.subpath.strip("/")
        files = files_by_subpath.get(clean_sp) or {}
        if not files:
            failed += 1
            results.append({"subpath": clean_sp, "status": "error", "error": "No files found or >100 files limit"})
            continue

        try:
            skill_md_bytes = files.get("SKILL.md") or files.get("skill.md") or next(iter(files.values()))
            meta, md_body = parse_skill_markdown(skill_md_bytes.decode("utf-8", errors="replace"))
            tar_bytes, sha, manifest = pack_files_to_tar_gz(files)
            leaf = clean_sp.split("/")[-1] if clean_sp else "github-skill"
            derived_slug = slugify_skill(item.slug or str(meta.get("name") or leaf))
            skill_name = str(meta.get("name") or leaf)
            skill_desc = str(meta.get("description") or f"Imported from {body.github_repo_url} ({clean_sp})")

            existing = by_subpath.get(f"{norm_repo}::{clean_sp}") or by_slug.get(derived_slug)
            if existing:
                cur_ver = await db.get(SkillVersion, existing.published_version_id) if existing.published_version_id else None
                if cur_ver and cur_ver.commit_sha == commit_sha:
                    skipped += 1
                    results.append(
                        {"subpath": clean_sp, "slug": existing.slug, "skill_id": str(existing.id), "status": "skipped"}
                    )
                    continue

                next_num = existing.latest_version_number + 1
                uri = await get_storage().put_bytes(f"skills/{existing.id}/v{next_num}.tar.gz", tar_bytes)
                ver = SkillVersion(
                    skill_id=existing.id,
                    version_number=next_num,
                    version_label=f"v{next_num}-{commit_sha[:7]}",
                    status="published",
                    content_sha256=sha,
                    inline_content=md_body,
                    frontmatter=meta,
                    artifact_uri=uri,
                    file_manifest=manifest,
                    commit_sha=commit_sha,
                    changelog=f"Batch synced from GitHub ({resolved_branch}@{commit_sha[:8]})",
                    published_by=ctx.user_id,
                    published_at=utcnow(),
                    created_by=ctx.user_id,
                )
                db.add(ver)
                await db.flush()
                existing.name = skill_name
                existing.description = skill_desc
                existing.source_type = "github"
                existing.github_repo_url = body.github_repo_url.strip().rstrip("/")
                existing.github_branch = resolved_branch
                existing.github_subpath = clean_sp
                existing.github_secret_id = body.github_secret_id
                existing.latest_version_number = next_num
                existing.published_version_id = ver.id
                updated += 1
                results.append(
                    {
                        "subpath": clean_sp,
                        "slug": existing.slug,
                        "skill_id": str(existing.id),
                        "version_label": ver.version_label,
                        "status": "updated",
                    }
                )
            else:
                skill = Skill(
                    scope=resolved_scope,
                    tenant_id=tenant_id,
                    slug=derived_slug,
                    name=skill_name,
                    description=skill_desc,
                    kind=item.kind,
                    source_type="github",
                    github_repo_url=body.github_repo_url.strip().rstrip("/"),
                    github_branch=resolved_branch,
                    github_subpath=clean_sp,
                    github_secret_id=body.github_secret_id,
                    latest_version_number=1,
                    created_by=ctx.user_id,
                )
                db.add(skill)
                await db.flush()
                uri = await get_storage().put_bytes(f"skills/{skill.id}/v1.tar.gz", tar_bytes)
                ver = SkillVersion(
                    skill_id=skill.id,
                    version_number=1,
                    version_label=f"v1-{commit_sha[:7]}",
                    status="published",
                    content_sha256=sha,
                    inline_content=md_body,
                    frontmatter=meta,
                    artifact_uri=uri,
                    file_manifest=manifest,
                    commit_sha=commit_sha,
                    changelog=f"Batch imported from GitHub ({resolved_branch}@{commit_sha[:8]})",
                    published_by=ctx.user_id,
                    published_at=utcnow(),
                    created_by=ctx.user_id,
                )
                db.add(ver)
                await db.flush()
                skill.published_version_id = ver.id
                by_slug[skill.slug] = skill
                by_subpath[f"{norm_repo}::{clean_sp}"] = skill
                created += 1
                results.append(
                    {
                        "subpath": clean_sp,
                        "slug": skill.slug,
                        "skill_id": str(skill.id),
                        "version_label": ver.version_label,
                        "status": "created",
                    }
                )
        except Exception as exc:
            failed += 1
            results.append({"subpath": clean_sp, "status": "error", "error": str(exc)})

    await db.commit()
    return {
        "branch": resolved_branch,
        "commit_sha": commit_sha,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "failed": failed,
        "results": results,
    }


@router.get("/{skill_id}")
async def get_skill_detail(
    skill_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    skill = await _get_visible_skill(db, skill_id, ctx)
    bindings = (
        await db.execute(
            select(AgentSkillBinding, Agent)
            .join(Agent, Agent.id == AgentSkillBinding.agent_id)
            .where(
                AgentSkillBinding.skill_id == skill.id,
                AgentSkillBinding.enabled.is_(True),
                Agent.status != "archived",
                or_(Agent.scope == "global", Agent.tenant_id == ctx.tenant_id),
            )
        )
    ).all()

    return {
        "id": str(skill.id),
        "scope": skill.scope,
        "slug": skill.slug,
        "name": skill.name,
        "description": skill.description,
        "kind": skill.kind,
        "source_type": skill.source_type,
        "github_repo_url": skill.github_repo_url,
        "github_branch": skill.github_branch,
        "github_subpath": skill.github_subpath,
        "published_version_id": str(skill.published_version_id) if skill.published_version_id else None,
        "latest_version_number": skill.latest_version_number,
        "tags": skill.tags,
        "updated_at": skill.updated_at,
        "bound_agents": [
            {
                "agent_id": str(ag.id),
                "name": ag.name,
                "slug": ag.slug,
                "scope": ag.scope,
                "pinned_version_id": str(b.pinned_version_id) if b.pinned_version_id else None,
            }
            for b, ag in bindings
        ],
    }


@router.post("", status_code=201)
async def create_inline_skill(
    body: InlineSkillCreate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    skill = Skill(
        scope=scope,
        tenant_id=tenant_id,
        slug=body.slug,
        name=body.name,
        description=body.description,
        kind="inline",
        source_type="manual",
        latest_version_number=1,
        tags=body.tags,
        created_by=ctx.user_id,
    )
    db.add(skill)
    await db.flush()

    sha = hashlib.sha256(body.content.encode("utf-8")).hexdigest()
    ver = SkillVersion(
        skill_id=skill.id,
        version_number=1,
        version_label=body.version_label,
        status="published",
        content_sha256=sha,
        inline_content=body.content,
        changelog=body.changelog,
        published_by=ctx.user_id,
        published_at=utcnow(),
        created_by=ctx.user_id,
    )
    db.add(ver)
    await db.flush()
    skill.published_version_id = ver.id
    await db.commit()
    return {"id": str(skill.id), "slug": skill.slug, "version_id": str(ver.id), "version_number": 1}


@router.post("/upload", status_code=201)
async def upload_progressive_skill(
    file: UploadFile = File(...),
    scope: str = Form("tenant"),
    slug: str = Form(...),
    name: str | None = Form(None),
    description: str | None = Form(None),
    version_label: str = Form("1.0.0"),
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    resolved_scope, tenant_id = resolve_scope_and_tenant(ctx, scope)
    max_upload_bytes = 10 * 1024 * 1024  # 10 MB upload cap
    raw = await file.read(max_upload_bytes + 1)
    if len(raw) > max_upload_bytes:
        raise AppError("VALIDATION_ERROR", "Skill archive exceeds 10 MB upload limit", 413)
    files = extract_uploaded_archive(file.filename or "skill.zip", raw)
    skill_md_bytes = files.get("SKILL.md") or files.get("skill.md")
    if not skill_md_bytes:
        raise AppError("SKILL_PARSE_ERROR", "Archive must contain a SKILL.md file", 422)

    meta, body = parse_skill_markdown(skill_md_bytes.decode("utf-8", errors="replace"))
    tar_bytes, sha, manifest = pack_files_to_tar_gz(files)

    skill = Skill(
        scope=resolved_scope,
        tenant_id=tenant_id,
        slug=slug,
        name=name or str(meta.get("name") or slug),
        description=description or str(meta.get("description") or "Uploaded progressive skill"),
        kind="progressive",
        source_type="upload",
        latest_version_number=1,
        created_by=ctx.user_id,
    )
    db.add(skill)
    await db.flush()

    storage = get_storage()
    uri = await storage.put_bytes(f"skills/{skill.id}/v1.tar.gz", tar_bytes)

    ver = SkillVersion(
        skill_id=skill.id,
        version_number=1,
        version_label=version_label,
        status="published",
        content_sha256=sha,
        inline_content=body,
        frontmatter=meta,
        artifact_uri=uri,
        file_manifest=manifest,
        published_by=ctx.user_id,
        published_at=utcnow(),
        created_by=ctx.user_id,
    )
    db.add(ver)
    await db.flush()
    skill.published_version_id = ver.id
    await db.commit()
    return {
        "id": str(skill.id),
        "slug": skill.slug,
        "version_id": str(ver.id),
        "file_count": len(manifest),
    }


@router.post("/import-github", status_code=201)
async def import_skill_from_github(
    body: GithubImportRequest,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    resolved_scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    gh_token = None
    if body.github_secret_id:
        await validate_secret_access(
            db,
            body.github_secret_id,
            resource_scope=resolved_scope,
            resource_tenant_id=tenant_id,
            ctx=ctx,
        )
        sec = await decrypt_secret(db, body.github_secret_id, tenant_id, resource_scope=resolved_scope)
        gh_token = sec.get("token") or sec.get("api_key")

    files, commit_sha = await fetch_skill_from_github(
        body.github_repo_url, body.github_branch, body.github_subpath, gh_token
    )
    skill_md_bytes = files.get("SKILL.md") or files.get("skill.md") or next(iter(files.values()))
    meta, md_body = parse_skill_markdown(skill_md_bytes.decode("utf-8", errors="replace"))
    tar_bytes, sha, manifest = pack_files_to_tar_gz(files)

    derived_slug = body.slug or str(meta.get("name") or body.github_subpath or "github-skill").lower().replace(" ", "-")
    skill = Skill(
        scope=resolved_scope,
        tenant_id=tenant_id,
        slug=derived_slug,
        name=body.name or str(meta.get("name") or derived_slug),
        description=body.description or str(meta.get("description") or f"Imported from {body.github_repo_url}"),
        kind=body.kind,
        source_type="github",
        github_repo_url=body.github_repo_url,
        github_branch=body.github_branch,
        github_subpath=body.github_subpath,
        github_secret_id=body.github_secret_id,
        latest_version_number=1,
        tags=body.tags,
        created_by=ctx.user_id,
    )
    db.add(skill)
    await db.flush()

    uri = await get_storage().put_bytes(f"skills/{skill.id}/v1.tar.gz", tar_bytes)
    ver = SkillVersion(
        skill_id=skill.id,
        version_number=1,
        version_label=body.version_label,
        status="published",
        content_sha256=sha,
        inline_content=md_body,
        frontmatter=meta,
        artifact_uri=uri,
        file_manifest=manifest,
        commit_sha=commit_sha,
        changelog=f"Imported from GitHub ({commit_sha[:8]})",
        published_by=ctx.user_id,
        published_at=utcnow(),
        created_by=ctx.user_id,
    )
    db.add(ver)
    await db.flush()
    skill.published_version_id = ver.id
    await db.commit()
    return {"id": str(skill.id), "slug": skill.slug, "version_id": str(ver.id), "commit_sha": commit_sha}


@router.post("/{skill_id}/versions", status_code=201)
async def create_skill_version(
    skill_id: uuid.UUID,
    body: SkillVersionCreate,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    skill = await _get_visible_skill(db, skill_id, ctx)
    if skill.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can modify global skills", 403)
    next_num = skill.latest_version_number + 1
    sha = hashlib.sha256(body.content.encode("utf-8")).hexdigest()
    ver = SkillVersion(
        skill_id=skill.id,
        version_number=next_num,
        version_label=body.version_label,
        status="published",
        content_sha256=sha,
        inline_content=body.content,
        changelog=body.changelog,
        published_by=ctx.user_id,
        published_at=utcnow(),
        created_by=ctx.user_id,
    )
    db.add(ver)
    await db.flush()
    skill.latest_version_number = next_num
    skill.published_version_id = ver.id
    await db.commit()
    return {"version_id": str(ver.id), "version_number": next_num, "version_label": ver.version_label}


@router.get("/{skill_id}/versions")
async def list_skill_versions(
    skill_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    skill = await _get_visible_skill(db, skill_id, ctx)
    res = await db.execute(
        select(SkillVersion).where(SkillVersion.skill_id == skill.id).order_by(SkillVersion.version_number.desc())
    )
    return {
        "published_version_id": str(skill.published_version_id) if skill.published_version_id else None,
        "items": [
            {
                "id": str(v.id),
                "version_number": v.version_number,
                "version_label": v.version_label,
                "status": v.status,
                "commit_sha": v.commit_sha,
                "changelog": v.changelog,
                "frontmatter": v.frontmatter or {},
                "file_manifest": v.file_manifest or [],
                "published_at": v.published_at,
            }
            for v in res.scalars()
        ],
    }


@router.get("/{skill_id}/versions/{version_id}/files")
async def read_skill_version_file(
    skill_id: uuid.UUID,
    version_id: uuid.UUID,
    path: str | None = Query(default=None),
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    await _get_visible_skill(db, skill_id, ctx)
    ver = await db.get(SkillVersion, version_id)
    if not ver or ver.skill_id != skill_id:
        raise AppError("RESOURCE_NOT_FOUND", "Skill version not found", 404)
    if not path:
        return {
            "file_manifest": ver.file_manifest or [],
            "inline_content": ver.inline_content or "",
            "frontmatter": ver.frontmatter or {},
        }
    if not ver.artifact_uri:
        raise AppError("RESOURCE_NOT_FOUND", "No archive artifact for this skill version", 404)

    raw = await get_storage().get_bytes(ver.artifact_uri)
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
        try:
            member = tf.getmember(path)
            content = tf.extractfile(member).read().decode("utf-8", errors="replace")  # type: ignore[union-attr]
        except KeyError as exc:
            raise AppError("RESOURCE_NOT_FOUND", f"File '{path}' not found in skill archive", 404) from exc
    return {"path": path, "content": content}


@router.post("/{skill_id}/rollback")
async def rollback_skill(
    skill_id: uuid.UUID,
    body: RollbackRequest,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    skill = await _get_visible_skill(db, skill_id, ctx)
    if skill.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can modify global skills", 403)
    ver = await db.get(SkillVersion, body.version_id)
    if not ver or ver.skill_id != skill.id:
        raise AppError("RESOURCE_NOT_FOUND", "Target skill version not found", 404)
    skill.published_version_id = ver.id
    await db.commit()
    return {"skill_id": str(skill.id), "published_version_id": str(ver.id), "version_label": ver.version_label}


@router.post("/{skill_id}/sync-github", status_code=201)
async def sync_skill_from_github(
    skill_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    skill = await _get_visible_skill(db, skill_id, ctx)
    if skill.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can modify global skills", 403)
    if skill.source_type != "github" or not skill.github_repo_url:
        raise AppError("VALIDATION_ERROR", "Skill is not linked to a GitHub repository", 422)

    gh_token = None
    if skill.github_secret_id:
        sec = await decrypt_secret(db, skill.github_secret_id, skill.tenant_id, resource_scope=skill.scope)
        gh_token = sec.get("token") or sec.get("api_key")

    files, commit_sha = await fetch_skill_from_github(
        skill.github_repo_url, skill.github_branch, skill.github_subpath, gh_token
    )
    skill_md_bytes = files.get("SKILL.md") or files.get("skill.md") or next(iter(files.values()))
    meta, md_body = parse_skill_markdown(skill_md_bytes.decode("utf-8", errors="replace"))
    tar_bytes, sha, manifest = pack_files_to_tar_gz(files)

    next_num = skill.latest_version_number + 1
    uri = await get_storage().put_bytes(f"skills/{skill.id}/v{next_num}.tar.gz", tar_bytes)
    ver = SkillVersion(
        skill_id=skill.id,
        version_number=next_num,
        version_label=f"v{next_num}-{commit_sha[:7]}",
        status="published",
        content_sha256=sha,
        inline_content=md_body,
        frontmatter=meta,
        artifact_uri=uri,
        file_manifest=manifest,
        commit_sha=commit_sha,
        changelog=f"Synced from GitHub ({commit_sha[:8]})",
        published_by=ctx.user_id,
        published_at=utcnow(),
        created_by=ctx.user_id,
    )
    db.add(ver)
    await db.flush()
    skill.latest_version_number = next_num
    skill.published_version_id = ver.id
    await db.commit()
    return {
        "skill_id": str(skill.id),
        "version_id": str(ver.id),
        "version_label": ver.version_label,
        "commit_sha": commit_sha,
    }


@router.delete("/{skill_id}")
async def delete_skill(
    skill_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    skill = await _get_visible_skill(db, skill_id, ctx)
    if skill.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can delete global skills", 403)
    skill.enabled = False
    await db.commit()
    return {"status": "deleted"}
