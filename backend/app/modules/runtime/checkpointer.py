import logging
from typing import Any

from langgraph.checkpoint.memory import MemorySaver

from app.core.config import get_settings

logger = logging.getLogger(__name__)

_checkpointer: Any = None
_pool: Any = None


def _to_psycopg_conninfo(database_url: str) -> str:
    """Convert SQLAlchemy asyncpg/sync URL to standard libpq/psycopg3 conninfo."""
    url = database_url
    for prefix in ("postgresql+asyncpg://", "postgresql+psycopg://"):
        if url.startswith(prefix):
            return "postgresql://" + url[len(prefix) :]
    return url


async def init_checkpointer() -> Any:
    """Initialize global LangGraph checkpointer (PostgreSQL langgraph_cp schema or MemorySaver fallback)."""
    global _checkpointer, _pool
    settings = get_settings()

    if not settings.database_url.startswith("postgresql"):
        _checkpointer = MemorySaver()
        logger.info("Checkpointer initialized with MemorySaver (non-PostgreSQL database)")
        return _checkpointer

    import psycopg
    from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool

    conninfo = _to_psycopg_conninfo(settings.database_url)

    # Best-effort schema creation (safe for Cloud SQL IAM users without superuser privilege
    # when DBA has already pre-created `langgraph_cp` and granted USAGE/CREATE).
    try:
        async with await psycopg.AsyncConnection.connect(conninfo, autocommit=True) as conn:
            await conn.execute("CREATE SCHEMA IF NOT EXISTS langgraph_cp")
    except Exception as exc:
        logger.warning("Skipping CREATE SCHEMA langgraph_cp (assuming pre-created by DBA): %s", exc)

    _pool = AsyncConnectionPool(
        conninfo=conninfo,
        max_size=10,
        open=False,
        kwargs={
            "autocommit": True,
            "prepare_threshold": 0,
            "row_factory": dict_row,
            "options": "-c search_path=langgraph_cp",
        },
    )
    await _pool.open()
    saver = AsyncPostgresSaver(_pool)
    await saver.setup()
    _checkpointer = saver
    logger.info("Checkpointer initialized with AsyncPostgresSaver (schema=langgraph_cp)")
    return _checkpointer


def get_checkpointer() -> Any:
    global _checkpointer
    if _checkpointer is None:
        _checkpointer = MemorySaver()
    return _checkpointer


async def close_checkpointer() -> None:
    global _checkpointer, _pool
    if _pool is not None:
        await _pool.close()
        _pool = None
    _checkpointer = None
