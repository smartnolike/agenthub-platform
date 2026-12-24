"""add_secret_category

Revision ID: d4b9c2e8f103
Revises: a7e3d9f1b204
Create Date: 2026-12-24 19:40:00.000000
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d4b9c2e8f103"
down_revision: str | None = "a7e3d9f1b204"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "secrets",
        sa.Column(
            "category",
            sa.String(length=32),
            nullable=False,
            server_default=sa.text("'general'"),
        ),
    )


def downgrade() -> None:
    op.drop_column("secrets", "category")
