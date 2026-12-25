"""nullable_artifact_thread_id

Revision ID: e8c3f1a92b15
Revises: d4b9c2e8f103
Create Date: 2026-12-25 20:16:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e8c3f1a92b15"
down_revision: str | None = "d4b9c2e8f103"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column("artifacts", "thread_id", existing_type=sa.Uuid(), nullable=True)


def downgrade() -> None:
    op.alter_column("artifacts", "thread_id", existing_type=sa.Uuid(), nullable=False)
