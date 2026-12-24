"""add_agent_run_metadata

Revision ID: a7e3d9f1b204
Revises: c092f9b4c724
Create Date: 2026-12-24 14:40:00.000000
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a7e3d9f1b204"
down_revision: str | None = "c092f9b4c724"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    default_expr = sa.text("'{}'::jsonb") if bind.dialect.name == "postgresql" else sa.text("'{}'")
    op.add_column(
        "agent_runs",
        sa.Column(
            "metadata",
            sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql"),
            nullable=False,
            server_default=default_expr,
        ),
    )


def downgrade() -> None:
    op.drop_column("agent_runs", "metadata")
