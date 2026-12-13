"""Guard the lock ordering between workspace serialization and appending evidence."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from blackbox.audit import record, verify_chain
from blackbox.db import tenant_for


def test_workspace_writers_serialize_but_do_not_block_independent_audit_append(database):
    if database.sqlite:
        pytest.skip("SQLite serializes writers via BEGIN IMMEDIATE")
    # Hold the normal policy/quota lock on connection 1. An independent worker
    # holding the audit head must still be able to check events.tenant's FK on
    # connection 2. A finite timeout turns the former lock cycle into a reliable
    # failure without relying on scheduler timing or killing a transaction.
    with database.transaction(write=True) as owner:
        workspace = tenant_for(owner, "alpha", lock=True)
        with database.transaction(write=True) as worker:
            worker.execute(text("SET LOCAL lock_timeout = '1500ms'"))
            first = record(worker, "alpha", "worker.claimed", "worker", {})
        with pytest.raises(OperationalError) as blocked, database.transaction(write=True) as second:
            second.execute(text("SET LOCAL lock_timeout = '200ms'"))
            tenant_for(second, "alpha", lock=True)
        assert blocked.value.orig.sqlstate == "55P03"
        workspace.policy = {**workspace.policy, "suspended": True}
        last = record(owner, "alpha", "test.suspended", "admin", {})
        assert last.previous_hash == first.hash
    with database.transaction() as session:
        assert tenant_for(session, "alpha").policy["suspended"]
        assert verify_chain(session, "alpha")["checked"] == last.sequence
