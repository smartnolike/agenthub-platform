import asyncio
import hashlib
import io
import re
import tarfile
import zipfile
from typing import Any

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


def extract_uploaded_archive(filename: str, raw_bytes: bytes) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    lower = filename.lower()
    if lower.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            for member in zf.infolist():
                if member.is_dir():
                    continue
                files[sanitize_rel_path(member.filename)] = zf.read(member)
    elif lower.endswith((".tar.gz", ".tgz")):
        with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                extracted = tf.extractfile(member)
                if extracted is not None:
                    files[sanitize_rel_path(member.name)] = extracted.read()
    elif lower.endswith(".md"):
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


def parse_github_url(repo_url: str, branch: str | None = None, subpath: str | None = None) -> tuple[str, str, str | None, str]:
    """Parse GitHub URL into (owner, repo, branch_or_none, subpath)."""
    url = repo_url.strip().rstrip("/")
    m = re.match(r"^https?://github\.com/([^/]+)/([^/]+?)(?:\.git)?(?:/tree/([^/]+)(?:/(.*))?)?$", url)
    if not m:
        raise AppError("SKILL_PARSE_ERROR", f"Invalid GitHub URL: {repo_url}", 422)
    owner, repo, url_branch, url_subpath = m.group(1), m.group(2), m.group(3), m.group(4)
    return owner, repo, (branch or url_branch or None), (subpath if subpath is not None else (url_subpath or "")).strip("/")


async def _resolve_github_ref_and_tree(
    client: httpx.AsyncClient,
    owner: str,
    repo: str,
    branch: str | None,
) -> tuple[str, str, list[dict[str, Any]]]:
    """Resolve branch (auto-detecting default_branch if omitted), commit SHA, and recursive tree."""
    ref = branch
    if not ref:
        repo_resp = await client.get(f"https://api.github.com/repos/{owner}/{repo}")
        if repo_resp.status_code < 400:
            ref = str(repo_resp.json().get("default_branch") or "main")
        else:
            ref = "main"

    ref_resp = await client.get(f"https://api.github.com/repos/{owner}/{repo}/commits/{ref}")
    if ref_resp.status_code >= 400:
        raise AppError("SKILL_PARSE_ERROR", f"GitHub commit lookup failed for branch '{ref}' ({ref_resp.status_code})", 422)
    commit_sha = str(ref_resp.json()["sha"])

    tree_resp = await client.get(
        f"https://api.github.com/repos/{owner}/{repo}/git/trees/{commit_sha}",
        params={"recursive": "1"},
    )
    if tree_resp.status_code >= 400:
        raise AppError("SKILL_PARSE_ERROR", f"GitHub tree fetch failed ({tree_resp.status_code})", 422)
    return ref, commit_sha, list(tree_resp.json().get("tree") or [])


async def fetch_skill_from_github(
    repo_url: str,
    branch: str | None = None,
    subpath: str | None = None,
    github_token: str | None = None,
) -> tuple[dict[str, bytes], str]:
    """Fetch skill directory files via GitHub Trees API and return (files_dict, commit_sha)."""
    owner, repo, parsed_branch, target_subpath = parse_github_url(repo_url, branch, subpath)
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "AgentHub-Platform"}
    if github_token:
        headers["Authorization"] = f"Bearer {github_token}"

    async with httpx.AsyncClient(timeout=20.0, headers=headers) as client:
        _, commit_sha, tree_items = await _resolve_github_ref_and_tree(client, owner, repo, parsed_branch)

        prefix = f"{target_subpath}/" if target_subpath else ""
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
            raw_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{commit_sha}/{item['path']}"
            file_resp = await client.get(raw_url)
            if file_resp.status_code < 400:
                files[sanitize_rel_path(rel_path)] = file_resp.content

        return files, commit_sha


async def discover_skills_in_github_repo(
    repo_url: str,
    branch: str | None = None,
    root_subpath: str | None = "skills",
    github_token: str | None = None,
) -> dict[str, Any]:
    """Scan a GitHub repository directory (e.g. master/skills) and discover all subdirectories containing SKILL.md."""
    owner, repo, parsed_branch, parsed_subpath = parse_github_url(repo_url, branch, root_subpath)
    target_root = parsed_subpath.strip("/")
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "AgentHub-Platform"}
    if github_token:
        headers["Authorization"] = f"Bearer {github_token}"

    async with httpx.AsyncClient(timeout=25.0, headers=headers) as client:
        ref, commit_sha, tree_items = await _resolve_github_ref_and_tree(client, owner, repo, parsed_branch)
        prefix = f"{target_root}/" if target_root else ""

        blobs = [
            item
            for item in tree_items
            if item.get("type") == "blob" and (not prefix or item["path"].startswith(prefix))
        ]
        if not blobs:
            raise AppError("SKILL_PARSE_ERROR", f"No files found under '{target_root or '/'}' on branch '{ref}'", 422)

        # Find every directory containing a SKILL.md (case-insensitive)
        skill_md_entries: list[tuple[str, str]] = []  # (dir_path, md_full_path)
        for item in blobs:
            full_path = str(item["path"])
            parts = full_path.split("/")
            if parts[-1].lower() == "skill.md":
                dir_path = "/".join(parts[:-1])
                skill_md_entries.append((dir_path, full_path))

        if not skill_md_entries:
            raise AppError(
                "SKILL_PARSE_ERROR",
                f"No SKILL.md files found under '{target_root or '/'}' on branch '{ref}'",
                422,
            )

        # Fetch SKILL.md metadata concurrently with bounded concurrency
        sem = asyncio.Semaphore(8)

        async def _inspect_one(dir_path: str, md_full_path: str) -> dict[str, Any]:
            dir_prefix = f"{dir_path}/" if dir_path else ""
            dir_blobs = [b for b in blobs if (b["path"].startswith(dir_prefix) if dir_prefix else True)]
            file_count = len(dir_blobs)
            has_scripts = any(
                b["path"].removeprefix(dir_prefix).startswith("scripts/")
                or b["path"].endswith((".py", ".sh", ".js"))
                for b in dir_blobs
            )
            leaf = dir_path.split("/")[-1] if dir_path else repo
            meta: dict[str, Any] = {}
            async with sem:
                raw_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{commit_sha}/{md_full_path}"
                resp = await client.get(raw_url)
                if resp.status_code < 400:
                    try:
                        meta, _ = parse_skill_markdown(resp.content.decode("utf-8", errors="replace"))
                    except AppError:
                        meta = {}
            slug = slugify_skill(str(meta.get("name") or leaf))
            return {
                "subpath": dir_path,
                "slug": slug,
                "name": str(meta.get("name") or leaf),
                "description": str(meta.get("description") or f"Imported from {owner}/{repo}/{dir_path}"),
                "file_count": file_count,
                "has_scripts": has_scripts,
                "kind": "progressive" if (file_count > 1 or has_scripts) else "inline",
            }

        discovered = await asyncio.gather(*(_inspect_one(d, m) for d, m in sorted(skill_md_entries)))
        return {
            "repo_url": f"https://github.com/{owner}/{repo}",
            "owner": owner,
            "repo": repo,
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
    """Fetch multiple skill directories from a single GitHub repo tree in one tree call."""
    owner, repo, parsed_branch, _ = parse_github_url(repo_url, branch, "")
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "AgentHub-Platform"}
    if github_token:
        headers["Authorization"] = f"Bearer {github_token}"

    async with httpx.AsyncClient(timeout=30.0, headers=headers) as client:
        ref, commit_sha, tree_items = await _resolve_github_ref_and_tree(client, owner, repo, parsed_branch)
        all_blobs = [item for item in tree_items if item.get("type") == "blob"]

        sem = asyncio.Semaphore(10)
        results: dict[str, dict[str, bytes]] = {}

        async def _download_blob(full_path: str) -> tuple[str, bytes | None]:
            async with sem:
                raw_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{commit_sha}/{full_path}"
                resp = await client.get(raw_url)
                if resp.status_code < 400:
                    return full_path, resp.content
                return full_path, None

        for sp in subpaths:
            clean_sp = sp.strip("/")
            prefix = f"{clean_sp}/" if clean_sp else ""
            blobs = [b for b in all_blobs if (b["path"].startswith(prefix) if prefix else True)]
            if not blobs or len(blobs) > 100:
                results[clean_sp] = {}
                continue
            downloaded = await asyncio.gather(*(_download_blob(b["path"]) for b in blobs))
            files: dict[str, bytes] = {}
            for full_path, content in downloaded:
                if content is None:
                    continue
                rel_path = full_path.removeprefix(prefix) if prefix else full_path
                files[sanitize_rel_path(rel_path)] = content
            results[clean_sp] = files

        return ref, commit_sha, results
