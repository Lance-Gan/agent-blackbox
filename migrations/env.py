from alembic import context

from blackbox.config import Settings
from blackbox.db import Database
from blackbox.schema import Base


def migrate() -> None:
    db = Database(context.config.attributes.get("database_url") or Settings().database_url)
    try:
        with db.engine.connect() as connection:
            context.configure(
                connection=connection, target_metadata=Base.metadata, compare_type=True
            )
            with context.begin_transaction():
                context.run_migrations()
    finally:
        db.dispose()


migrate()
