"""add_knowledge_base_rag

Revision ID: f3a8c1d7e902
Revises: e8c3f1a92b15
Create Date: 2026-12-25 21:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import context, op
from sqlalchemy.dialects import postgresql

from app.core.database import VectorType

revision: str = "f3a8c1d7e902"
down_revision: str | None = "e8c3f1a92b15"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_table(bind: sa.Connection, table_name: str) -> bool:
    return sa.inspect(bind).has_table(table_name)


def _has_index(bind: sa.Connection, table_name: str, index_name: str) -> bool:
    inspector = sa.inspect(bind)
    if not inspector.has_table(table_name):
        return False
    return any(idx.get("name") == index_name for idx in inspector.get_indexes(table_name))


def _has_column(bind: sa.Connection, table_name: str, column_name: str) -> bool:
    inspector = sa.inspect(bind)
    if not inspector.has_table(table_name):
        return False
    return any(col.get("name") == column_name for col in inspector.get_columns(table_name))


def upgrade() -> None:
    offline = context.is_offline_mode()
    bind = None if offline else op.get_bind()
    is_pg = context.get_context().dialect.name == "postgresql"
    json_type = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

    if is_pg:
        op.execute("CREATE EXTENSION IF NOT EXISTS vector")

    if bind is None or not _has_table(bind, "knowledge_bases"):
        op.create_table(
            "knowledge_bases",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("scope", sa.String(length=16), nullable=False, server_default="tenant"),
            sa.Column("tenant_id", sa.Uuid(), nullable=True),
            sa.Column("slug", sa.String(length=128), nullable=False),
            sa.Column("name", sa.String(length=128), nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("embedding_model_id", sa.Uuid(), nullable=True),
            sa.Column("default_rerank_model_id", sa.Uuid(), nullable=True),
            sa.Column("chunk_size", sa.Integer(), nullable=False, server_default="800"),
            sa.Column("chunk_overlap", sa.Integer(), nullable=False, server_default="120"),
            sa.Column("default_top_k", sa.Integer(), nullable=False, server_default="5"),
            sa.Column("default_retrieval_mode", sa.String(length=16), nullable=False, server_default="hybrid"),
            sa.Column("default_score_threshold", sa.Float(), nullable=False, server_default="0"),
            sa.Column("document_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("chunk_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("created_by", sa.Uuid(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint(
                "(scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)",
                name="chk_knowledge_bases_scope",
            ),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["embedding_model_id"], ["model_configs.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["default_rerank_model_id"], ["model_configs.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["created_by"], ["users.id"]),
            sa.PrimaryKeyConstraint("id"),
        )

    if bind is None or not _has_table(bind, "knowledge_documents"):
        op.create_table(
            "knowledge_documents",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("kb_id", sa.Uuid(), nullable=False),
            sa.Column("tenant_id", sa.Uuid(), nullable=True),
            sa.Column("filename", sa.String(length=255), nullable=False),
            sa.Column("file_type", sa.String(length=32), nullable=False),
            sa.Column("mime_type", sa.String(length=128), nullable=False, server_default="application/octet-stream"),
            sa.Column("size_bytes", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("storage_uri", sa.Text(), nullable=False),
            sa.Column("content_sha256", sa.String(length=64), nullable=False),
            sa.Column("status", sa.String(length=24), nullable=False, server_default="pending"),
            sa.Column("error_message", sa.Text(), nullable=True),
            sa.Column("chunk_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("char_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("embedding_model_id", sa.Uuid(), nullable=True),
            sa.Column("metadata", json_type, nullable=False),
            sa.Column("created_by", sa.Uuid(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(["kb_id"], ["knowledge_bases.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["created_by"], ["users.id"]),
            sa.PrimaryKeyConstraint("id"),
        )

    if bind is None or not _has_index(bind, "knowledge_documents", "idx_kb_docs_kb_time"):
        op.create_index("idx_kb_docs_kb_time", "knowledge_documents", ["kb_id", "created_at"], unique=False)

    if bind is None or not _has_table(bind, "knowledge_chunks"):
        op.create_table(
            "knowledge_chunks",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("kb_id", sa.Uuid(), nullable=False),
            sa.Column("document_id", sa.Uuid(), nullable=False),
            sa.Column("chunk_index", sa.Integer(), nullable=False),
            sa.Column("content", sa.Text(), nullable=False),
            sa.Column("char_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("token_estimate", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("embedding", VectorType(), nullable=True),
            sa.Column("embedding_dim", sa.Integer(), nullable=True),
            sa.Column("metadata", json_type, nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(["kb_id"], ["knowledge_bases.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["document_id"], ["knowledge_documents.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )

    if bind is None or not _has_index(bind, "knowledge_chunks", "idx_kb_chunks_kb_doc_idx"):
        op.create_index(
            "idx_kb_chunks_kb_doc_idx",
            "knowledge_chunks",
            ["kb_id", "document_id", "chunk_index"],
            unique=False,
        )

    if bind is None or not _has_table(bind, "agent_knowledge_bindings"):
        op.create_table(
            "agent_knowledge_bindings",
            sa.Column("agent_id", sa.Uuid(), nullable=False),
            sa.Column("kb_id", sa.Uuid(), nullable=False),
            sa.Column("top_k", sa.Integer(), nullable=False, server_default="5"),
            sa.Column("retrieval_mode", sa.String(length=16), nullable=False, server_default="hybrid"),
            sa.Column("rerank_model_id", sa.Uuid(), nullable=True),
            sa.Column("score_threshold", sa.Float(), nullable=False, server_default="0"),
            sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["kb_id"], ["knowledge_bases.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["rerank_model_id"], ["model_configs.id"], ondelete="SET NULL"),
            sa.PrimaryKeyConstraint("agent_id", "kb_id"),
        )

    if bind is None or not _has_column(bind, "agent_versions", "knowledge_snapshot"):
        op.add_column(
            "agent_versions",
            sa.Column(
                "knowledge_snapshot",
                json_type,
                nullable=False,
                server_default=sa.text("'[]'::jsonb") if is_pg else sa.text("'[]'"),
            ),
        )


def downgrade() -> None:
    offline = context.is_offline_mode()
    bind = None if offline else op.get_bind()

    if bind is None or _has_column(bind, "agent_versions", "knowledge_snapshot"):
        op.drop_column("agent_versions", "knowledge_snapshot")
    if bind is None or _has_table(bind, "agent_knowledge_bindings"):
        op.drop_table("agent_knowledge_bindings")
    if bind is None or _has_index(bind, "knowledge_chunks", "idx_kb_chunks_kb_doc_idx"):
        op.drop_index("idx_kb_chunks_kb_doc_idx", table_name="knowledge_chunks")
    if bind is None or _has_table(bind, "knowledge_chunks"):
        op.drop_table("knowledge_chunks")
    if bind is None or _has_index(bind, "knowledge_documents", "idx_kb_docs_kb_time"):
        op.drop_index("idx_kb_docs_kb_time", table_name="knowledge_documents")
    if bind is None or _has_table(bind, "knowledge_documents"):
        op.drop_table("knowledge_documents")
    if bind is None or _has_table(bind, "knowledge_bases"):
        op.drop_table("knowledge_bases")
