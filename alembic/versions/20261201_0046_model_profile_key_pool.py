"""Add encrypted additional credentials to model profiles."""

import sqlalchemy as sa

from alembic import op

revision = "0046"
down_revision = "0045"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {item["name"] for item in inspector.get_columns("model_profile")}
    if "additional_api_keys" not in columns:
        op.add_column(
            "model_profile",
            sa.Column("additional_api_keys", sa.JSON(), nullable=True),
        )


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {item["name"] for item in inspector.get_columns("model_profile")}
    if "additional_api_keys" in columns:
        op.drop_column("model_profile", "additional_api_keys")
