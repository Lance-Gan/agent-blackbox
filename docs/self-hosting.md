# Start a separate self-hosted workspace

[Project overview](../README.md) · [中文运维手册](deployment.md) · [Security](../SECURITY.md) · [Replay verification](replay-verification.md)

Use this walkthrough for a private acceptance environment on a machine you control. It uses the local ledger and a dedicated Compose project. The demo is anonymous and uses a different database mode. Its volume cannot be repurposed for a team.

## 1. Prepare the deployment

Use a clean checkout at a known commit, Docker and Compose v2.24 or later. See [compose.yaml](../compose.yaml) for the services and [.env.example](../.env.example) for configuration. Use an unused project name and a free loopback port. Protect deployment files and keep credentials out of version control. The default application image tag is shared across local projects using the same Docker engine. Isolate the engine or pin an independent image when testing different builds side by side.

In a fresh shell with no inherited connector credentials, place the following settings in a private file named `.env.team` at the project root. Check any exported shell variables that could override these values. Keep the same project name and file for subsequent commands.

```ini
COMPOSE_PROJECT_NAME=blackbox-team
BB_MODE=self-hosted
BB_PORT=8788
BB_PUBLIC_URL=http://127.0.0.1:8788
BB_STEP_DELAY_MS=0
BB_CONNECTOR=ledger
```

```sh
docker compose --env-file .env.team config --quiet
docker compose --env-file .env.team up -d --build --wait
docker compose --env-file .env.team ps
curl --fail http://127.0.0.1:8788/readyz
```

The migration and password initialization services are one-shot tasks. Expect the API, worker and database to stay up. Verify the worker heartbeat in the console as well. API readiness alone checks database access.

## 2. Bootstrap once

Run the following in a private, unrecorded terminal. The command prints the first administrator token once. Save it directly in a credential manager. It expires after 90 days. Never put the output in an issue, shared log or screenshot.

```sh
docker compose --env-file .env.team exec -T api python -m blackbox bootstrap team --name "Example" --example-orders
```

The `--example-orders` switch creates sample orders for this walkthrough. Omit it for a real workspace. Visit [the local sign-in page](http://127.0.0.1:8788/) and sign in with the new token. The console holds bearer tokens in memory. Choose **中文** if needed.

For recovery on an existing workspace, a trusted deployment operator can run `python -m blackbox issue-admin team --subject ops-owner --ttl-days 30` inside the API container. Check the replacement identity through `GET /v1/me` and review pending work before revoking the earlier credential. Issuing a replacement does not revoke the original.

## 3. Test separation of duties

Create different operator and reviewer identities under **Settings**. Use independent browser sessions. Keep administrator credentials out of agents. The matrix below describes human principals. Machine credentials bound to an agent have a narrower scope.

| Action | Viewer | Operator | Reviewer | Admin |
| --- | :---: | :---: | :---: | :---: |
| Inspect runs and audit events | ✓ | ✓ | ✓ | ✓ |
| Launch tasks and run local evaluations | | ✓ | | ✓ |
| Approve another principal's request | | | ✓ | ✓ |
| Change policies, issue credentials or initiate remote evaluation | | | | ✓ |

With example orders and the default policy, ask the operator to request a ¥5,000 refund on `ORD-7829`. Inspect the approval hold with the reviewer. Confirm the request fingerprint, projected balance and local target before approving. Follow the run to the receipt. Export and [verify the selected interval](replay-verification.md) from an authorized account. In another disposable order, test refusal and confirm that no write followed it.

## 4. Operate and recover

- Monitor `/livez` for the process, `/readyz` for database access and worker heartbeats for progress. Use a separate `BB_METRICS_TOKEN` for [Prometheus](monitoring.md). Track queue age, worker availability, unresolved dispatches and dead letters.
- Before upgrading, retain the current image and configuration, back up PostgreSQL to protected storage and save an independent audit checkpoint. Rehearse restore on a disposable database. See the [backup procedure](deployment.md#备份) and [CI recovery tests](../.github/workflows/verify.yml).
- To stop this project while retaining named volumes, run `docker compose --env-file .env.team down`. Use the same configuration to restart it.
- For use beyond loopback, arrange TLS, a trusted reverse proxy, restricted network access and an accurate `BB_PUBLIC_URL`. Test [OIDC group mappings](deployment.md#oidc), tenant separation, credential expiry and revocation against your identity provider.
- Authorize [external record updates](record-changes.md) separately from read-only tools. Enforce stable operation IDs, atomic deduplication, version checks and receipt lookup at the business adapter. Resolve ambiguous dispatches through reconciliation. Sandbox runs use previously recorded inputs.
- Enabling a remote model can send data outside the deployment. Review both the [refund release rules](evaluations.md#让评估结果约束远程模型) and [tool-selection release checks](runtime-release.md). Exporting a proposal alone does not activate a model.

These steps exercise the private local setup. Production readiness also depends on your identity provider, data handling, adapter contracts, capacity, disaster recovery and operating procedures.
