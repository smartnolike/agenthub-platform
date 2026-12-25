import json
import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime

from sqlalchemy import JSON, DateTime, Text, cast
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.types import TypeDecorator, UserDefinedType
from uuid6 import uuid7

from app.core.config import get_settings


def new_uuid() -> uuid.UUID:
    """Generate time-ordered UUIDv7 for B-Tree friendly primary keys."""
    return uuid7()


def utcnow() -> datetime:
    return datetime.now(UTC)


class _PgVector(UserDefinedType):
    """PostgreSQL pgvector `vector` column type (variable dimension per row)."""

    cache_ok = True

    def get_col_spec(self, **kw) -> str:
        return "vector"

    def bind_expression(self, bindvalue):
        return cast(cast(bindvalue, Text()), self)

    def column_expression(self, col):
        return cast(col, Text())


class VectorType(TypeDecorator):
    """Portable embedding vector column: PostgreSQL pgvector `vector` / SQLite JSON."""

    impl = Text
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            return dialect.type_descriptor(_PgVector())
        return dialect.type_descriptor(JSON())

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        floats = [float(x) for x in value]
        if dialect.name == "postgresql":
            return "[" + ",".join(f"{x:.8g}" for x in floats) + "]"
        return floats

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        if isinstance(value, str):
            s = value.strip()
            if s.startswith("[") and s.endswith("]"):
                inner = s[1:-1].strip()
                return [float(x) for x in inner.split(",")] if inner else []
            return [float(x) for x in json.loads(s)]
        if isinstance(value, (list, tuple)):
            return [float(x) for x in value]
        return None


# Portable JSON type: renders as JSONB on PostgreSQL and JSON on SQLite (for tests).
JSONType = JSON().with_variant(JSONB(), "postgresql")
TZDateTime = DateTime(timezone=True)


class Base(DeclarativeBase):
    pass


_engine = None
_session_factory = None


def get_engine():
    global _engine
    if _engine is None:
        settings = get_settings()
        _engine = create_async_engine(
            settings.database_url,
            echo=False,
            pool_pre_ping=True,
        )
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    global _session_factory
    if _session_factory is None:
        _session_factory = async_sessionmaker(
            bind=get_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
        )
    return _session_factory


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    factory = get_session_factory()
    async with factory() as session:
        yield session
