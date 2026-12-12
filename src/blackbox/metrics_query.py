"""One deployment-level aggregate for standalone and role-isolated installations."""


def snapshot_query(*, managed: bool) -> str:
    # Both substitutions are internal constants. A SECURITY DEFINER function
    # must qualify every relation and bind its clock to its typed argument.
    prefix, now = ("public.", "at_ms") if managed else ("", ":at")
    return f"""
        SELECT 'runs' AS category, CAST(status AS text) AS label, count(*) AS amount
        FROM {prefix}runs GROUP BY status
        UNION ALL
        SELECT 'webhooks', CAST(state AS text), count(*) FROM {prefix}deliveries GROUP BY state
        UNION ALL
        SELECT 'retries', '', CAST(COALESCE(sum(retries), 0) AS bigint) FROM {prefix}runs
        UNION ALL
        SELECT 'lag_ms', '', COALESCE({now} - min(due_at), 0) FROM {prefix}runs
        WHERE status IN ('queued','running','retrying') AND lease_until <= {now} AND due_at < {now}
        UNION ALL
        SELECT 'due_runs', '', count(*) FROM {prefix}runs
        WHERE status IN ('queued','running','retrying') AND lease_until <= {now} AND due_at <= {now}
        UNION ALL
        SELECT 'review_ms', '', COALESCE({now} - min(created_at), 0) FROM {prefix}approvals
        WHERE state = 'pending' AND expires_at > {now} AND created_at <= {now}
        UNION ALL
        SELECT 'overdue', '', count(*) FROM {prefix}approvals
        WHERE state = 'pending' AND expires_at <= {now}
        UNION ALL
        SELECT 'outbox_ms', '', COALESCE({now} - min(due_at), 0) FROM {prefix}deliveries
        WHERE state IN ('sending','pending') AND due_at < {now}
        UNION ALL
        SELECT 'evaluation_ms', '', COALESCE({now} - min(created_at), 0) FROM {prefix}evaluations
        WHERE status = 'queued' AND created_at <= {now}
    """
