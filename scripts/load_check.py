"""Small reproducible acceptance workload, only on an explicitly selected loopback demo."""

import argparse
import asyncio
import json
import math
import time
import uuid
from collections import Counter
from typing import Any
from urllib.parse import urlsplit

import httpx


def p95(values: list[float]) -> float:
    return round(sorted(values)[math.ceil(len(values) * 0.95) - 1], 2)


async def exercise(url: str, total: int, parallel: int) -> dict[str, Any]:
    if urlsplit(url).hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("Use a disposable local demo")
    if not (1 <= total <= 160 and 1 <= parallel <= 24):
        raise ValueError("Expected 1–160 runs, 1–24 clients")
    prefix = "check-" + uuid.uuid4().hex
    async with httpx.AsyncClient(
        base_url=url, trust_env=False, timeout=30, headers={"X-Blackbox-Client": "console"}
    ) as client:
        assert (await client.get("/auth/config")).raise_for_status().json()["demo"]
        orders = (await client.get("/v1/orders")).raise_for_status().json()
        limit = asyncio.Semaphore(parallel)
        latency: list[float] = []
        codes: Counter[int] = Counter()

        async def submit(index: int) -> str:
            async with limit:
                start = time.perf_counter()
                response = await client.post(
                    "/v1/runs",
                    headers={"Idempotency-Key": f"{prefix}:{index}"},
                    json={
                        "sandbox": True,
                        "intent": {
                            "tool": "payments.refund",
                            "order_id": "ORD-7829",
                            "amount_cents": 35_000 + index,
                            "reason": "Customer refund request",
                        },
                    },
                )
                response.raise_for_status()
                latency.append((time.perf_counter() - start) * 1000)
                codes[response.status_code] += 1
                return str(response.json()["id"])

        started = time.perf_counter()
        # Interleave duplicate submissions at admission, with a single stable key per case.
        inputs = [i for i in range(total) for _ in range(2 if i % 5 == 0 else 1)]
        tasks = await asyncio.gather(*(submit(i) for i in inputs))
        ids = set(tasks)
        assert len(ids) == total and codes[201] == total and codes[200] == len(inputs) - total
        while time.perf_counter() - started < 180:
            page = (await client.get("/v1/runs?limit=200&sandbox=true")).raise_for_status().json()
            runs = [r for r in page if r["id"] in ids]
            if len(runs) == total and all(r["finished_at"] for r in runs):
                break
            await asyncio.sleep(0.35)
        else:
            raise TimeoutError("Tasks did not settle in 180 s")
        elapsed = time.perf_counter() - started
        outcomes = Counter(r["status"] for r in runs)
        output = {
            "unique_runs": total,
            "parallel_clients": parallel,
            "posts": len(inputs),
            "idempotent_responses": codes[200],
            "outcomes": outcomes,
            "submit_p95_ms": p95(latency),
            "workflow_p95_ms": p95([r["finished_at"] - r["created_at"] for r in runs]),
            "elapsed_s": round(elapsed, 3),
            "throughput_runs_s": round(total / elapsed, 2),
        }
        assert outcomes["succeeded"] == total, output
        assert all(r["output"]["verified"] and r["output"]["sandbox"] for r in runs)
        assert (await client.get("/v1/orders")).json() == orders
        assert (await client.get("/v1/audit/verify")).raise_for_status().json()["valid"]
        return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    parser.add_argument("--runs", type=int, default=100)
    parser.add_argument("--parallel", type=int, default=12)
    args = parser.parse_args()
    print(json.dumps(asyncio.run(exercise(args.url, args.runs, args.parallel)), indent=2))
