import asyncio
import base64
import io
import logging
import mimetypes
from pathlib import Path
from typing import Any

from app.core.storage import get_storage

logger = logging.getLogger(__name__)

MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024  # 20 MB per uploaded file
MAX_ATTACHMENTS_PER_MESSAGE = 5
MAX_INLINE_TEXT_CHARS = 32_000
MAX_IMAGE_INLINE_BYTES = 8 * 1024 * 1024  # 8 MB cap for inline base64 Vision payload

VISION_IMAGE_MIMES = {"image/png", "image/jpeg", "image/gif", "image/webp"}

_TEXT_EXTENSIONS = {
    ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".yaml", ".yml",
    ".xml", ".html", ".htm", ".log", ".py", ".js", ".ts", ".tsx", ".jsx",
    ".sql", ".sh", ".bash", ".go", ".rs", ".java", ".c", ".cpp", ".h",
    ".css", ".toml", ".ini", ".cfg", ".conf", ".properties",
}

_TEXT_MIMES = {
    "application/json",
    "application/xml",
    "application/x-yaml",
    "application/yaml",
    "application/javascript",
    "application/x-sh",
    "application/sql",
}


def sanitize_attachment_filename(name: str | None) -> str:
    base = Path((name or "upload.bin").replace("\\", "/")).name
    cleaned = "".join(ch for ch in base if ch not in '\r\n"\\/:*?"<>|' and ord(ch) >= 32).strip()
    return (cleaned or "upload.bin")[:180]


def guess_mime_type(filename: str, provided_mime: str | None = None) -> str:
    if provided_mime and provided_mime != "application/octet-stream":
        return provided_mime.split(";")[0].strip().lower()
    guessed, _ = mimetypes.guess_type(filename)
    return (guessed or "application/octet-stream").lower()


def _extract_pdf_text(data: bytes, max_chars: int) -> tuple[str, bool]:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    parts: list[str] = []
    total = 0
    truncated = False
    for idx, page in enumerate(reader.pages[:80], start=1):
        txt = (page.extract_text() or "").strip()
        if not txt:
            continue
        chunk = f"[Page {idx}]\n{txt}\n"
        if total + len(chunk) > max_chars:
            parts.append(chunk[: max(0, max_chars - total)])
            truncated = True
            break
        parts.append(chunk)
        total += len(chunk)
    if len(reader.pages) > 80:
        truncated = True
    return "\n".join(parts).strip(), truncated


def _extract_docx_text(data: bytes, max_chars: int) -> tuple[str, bool]:
    from docx import Document

    doc = Document(io.BytesIO(data))
    parts: list[str] = []
    total = 0
    truncated = False

    def _push(line: str) -> bool:
        nonlocal total, truncated
        if not line:
            return True
        if total + len(line) + 1 > max_chars:
            parts.append(line[: max(0, max_chars - total)])
            truncated = True
            return False
        parts.append(line)
        total += len(line) + 1
        return True

    for p in doc.paragraphs:
        if not _push(p.text.strip()):
            break
    if not truncated:
        for table in doc.tables:
            for row in table.rows:
                row_text = " | ".join(cell.text.strip().replace("\n", " ") for cell in row.cells)
                if not _push(row_text):
                    break
            if truncated:
                break
    return "\n".join(parts).strip(), truncated


def _extract_xlsx_text(data: bytes, max_chars: int) -> tuple[str, bool]:
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    parts: list[str] = []
    total = 0
    truncated = False
    try:
        for sheet_name in wb.sheetnames[:10]:
            ws = wb[sheet_name]
            header = f"[Sheet: {sheet_name}]"
            if total + len(header) + 1 > max_chars:
                truncated = True
                break
            parts.append(header)
            total += len(header) + 1
            for row_idx, row in enumerate(ws.iter_rows(values_only=True)):
                if row_idx >= 300:
                    truncated = True
                    break
                vals = ["" if v is None else str(v) for v in row]
                if not any(vals):
                    continue
                line = "\t".join(vals)
                if total + len(line) + 1 > max_chars:
                    parts.append(line[: max(0, max_chars - total)])
                    truncated = True
                    break
                parts.append(line)
                total += len(line) + 1
            if truncated:
                break
    finally:
        wb.close()
    return "\n".join(parts).strip(), truncated


def extract_text_preview(
    filename: str,
    mime_type: str,
    data: bytes,
    max_chars: int = MAX_INLINE_TEXT_CHARS,
) -> tuple[str | None, bool]:
    """Extract readable plain text from text/code/PDF/DOCX/XLSX attachments."""
    ext = Path(filename).suffix.lower()
    mime = (mime_type or "").lower()

    try:
        if ext == ".pdf" or mime == "application/pdf":
            return _extract_pdf_text(data, max_chars)
        if ext == ".docx" or mime == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
            return _extract_docx_text(data, max_chars)
        if ext == ".xlsx" or mime == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
            return _extract_xlsx_text(data, max_chars)
        if mime.startswith("text/") or mime in _TEXT_MIMES or ext in _TEXT_EXTENSIONS:
            text = data.decode("utf-8", errors="replace")
            if len(text) > max_chars:
                return text[:max_chars], True
            return text, False
    except Exception as exc:
        logger.warning("Failed to extract text from attachment '%s': %s", filename, exc)
        return f"[Text extraction failed: {type(exc).__name__}: {exc}]", False

    return None, False


async def prepare_user_message_with_attachments(
    user_message: str,
    attachments: list[dict[str, Any]],
    sandbox_manager: Any | None = None,
) -> tuple[Any, list[str]]:
    """Build a LangChain message (multimodal if images present) and optionally stage files in Sandbox.

    Returns (message_for_graph, synced_sandbox_paths).
    """
    if not attachments:
        return ("user", user_message), []

    storage = get_storage()
    image_blocks: list[dict[str, Any]] = []
    file_context_blocks: list[str] = []
    synced_paths: list[str] = []
    used_sandbox_names: set[str] = set()

    for att in attachments[:MAX_ATTACHMENTS_PER_MESSAGE]:
        filename = sanitize_attachment_filename(att.get("filename"))
        mime = (att.get("mime_type") or "application/octet-stream").lower()
        size_bytes = int(att.get("size_bytes") or 0)
        storage_uri = att.get("storage_uri")
        if not storage_uri:
            continue

        try:
            raw_bytes = await storage.get_bytes(storage_uri)
        except Exception as exc:
            logger.warning("Failed to read attachment '%s' from storage: %s", filename, exc)
            file_context_blocks.append(f'<attached_file name="{filename}" error="Failed to read attachment from storage" />')
            continue

        sandbox_path: str | None = None
        if sandbox_manager is not None:
            try:
                unique_name = filename
                stem, suffix = Path(filename).stem, Path(filename).suffix
                counter = 1
                while unique_name in used_sandbox_names:
                    unique_name = f"{stem}_{counter}{suffix}"
                    counter += 1
                used_sandbox_names.add(unique_name)

                handle = await sandbox_manager.get_or_create()
                dest = f"/workspace/uploads/{unique_name}"
                await sandbox_manager.provider.write_file(handle, dest, raw_bytes)
                sandbox_path = dest
                synced_paths.append(dest)
            except Exception as exc:
                logger.warning("Failed to stage attachment '%s' into sandbox: %s", filename, exc)

        if mime in VISION_IMAGE_MIMES:
            if len(raw_bytes) <= MAX_IMAGE_INLINE_BYTES:
                b64 = base64.b64encode(raw_bytes).decode("ascii")
                image_blocks.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})
            extra = f' sandbox_path="{sandbox_path}"' if sandbox_path else ""
            file_context_blocks.append(
                f'<attached_image name="{filename}" mime="{mime}" size_bytes="{size_bytes or len(raw_bytes)}"{extra} />'
            )
            continue

        extracted, truncated = await asyncio.to_thread(extract_text_preview, filename, mime, raw_bytes)
        attrs = f'name="{filename}" mime="{mime}" size_bytes="{size_bytes or len(raw_bytes)}"'
        if sandbox_path:
            attrs += f' sandbox_path="{sandbox_path}"'
        if extracted:
            trunc_note = "\n[... content truncated; full file available in sandbox ...]" if (truncated and sandbox_path) else (
                "\n[... content truncated at 32KB ...]" if truncated else ""
            )
            file_context_blocks.append(f"<attached_file {attrs}>\n{extracted}{trunc_note}\n</attached_file>")
        elif sandbox_path:
            file_context_blocks.append(
                f"<attached_file {attrs}>Binary file staged in sandbox at {sandbox_path}. Use sandbox_exec to inspect it.</attached_file>"
            )
        else:
            file_context_blocks.append(
                f"<attached_file {attrs}>Binary file format not directly readable without Sandbox enabled.</attached_file>"
            )

    combined_text = user_message.strip()
    if file_context_blocks:
        prefix = "<user_attachments>\n" + "\n\n".join(file_context_blocks) + "\n</user_attachments>"
        combined_text = f"{prefix}\n\n{combined_text}" if combined_text else prefix

    if image_blocks:
        from langchain_core.messages import HumanMessage

        content_blocks: list[dict[str, Any]] = []
        if combined_text:
            content_blocks.append({"type": "text", "text": combined_text})
        content_blocks.extend(image_blocks)
        return HumanMessage(content=content_blocks), synced_paths

    return ("user", combined_text), synced_paths
