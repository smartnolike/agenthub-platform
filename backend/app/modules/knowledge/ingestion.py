import asyncio
import hashlib
import io
import logging
import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import AppError
from app.modules.knowledge.models import KnowledgeBase, KnowledgeChunk, KnowledgeDocument
from app.modules.models.spi import embed_texts_with_model

logger = logging.getLogger(__name__)

MAX_KB_DOCUMENT_BYTES = 25 * 1024 * 1024  # 25 MB per document
MAX_DOC_CHARS = 2_000_000  # 2M char safety ceiling

SUPPORTED_EXTENSIONS: dict[str, str] = {
    ".pdf": "pdf",
    ".docx": "docx",
    ".xlsx": "xlsx",
    ".md": "md",
    ".markdown": "md",
    ".txt": "txt",
}

_PAGE_RE = re.compile(r"\[Page (\d+)\]")
_SHEET_RE = re.compile(r"\[Sheet: ([^\]]+)\]")
_MD_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+)$", re.MULTILINE)


@dataclass
class ChunkPiece:
    chunk_index: int
    content: str
    char_count: int
    token_estimate: int
    metadata: dict[str, Any]


def detect_file_type(filename: str, mime_type: str | None = None) -> str:
    ext = Path(filename or "").suffix.lower()
    if ext in SUPPORTED_EXTENSIONS:
        return SUPPORTED_EXTENSIONS[ext]
    mime = (mime_type or "").split(";")[0].strip().lower()
    if mime == "application/pdf":
        return "pdf"
    if mime == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        return "docx"
    if mime == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
        return "xlsx"
    if mime in ("text/markdown", "text/x-markdown"):
        return "md"
    if mime == "text/plain":
        return "txt"
    raise AppError(
        "VALIDATION_ERROR",
        f"Unsupported document format '{ext or mime}'. Supported formats: PDF, DOCX, XLSX, Markdown (.md), TXT.",
        422,
    )


def _extract_pdf(data: bytes) -> tuple[str, dict[str, Any]]:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        try:
            decrypted = reader.decrypt("")
            if not decrypted:
                raise ValueError("PDF is password-protected/encrypted and cannot be parsed.")
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError("PDF is password-protected/encrypted and cannot be parsed.") from exc

    parts: list[str] = []
    total = 0
    page_count = len(reader.pages)
    for idx, page in enumerate(reader.pages[:500], start=1):
        txt = (page.extract_text() or "").strip()
        if not txt:
            continue
        block = f"[Page {idx}]\n{txt}"
        if total + len(block) > MAX_DOC_CHARS:
            parts.append(block[: max(0, MAX_DOC_CHARS - total)])
            break
        parts.append(block)
        total += len(block) + 2
    extracted = "\n\n".join(parts).strip()
    if page_count > 0 and not extracted:
        raise ValueError(
            "PDF appears to be scanned/image-only with no extractable text layer (OCR is not enabled)."
        )
    return extracted, {"pages": page_count}


def _extract_docx(data: bytes) -> tuple[str, dict[str, Any]]:
    from docx import Document

    doc = Document(io.BytesIO(data))
    parts: list[str] = []
    total = 0

    def _push(text: str) -> bool:
        nonlocal total
        t = text.strip()
        if not t:
            return True
        if total + len(t) > MAX_DOC_CHARS:
            parts.append(t[: max(0, MAX_DOC_CHARS - total)])
            return False
        parts.append(t)
        total += len(t) + 2
        return True

    for p in doc.paragraphs:
        style_name = (p.style.name if p.style else "") or ""
        txt = p.text.strip()
        if not txt:
            continue
        if style_name.lower().startswith("heading"):
            level_digits = "".join(ch for ch in style_name if ch.isdigit())
            level = max(1, min(6, int(level_digits))) if level_digits else 2
            txt = f"{'#' * level} {txt}"
        if not _push(txt):
            break

    if total < MAX_DOC_CHARS:
        for table in doc.tables:
            row_lines = []
            for row in table.rows:
                row_text = " | ".join(cell.text.strip().replace("\n", " ") for cell in row.cells)
                if row_text.strip(" |"):
                    row_lines.append(row_text)
            if row_lines and not _push("\n".join(row_lines)):
                break

    return "\n\n".join(parts).strip(), {
        "paragraphs": len(doc.paragraphs),
        "tables": len(doc.tables),
    }


def _extract_xlsx(data: bytes) -> tuple[str, dict[str, Any]]:
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    parts: list[str] = []
    total = 0
    sheet_names = list(wb.sheetnames[:50])
    try:
        for sheet_name in sheet_names:
            ws = wb[sheet_name]
            lines = [f"[Sheet: {sheet_name}]"]
            for row_idx, row in enumerate(ws.iter_rows(values_only=True)):
                if row_idx >= 10_000:
                    break
                vals = ["" if v is None else str(v).strip() for v in row]
                if not any(vals):
                    continue
                line = "\t".join(vals)
                if total + len(line) + 1 > MAX_DOC_CHARS:
                    break
                lines.append(line)
                total += len(line) + 1
            if len(lines) > 1:
                parts.append("\n".join(lines))
            if total >= MAX_DOC_CHARS:
                break
    finally:
        wb.close()
    return "\n\n".join(parts).strip(), {"sheets": sheet_names}


def parse_document_bytes(filename: str, file_type: str, data: bytes) -> tuple[str, dict[str, Any]]:
    """Extract full structured plain text from PDF, DOCX, XLSX, Markdown, or TXT bytes."""
    if file_type == "pdf":
        return _extract_pdf(data)
    if file_type == "docx":
        return _extract_docx(data)
    if file_type == "xlsx":
        return _extract_xlsx(data)
    if file_type in ("md", "txt"):
        text = data.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n").strip()
        if len(text) > MAX_DOC_CHARS:
            text = text[:MAX_DOC_CHARS]
        return text, {}
    raise AppError("VALIDATION_ERROR", f"Unsupported file_type: {file_type}", 422)


def _split_recursive(text: str, max_len: int, separators: list[str]) -> list[str]:
    """Recursively split oversized text along natural boundaries while preserving original separators."""
    text = text.strip()
    if not text:
        return []
    if len(text) <= max_len:
        return [text]

    for idx, sep in enumerate(separators):
        if sep and sep in text:
            raw_parts = text.split(sep)
            keep_sep_tail = sep in ("。", "！", "？", ". ", "! ", "? ", "; ", "；")
            joiner = " " if sep in (". ", "! ", "? ", "; ", " ") else ("" if sep in ("。", "！", "？", "；") else sep)

            # Expand parts, recursing only on segments still exceeding max_len
            segments: list[str] = []
            for i, p in enumerate(raw_parts):
                seg = (p + sep.strip()) if (keep_sep_tail and i < len(raw_parts) - 1) else p
                seg = seg.strip()
                if not seg:
                    continue
                if len(seg) <= max_len:
                    segments.append(seg)
                else:
                    segments.extend(_split_recursive(seg, max_len, separators[idx + 1 :]))

            if segments:
                # Re-pack small segments with the appropriate separator up to max_len
                # so word-level or sentence-level splits preserve natural spacing
                if sep in ("\n\n", "\n"):
                    return segments
                packed: list[str] = []
                cur = ""
                for seg in segments:
                    if not cur:
                        cur = seg
                    elif len(cur) + len(joiner) + len(seg) <= max_len:
                        cur = f"{cur}{joiner}{seg}"
                    else:
                        packed.append(cur)
                        cur = seg
                if cur:
                    packed.append(cur)
                return packed

    # Final fallback: hard character slicing
    return [text[i : i + max_len].strip() for i in range(0, len(text), max_len) if text[i : i + max_len].strip()]


def chunk_text(
    text: str,
    *,
    chunk_size: int = 800,
    chunk_overlap: int = 120,
    filename: str = "",
    file_type: str = "txt",
) -> list[ChunkPiece]:
    """Split text into overlapping chunks with structural metadata (page, sheet, heading)."""
    cleaned = (text or "").strip()
    if not cleaned:
        return []

    eff_size = max(100, min(8000, int(chunk_size or 800)))
    eff_overlap = max(0, min(eff_size // 2, int(chunk_overlap or 0)))

    # First split by Markdown headings / page / sheet markers if present, keeping markers intact
    separators = ["\n\n", "\n", "。", "！", "？", ". ", "! ", "? ", "; ", "；", " "]
    # For markdown, insert double-newline boundary before headings so sections break cleanly
    if file_type in ("md", "docx"):
        cleaned = re.sub(r"(?<!\n)\n(#{1,6}\s+)", r"\n\n\1", cleaned)

    atoms = _split_recursive(cleaned, eff_size, separators)
    merged: list[str] = []
    buf = ""

    for atom in atoms:
        if not buf:
            buf = atom
            continue
        candidate = f"{buf}\n\n{atom}" if len(buf) + len(atom) + 2 <= eff_size else None
        if candidate is not None:
            buf = candidate
        else:
            merged.append(buf.strip())
            if eff_overlap > 0:
                # Reserve space for `atom` first so content is never truncated/lost
                max_tail = eff_size - len(atom) - 2
                if max_tail > 0:
                    tail = buf[-min(eff_overlap, max_tail) :].strip()
                    # Avoid splitting mid-word at overlap boundary for ASCII text
                    if " " in tail and len(tail) > 20 and tail[0].isascii():
                        tail = tail.split(" ", 1)[1].strip()
                    buf = f"{tail}\n\n{atom}" if tail else atom
                else:
                    buf = atom
            else:
                buf = atom

    if buf.strip():
        merged.append(buf.strip())

    pieces: list[ChunkPiece] = []
    last_page: int | None = None
    last_sheet: str | None = None
    last_section: str | None = None
    cursor = 0

    for idx, content in enumerate(merged):
        page_matches = _PAGE_RE.findall(content)
        if page_matches:
            last_page = int(page_matches[-1])
        sheet_matches = _SHEET_RE.findall(content)
        if sheet_matches:
            last_sheet = sheet_matches[-1].strip()
        heading_matches = _MD_HEADING_RE.findall(content)
        if heading_matches:
            last_section = heading_matches[-1][1].strip()[:120]

        found_pos = cleaned.find(content[:40], max(0, cursor - eff_overlap))
        start_char = found_pos if found_pos >= 0 else cursor
        end_char = start_char + len(content)
        cursor = end_char

        meta: dict[str, Any] = {
            "filename": filename,
            "file_type": file_type,
            "start_char": start_char,
            "end_char": end_char,
        }
        if last_page is not None:
            meta["page"] = last_page
        if last_sheet is not None:
            meta["sheet"] = last_sheet
        if last_section is not None:
            meta["section"] = last_section

        pieces.append(
            ChunkPiece(
                chunk_index=idx,
                content=content,
                char_count=len(content),
                token_estimate=max(1, len(content) // 3),
                metadata=meta,
            )
        )

    return pieces


def compute_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def refresh_kb_counters(db: AsyncSession, kb: KnowledgeBase) -> None:
    doc_cnt = (
        await db.execute(select(func.count(KnowledgeDocument.id)).where(KnowledgeDocument.kb_id == kb.id))
    ).scalar_one()
    chunk_cnt = (
        await db.execute(select(func.count(KnowledgeChunk.id)).where(KnowledgeChunk.kb_id == kb.id))
    ).scalar_one()
    kb.document_count = int(doc_cnt or 0)
    kb.chunk_count = int(chunk_cnt or 0)


async def ingest_document_bytes(
    db: AsyncSession,
    kb: KnowledgeBase,
    doc: KnowledgeDocument,
    raw_bytes: bytes,
    *,
    effective_tenant_id: uuid.UUID | None,
    billing_tenant_id: uuid.UUID | None = None,
    user_id: uuid.UUID | None = None,
) -> KnowledgeDocument:
    """Parse, chunk, optionally embed, and persist chunks for a KnowledgeDocument."""
    doc.status = "processing"
    doc.error_message = None
    await db.commit()

    try:
        text, doc_meta = await asyncio.to_thread(parse_document_bytes, doc.filename, doc.file_type, raw_bytes)
        if not text.strip():
            raise ValueError("No readable text content extracted from document")

        pieces = chunk_text(
            text,
            chunk_size=kb.chunk_size,
            chunk_overlap=kb.chunk_overlap,
            filename=doc.filename,
            file_type=doc.file_type,
        )
        if not pieces:
            raise ValueError("Document produced 0 text chunks")

        vectors: list[list[float]] | None = None
        embed_meta: dict[str, Any] = {}
        embedding_dim: int | None = None

        if kb.embedding_model_id:
            vectors, embed_meta = await embed_texts_with_model(
                db=db,
                model_config_id=kb.embedding_model_id,
                tenant_id=effective_tenant_id,
                texts=[p.content for p in pieces],
                task_type="RETRIEVAL_DOCUMENT",
                billing_tenant_id=billing_tenant_id or effective_tenant_id,
                user_id=user_id,
            )
            if vectors and vectors[0]:
                embedding_dim = len(vectors[0])

        # Replace existing chunks cleanly
        await db.execute(delete(KnowledgeChunk).where(KnowledgeChunk.document_id == doc.id))

        for i, p in enumerate(pieces):
            vec = vectors[i] if vectors else None
            db.add(
                KnowledgeChunk(
                    kb_id=kb.id,
                    document_id=doc.id,
                    chunk_index=p.chunk_index,
                    content=p.content,
                    char_count=p.char_count,
                    token_estimate=p.token_estimate,
                    embedding=vec,
                    embedding_dim=len(vec) if vec else None,
                    metadata_=p.metadata,
                )
            )

        doc.status = "ready"
        doc.error_message = None
        doc.chunk_count = len(pieces)
        doc.char_count = len(text)
        doc.embedding_model_id = kb.embedding_model_id if vectors else None
        doc.metadata_ = {
            **doc_meta,
            "vector_indexed": bool(vectors),
            "embedding_dim": embedding_dim,
            "indexed_chunk_size": kb.chunk_size,
            "indexed_chunk_overlap": kb.chunk_overlap,
            **({"embedding_model": embed_meta.get("model_id")} if embed_meta else {}),
        }
    except Exception as exc:
        logger.warning("Failed to ingest document '%s' (id=%s): %s", doc.filename, doc.id, exc)
        doc.status = "failed"
        doc.error_message = str(exc)[:1000]
        if doc.chunk_count == 0:
            doc.metadata_ = {**(doc.metadata_ or {}), "vector_indexed": False}

    await db.flush()
    await refresh_kb_counters(db, kb)
    await db.commit()
    return doc


def is_document_outdated(kb: KnowledgeBase, doc: KnowledgeDocument) -> bool:
    """Return True if a ready document was indexed with a different embedding model or chunking parameters."""
    if doc.status != "ready":
        return False
    if kb.embedding_model_id != doc.embedding_model_id:
        return True
    meta = doc.metadata_ or {}
    if "indexed_chunk_size" in meta and int(meta["indexed_chunk_size"]) != int(kb.chunk_size):
        return True
    if "indexed_chunk_overlap" in meta and int(meta["indexed_chunk_overlap"]) != int(kb.chunk_overlap):
        return True
    return False


_BG_INGESTION_TASKS: set[asyncio.Task[Any]] = set()


def _track_bg_task(task: asyncio.Task[Any]) -> asyncio.Task[Any]:
    _BG_INGESTION_TASKS.add(task)
    task.add_done_callback(_BG_INGESTION_TASKS.discard)
    return task


async def _run_document_ingestion_bg(
    kb_id: uuid.UUID,
    doc_id: uuid.UUID,
    *,
    effective_tenant_id: uuid.UUID | None,
    billing_tenant_id: uuid.UUID | None,
    user_id: uuid.UUID | None,
) -> None:
    from app.core.database import get_session_factory
    from app.core.storage import get_storage

    try:
        async with get_session_factory()() as db:
            kb = await db.get(KnowledgeBase, kb_id)
            doc = await db.get(KnowledgeDocument, doc_id)
            if not kb or not kb.enabled or not doc or doc.kb_id != kb.id:
                return
            try:
                raw = await get_storage().get_bytes(doc.storage_uri)
            except Exception as exc:
                doc.status = "failed"
                doc.error_message = f"Original document file missing in storage: {exc}"[:1000]
                await db.commit()
                return
            await ingest_document_bytes(
                db,
                kb,
                doc,
                raw,
                effective_tenant_id=effective_tenant_id,
                billing_tenant_id=billing_tenant_id,
                user_id=user_id,
            )
    except Exception as exc:
        logger.warning("Background ingestion crashed for doc %s: %s", doc_id, exc)


def schedule_document_ingestion(
    kb_id: uuid.UUID,
    doc_id: uuid.UUID,
    *,
    effective_tenant_id: uuid.UUID | None,
    billing_tenant_id: uuid.UUID | None,
    user_id: uuid.UUID | None,
) -> asyncio.Task[Any]:
    return _track_bg_task(
        asyncio.create_task(
            _run_document_ingestion_bg(
                kb_id,
                doc_id,
                effective_tenant_id=effective_tenant_id,
                billing_tenant_id=billing_tenant_id,
                user_id=user_id,
            )
        )
    )


async def _run_kb_reindex_bg(
    kb_id: uuid.UUID,
    doc_ids: list[uuid.UUID],
    *,
    effective_tenant_id: uuid.UUID | None,
    billing_tenant_id: uuid.UUID | None,
    user_id: uuid.UUID | None,
) -> None:
    for doc_id in doc_ids:
        await _run_document_ingestion_bg(
            kb_id,
            doc_id,
            effective_tenant_id=effective_tenant_id,
            billing_tenant_id=billing_tenant_id,
            user_id=user_id,
        )


def schedule_kb_reindex(
    kb_id: uuid.UUID,
    doc_ids: list[uuid.UUID],
    *,
    effective_tenant_id: uuid.UUID | None,
    billing_tenant_id: uuid.UUID | None,
    user_id: uuid.UUID | None,
) -> asyncio.Task[Any]:
    return _track_bg_task(
        asyncio.create_task(
            _run_kb_reindex_bg(
                kb_id,
                doc_ids,
                effective_tenant_id=effective_tenant_id,
                billing_tenant_id=billing_tenant_id,
                user_id=user_id,
            )
        )
    )
