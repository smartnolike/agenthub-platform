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


def parse_github_url(repo_url: str, branch: str | None = None, subpath: str | None = None) -> tuple[str, str, str, str]:
    """Parse GitHub URL into (owner, repo, branch, subpath)."""
    url = repo_url.strip().rstrip("/")
    m = re.match(r"^https?://github\.com/([^/]+)/([^/]+?)(?:\.git)?(?:/tree/([^/]+)(?:/(.*))?)?$", url)
    if not m:
        raise AppError("SKILL_PARSE_ERROR", f"Invalid GitHub URL: {repo_url}", 422)
    owner, repo, url_branch, url_subpath = m.group(1), m.group(2), m.group(3), m.group(4)
    return owner, repo, branch or url_branch or "main", (subpath or url_subpath or "").strip("/")


async def fetch_skill_from_github(
    repo_url: str,
    branch: str | None = None,
    subpath: str | None = None,
    github_token: str | None = None,
) -> tuple[dict[str, bytes], str]:
    """Fetch skill directory files via GitHub Trees API and return (files_dict, commit_sha)."""
    owner, repo, ref, target_subpath = parse_github_url(repo_url, branch, subpath)
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "AgentHub-Platform"}
    if github_token:
        headers["Authorization"] = f"Bearer {github_token}"

    async with httpx.AsyncClient(timeout=20.0, headers=headers) as client:
        ref_resp = await client.get(f"https://api.github.com/repos/{owner}/{repo}/commits/{ref}")
        if ref_resp.status_code >= 400:
            raise AppError("SKILL_PARSE_ERROR", f"GitHub commit lookup failed ({ref_resp.status_code})", 422)
        commit_sha = ref_resp.json()["sha"]

        tree_resp = await client.get(
            f"https://api.github.com/repos/{owner}/{repo}/git/trees/{commit_sha}",
            params={"recursive": "1"},
        )
        if tree_resp.status_code >= 400:
            raise AppError("SKILL_PARSE_ERROR", f"GitHub tree fetch failed ({tree_resp.status_code})", 422)

        prefix = f"{target_subpath}/" if target_subpath else ""
        blobs = [
            item
            for item in tree_resp.json().get("tree", [])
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
