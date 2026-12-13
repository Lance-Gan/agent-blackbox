"""One deployment-level aggregate for standalone and role-isolated installations."""


def snapshot_query(*, managed: bool) -> str:
    # Both substitutions are internal constants. A SECURITY DEFINER function
    # must qualify every relation and bind its clock to its typed argument.
    prefix, now = ("public.", "at_ms") if managed else ("", ":at")
    # The executor can reclaim expired waits and must finish receipt verification after a deadline.
    effective_due = "CASE WHEN step <> 'verify' AND deadline < due_at THEN deadline ELSE due_at END"
    active = "status IN ('queued','running','retrying','awaiting_input','awaiting_approval')"
    return f"""
        SELECT 'runs' AS category, CAST(status AS text) AS label, count(*) AS amount
        FROM {prefix}runs GROUP BY status
        UNION ALL
        SELECT CASE WHEN source IS NULL THEN 'sessions' ELSE 'sandbox_sessions' END,
               CAST(status AS text), count(*) FROM {prefix}agent_sessions GROUP BY 1, 2
        UNION ALL
        SELECT 'session_lag_ms', '', COALESCE({now} - min({effective_due}), 0)
        FROM {prefix}agent_sessions WHERE {active} AND lease_until <= {now}
            AND (due_at <= {now} OR (step <> 'verify' AND deadline <= {now}))
        UNION ALL
        SELECT 'due_sessions', '', count(*) FROM {prefix}agent_sessions
        WHERE {active} AND lease_until <= {now} AND (due_at <= {now} OR (step <> 'verify' AND deadline <= {now}))
        UNION ALL
        SELECT 'session_review_ms', '', COALESCE({now} - min(updated_at), 0)
        FROM {prefix}agent_sessions WHERE status = 'awaiting_approval'
            AND due_at > {now} AND deadline > {now} AND updated_at <= {now}
        UNION ALL
        SELECT 'session_input_ms', '', COALESCE({now} - min(updated_at), 0)
        FROM {prefix}agent_sessions WHERE status = 'awaiting_input'
            AND due_at > {now} AND deadline > {now} AND updated_at <= {now}
        UNION ALL
        SELECT 'session_overdue', '', count(*) FROM {prefix}agent_sessions
        WHERE status IN ('awaiting_approval','awaiting_input') AND (due_at <= {now} OR deadline <= {now})
        UNION ALL
        SELECT 'session_retries', '', CAST(COALESCE(sum(retries), 0) AS bigint)
        FROM {prefix}agent_sessions WHERE source IS NULL
        UNION ALL
        SELECT 'session_recoveries', '', CAST(COALESCE(sum(recoveries), 0) AS bigint)
        FROM {prefix}agent_sessions WHERE source IS NULL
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
