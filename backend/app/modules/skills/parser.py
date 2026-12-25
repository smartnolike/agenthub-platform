import asyncio
import base64
import hashlib
import io
import re
import tarfile
import zipfile
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlparse

import httpx
import yaml

from app.core.exceptions import AppError

_FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", re.DOTALL)
_SLUG_CLEAN_RE = re.compile(r"[^a-z0-9_-]+")


def slugify_skill(raw: str) -> str:
    s = _SLUG_CLEAN_RE.sub("-", raw.strip().lower()).strip("-_")
    return (s or "github-skill")[:128]


def parse_skill_markdown(content: str) -> tuple[dict[str, Any], str]:
    """Extract YAML frontmatter and body from SKILL.md."""
    match = _FRONTMATTER_RE.match(content)
    if not match:
        return {}, content
    raw_yaml, body = match.group(1), match.group(2)
    try:
        meta = yaml.safe_load(raw_yaml) or {}
        if not isinstance(meta, dict):
            meta = {}
    except yaml.YAMLError as exc:
        raise AppError("SKILL_PARSE_ERROR", f"Invalid YAML frontmatter in SKILL.md: {exc}", 422) from exc
    return meta, body


def sanitize_rel_path(path: str) -> str:
    clean = path.replace("\\", "/").lstrip("/")
    parts = [p for p in clean.split("/") if p and p != "."]
    if not parts or any(p == ".." for p in parts):
        raise AppError("SKILL_PARSE_ERROR", f"Unsafe file path in skill archive: {path}", 422)
    return "/".join(parts)


def pack_files_to_tar_gz(files: dict[str, bytes]) -> tuple[bytes, str, list[dict[str, Any]]]:
    """Pack {rel_path: bytes} into deterministic tar.gz and return (bytes, sha256, manifest)."""
    buf = io.BytesIO()
    manifest: list[dict[str, Any]] = []
    hasher = hashlib.sha256()

    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for rel_path in sorted(files.keys()):
            safe_path = sanitize_rel_path(rel_path)
            data = files[rel_path]
            info = tarfile.TarInfo(name=safe_path)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
            hasher.update(safe_path.encode("utf-8"))
            hasher.update(data)
            manifest.append(
                {
                    "path": safe_path,
                    "size": len(data),
                    "is_script": safe_path.startswith("scripts/") or safe_path.endswith((".py", ".sh", ".js")),
                }
            )
    return buf.getvalue(), hasher.hexdigest(), manifest


_MAX_ARCHIVE_FILES = 100
_MAX_EXTRACTED_BYTES = 25 * 1024 * 1024  # 25 MB decompressed cap (Zip Bomb protection)


def extract_uploaded_archive(filename: str, raw_bytes: bytes) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    total_extracted = 0
    lower = filename.lower()
    if lower.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            for member in zf.infolist():
                if member.is_dir():
                    continue
                if len(files) >= _MAX_ARCHIVE_FILES:
                    raise AppError("SKILL_PARSE_ERROR", f"Skill archive exceeds max file count ({_MAX_ARCHIVE_FILES})", 422)
                if member.file_size > _MAX_EXTRACTED_BYTES:
                    raise AppError("SKILL_PARSE_ERROR", "Skill archive exceeds 25 MB decompressed size limit", 422)
                data = zf.read(member)
                total_extracted += len(data)
                if total_extracted > _MAX_EXTRACTED_BYTES:
                    raise AppError("SKILL_PARSE_ERROR", "Skill archive exceeds 25 MB decompressed size limit", 422)
                files[sanitize_rel_path(member.filename)] = data
    elif lower.endswith((".tar.gz", ".tgz")):
        with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                if len(files) >= _MAX_ARCHIVE_FILES:
                    raise AppError("SKILL_PARSE_ERROR", f"Skill archive exceeds max file count ({_MAX_ARCHIVE_FILES})", 422)
                if member.size > _MAX_EXTRACTED_BYTES:
                    raise AppError("SKILL_PARSE_ERROR", "Skill archive exceeds 25 MB decompressed size limit", 422)
                extracted = tf.extractfile(member)
                if extracted is not None:
                    data = extracted.read(_MAX_EXTRACTED_BYTES - total_extracted + 1)
                    total_extracted += len(data)
                    if total_extracted > _MAX_EXTRACTED_BYTES:
                        raise AppError("SKILL_PARSE_ERROR", "Skill archive exceeds 25 MB decompressed size limit", 422)
                    files[sanitize_rel_path(member.name)] = data
    elif lower.endswith(".md"):
        if len(raw_bytes) > _MAX_EXTRACTED_BYTES:
            raise AppError("SKILL_PARSE_ERROR", "Skill file exceeds 25 MB size limit", 422)
        files["SKILL.md"] = raw_bytes
    else:
        raise AppError("SKILL_PARSE_ERROR", "Unsupported skill upload format (use .zip, .tar.gz, or .md)", 422)

    # Strip single top-level wrapper folder if present
    if files:
        top_dirs = {p.split("/")[0] for p in files}
        if len(top_dirs) == 1 and all("/" in p for p in files):
            prefix = next(iter(top_dirs)) + "/"
            files = {p.removeprefix(prefix): v for p, v in files.items()}
    return files


@dataclass(frozen=True)
class ParsedGitHubTarget:
    origin: str
    api_base: str
    owner: str
    repo: str
    branch: str | None
    subpath: str
    repo_url: str


def parse_github_url(repo_url: str, branch: str | None = None, subpath: str | None = None) -> ParsedGitHubTarget:
    """Parse public GitHub or GitHub Enterprise Server (GHES) URL."""
    url = repo_url.strip().rstrip("/")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise AppError("SKILL_PARSE_ERROR", f"Invalid GitHub URL: {repo_url}", 422)

    parts = [p for p in parsed.path.strip("/").split("/") if p]
    if len(parts) < 2:
        raise AppError("SKILL_PARSE_ERROR", f"Invalid GitHub repository URL: {repo_url}", 422)

    owner = parts[0]
    repo = parts[1].removesuffix(".git")
    url_branch: str | None = None
    url_subpath = ""
    if len(parts) >= 4 and parts[2] == "tree":
        url_branch = parts[3]
        url_subpath = "/".join(parts[4:])

    origin = f"{parsed.scheme}://{parsed.netloc}"
    hostname = (parsed.hostname or "").lower()
    api_base = "https://api.github.com" if hostname in ("github.com", "www.github.com") else f"{origin}/api/v3"

    resolved_branch = (branch or url_branch or "").strip() or None
    resolved_subpath = (subpath if subpath is not None else url_subpath).strip("/")
    return ParsedGitHubTarget(
        origin=origin,
        api_base=api_base,
        owner=owner,
        repo=repo,
        branch=resolved_branch,
        subpath=resolved_subpath,
        repo_url=f"{origin}/{owner}/{repo}",
    )


async def _resolve_github_ref_and_tree(
    client: httpx.AsyncClient,
    target: ParsedGitHubTarget,
) -> tuple[str, str, list[dict[str, Any]]]:
    """Resolve branch (auto-detecting default_branch if omitted), commit SHA, and recursive tree."""
    repo_api = f"{target.api_base}/repos/{target.owner}/{target.repo}"
    ref = target.branch
    try:
        if not ref:
            repo_resp = await client.get(repo_api)
            if repo_resp.status_code < 400:
                ref = str(repo_resp.json().get("default_branch") or "main")
            else:
                ref = "main"

        ref_resp = await client.get(f"{repo_api}/commits/{quote(ref, safe='')}")
        if ref_resp.status_code >= 400:
            code = ref_resp.status_code
            if code == 401:
                raise AppError(
                    "SKILL_PARSE_ERROR",
                    f"GitHub authentication failed on {target.origin} (401). Please check if your GitHub PAT is valid or expired.",
                    422,
                )
            if code == 403:
                remaining = ref_resp.headers.get("x-ratelimit-remaining")
                gh_msg = ""
                try:
                    gh_msg = str(ref_resp.json().get("message") or "")
                except Exception:
                    pass
                if remaining == "0" or "rate limit" in gh_msg.lower():
                    raise AppError(
                        "SKILL_PARSE_ERROR",
                        f"GitHub API rate limit exceeded on {target.origin} (403). Select a GitHub PAT in Secret Vault to raise the limit from 60/hr to 5,000/hr.",
                        422,
                    )
                raise AppError(
                    "SKILL_PARSE_ERROR",
                    f"GitHub access denied on {target.origin} (403): {gh_msg or 'Check PAT permissions or repository access.'}",
                    422,
                )
            if code == 404:
                raise AppError(
                    "SKILL_PARSE_ERROR",
                    f"Repository '{target.owner}/{target.repo}' was not found on {target.origin} (404). If it is private, please select a valid GitHub PAT.",
                    422,
                )
            if code == 422:
                hint = ""
                try:
                    info_resp = await client.get(repo_api)
                    if info_resp.status_code < 400:
                        default_br = info_resp.json().get("default_branch")
                        if default_br and default_br != ref:
                            hint = f" Default branch is '{default_br}' — switch to '{default_br}' or leave branch empty to auto-detect."
                except Exception:
                    pass
                raise AppError(
                    "SKILL_PARSE_ERROR",
                    f"Branch '{ref}' does not exist in '{target.owner}/{target.repo}'.{hint or ' Please check the branch name or leave it empty to auto-detect.'}",
                    422,
                )
            raise AppError(
                "SKILL_PARSE_ERROR",
                f"Failed to read branch '{ref}' from {target.owner}/{target.repo} on {target.origin} (HTTP {code}).",
                422,
            )
        commit_sha = str(ref_resp.json()["sha"])

        tree_resp = await client.get(
            f"{repo_api}/git/trees/{commit_sha}",
            params={"recursive": "1"},
        )
        if tree_resp.status_code >= 400:
            raise AppError(
                "SKILL_PARSE_ERROR",
                f"GitHub tree fetch failed on {target.origin} ({tree_resp.status_code})",
                422,
            )
        return ref, commit_sha, list(tree_resp.json().get("tree") or [])
    except httpx.HTTPError as exc:
        raise AppError("SKILL_PARSE_ERROR", f"GitHub request failed ({target.origin}): {exc}", 502) from exc


async def _download_github_blob(
    client: httpx.AsyncClient,
    target: ParsedGitHubTarget,
    commit_sha: str,
    full_path: str,
    blob_sha: str | None = None,
) -> bytes | None:
    """Download file bytes. Uses raw.githubusercontent.com on public github.com to save REST API quota, with REST API fallback for private repos and internal GHES."""
    try:
        # On public github.com, try raw.githubusercontent.com first (does not consume the 60/hr unauthenticated REST quota)
        if target.api_base == "https://api.github.com":
            raw_url = f"https://raw.githubusercontent.com/{target.owner}/{target.repo}/{commit_sha}/{quote(full_path, safe='/')}"
            raw_resp = await client.get(raw_url)
            if raw_resp.status_code < 400:
                return raw_resp.content

        repo_api = f"{target.api_base}/repos/{target.owner}/{target.repo}"
        raw_headers = {"Accept": "application/vnd.github.raw+json"}
        if blob_sha:
            resp = await client.get(f"{repo_api}/git/blobs/{blob_sha}", headers=raw_headers)
        else:
            resp = await client.get(
                f"{repo_api}/contents/{quote(full_path, safe='/')}",
                params={"ref": commit_sha},
                headers=raw_headers,
            )
        if resp.status_code >= 400:
            return None

        # Fallback if a GHES proxy ignores raw Accept header and returns JSON base64 blob
        ctype = (resp.headers.get("content-type") or "").lower()
        if "application/json" in ctype and not full_path.lower().endswith(".json"):
            try:
                body = resp.json()
                if isinstance(body, dict) and body.get("encoding") == "base64" and isinstance(body.get("content"), str):
                    return base64.b64decode(body["content"])
            except Exception:
                pass
        return resp.content
    except httpx.HTTPError:
        return None


async def fetch_skill_from_github(
    repo_url: str,
    branch: str | None = None,
    subpath: str | None = None,
    github_token: str | None = None,
) -> tuple[dict[str, bytes], str]:
    """Fetch skill directory files via GitHub Trees + Blobs API (supports github.com & GHES)."""
    target = parse_github_url(repo_url, branch, subpath)
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "AgentHub-Platform"}
    if github_token:
        headers["Authorization"] = f"Bearer {github_token}"

    async with httpx.AsyncClient(timeout=20.0, headers=headers) as client:
        _, commit_sha, tree_items = await _resolve_github_ref_and_tree(client, target)

        prefix = f"{target.subpath}/" if target.subpath else ""
        blobs = [
            item
            for item in tree_items
            if item.get("type") == "blob" and (not prefix or item["path"].startswith(prefix))
        ]
        if not blobs:
            raise AppError("SKILL_PARSE_ERROR", "No files found at target GitHub path", 422)
        if len(blobs) > 100:
            raise AppError("SKILL_PARSE_ERROR", "Skill directory exceeds 100 files limit", 422)

        files: dict[str, bytes] = {}
        for item in blobs:
            rel_path = item["path"].removeprefix(prefix) if prefix else item["path"]
            content = await _download_github_blob(client, target, commit_sha, item["path"], item.get("sha"))
            if content is not None:
                files[sanitize_rel_path(rel_path)] = content

        return files, commit_sha


async def discover_skills_in_github_repo(
    repo_url: str,
    branch: str | None = None,
    root_subpath: str | None = "skills",
    github_token: str | None = None,
) -> dict[str, Any]:
    """Scan a GitHub / GHES repository directory (e.g. master/skills) and discover all SKILL.md folders."""
    target = parse_github_url(repo_url, branch, root_subpath)
    target_root = target.subpath
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "AgentHub-Platform"}
    if github_token:
        headers["Authorization"] = f"Bearer {github_token}"

    async with httpx.AsyncClient(timeout=25.0, headers=headers) as client:
        ref, commit_sha, tree_items = await _resolve_github_ref_and_tree(client, target)
        prefix = f"{target_root}/" if target_root else ""

        blobs = [
            item
            for item in tree_items
            if item.get("type") == "blob" and (not prefix or item["path"].startswith(prefix))
        ]
        if not blobs:
            raise AppError("SKILL_PARSE_ERROR", f"No files found under '{target_root or '/'}' on branch '{ref}'", 422)

        # Find every directory containing a SKILL.md (case-insensitive)
        skill_md_entries: list[tuple[str, str, str | None]] = []  # (dir_path, md_full_path, blob_sha)
        for item in blobs:
            full_path = str(item["path"])
            parts = full_path.split("/")
            if parts[-1].lower() == "skill.md":
                dir_path = "/".join(parts[:-1])
                skill_md_entries.append((dir_path, full_path, item.get("sha")))

        if not skill_md_entries:
            raise AppError(
                "SKILL_PARSE_ERROR",
                f"No SKILL.md files found under '{target_root or '/'}' on branch '{ref}'",
                422,
            )

        # Fetch SKILL.md metadata concurrently with bounded concurrency
        sem = asyncio.Semaphore(8)

        async def _inspect_one(dir_path: str, md_full_path: str, md_sha: str | None) -> dict[str, Any]:
            dir_prefix = f"{dir_path}/" if dir_path else ""
            dir_blobs = [b for b in blobs if (b["path"].startswith(dir_prefix) if dir_prefix else True)]
            file_count = len(dir_blobs)
            has_scripts = any(
                b["path"].removeprefix(dir_prefix).startswith("scripts/")
                or b["path"].endswith((".py", ".sh", ".js"))
                for b in dir_blobs
            )
            leaf = dir_path.split("/")[-1] if dir_path else target.repo
            meta: dict[str, Any] = {}
            async with sem:
                content = await _download_github_blob(client, target, commit_sha, md_full_path, md_sha)
                if content is not None:
                    try:
                        meta, _ = parse_skill_markdown(content.decode("utf-8", errors="replace"))
                    except AppError:
                        meta = {}
            slug = slugify_skill(str(meta.get("name") or leaf))
            return {
                "subpath": dir_path,
                "slug": slug,
                "name": str(meta.get("name") or leaf),
                "description": str(meta.get("description") or f"Imported from {target.owner}/{target.repo}/{dir_path}"),
                "file_count": file_count,
                "has_scripts": has_scripts,
                "kind": "progressive" if (file_count > 1 or has_scripts) else "inline",
            }

        discovered = await asyncio.gather(*(_inspect_one(d, m, s) for d, m, s in sorted(skill_md_entries)))
        return {
            "repo_url": target.repo_url,
            "owner": target.owner,
            "repo": target.repo,
            "branch": ref,
            "root_subpath": target_root,
            "commit_sha": commit_sha,
            "items": list(discovered),
        }


async def fetch_multiple_skills_from_github(
    repo_url: str,
    subpaths: list[str],
    branch: str | None = None,
    github_token: str | None = None,
) -> tuple[str, str, dict[str, dict[str, bytes]]]:
    """Fetch multiple skill directories from a single GitHub / GHES repo tree in one tree call."""
    target = parse_github_url(repo_url, branch, "")
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "AgentHub-Platform"}
    if github_token:
        headers["Authorization"] = f"Bearer {github_token}"

    async with httpx.AsyncClient(timeout=30.0, headers=headers) as client:
        ref, commit_sha, tree_items = await _resolve_github_ref_and_tree(client, target)
        all_blobs = [item for item in tree_items if item.get("type") == "blob"]

        sem = asyncio.Semaphore(10)
        results: dict[str, dict[str, bytes]] = {}

        async def _download_blob(full_path: str, blob_sha: str | None) -> tuple[str, bytes | None]:
            async with sem:
                content = await _download_github_blob(client, target, commit_sha, full_path, blob_sha)
                return full_path, content

        for sp in subpaths:
            clean_sp = sp.strip("/")
            prefix = f"{clean_sp}/" if clean_sp else ""
            blobs = [b for b in all_blobs if (b["path"].startswith(prefix) if prefix else True)]
            if not blobs or len(blobs) > 100:
                results[clean_sp] = {}
                continue
            downloaded = await asyncio.gather(*(_download_blob(b["path"], b.get("sha")) for b in blobs))
            files: dict[str, bytes] = {}
            for full_path, content in downloaded:
                if content is None:
                    continue
                rel_path = full_path.removeprefix(prefix) if prefix else full_path
                files[sanitize_rel_path(rel_path)] = content
            results[clean_sp] = files

        return ref, commit_sha, results
