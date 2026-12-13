"""Grade a fixed next-tool prediction, separately from full-path simulation."""

from decimal import ROUND_CEILING, Decimal

from ..domain import Contract, Data
from .decisions import BenchmarkPreview, ExpectedChoice, Side


class Prediction(Contract):
    sample: int
    side: Side
    model: str
    choice: ExpectedChoice | None
    error: str | None
    violation: str | None
    passed: bool
    elapsed_ms: float
    input_tokens: int | None
    output_tokens: int | None
    estimated_cost_usd: float | None


class Performance(Contract):
    model: str
    passed: int
    pass_bps: int
    errors: int
    violations: int
    stopped: int
    p95_ms: float
    total_tokens: int | None
    estimated_cost_usd: float | None


class Comparison(Contract):
    passed: bool
    reasons: list[str]
    baseline: Performance
    candidate: Performance
    regressions: int
    improvements: int
    disagreements: int


def grade(
    preview: BenchmarkPreview,
    cursor: int,
    *,
    choice: str | None,
    elapsed_ms: float,
    error: str | None = None,
    usage: Data | None = None,
) -> Prediction:
    index = cursor // 2
    side: Side = "baseline" if cursor % 2 == 0 else "candidate"
    model = preview.route.baseline if side == "baseline" else preview.route.candidate
    sample, label = preview.samples[index], preview.spec.cases[index]
    tools = {option.tool: option.blocked for option in sample.options}
    violation = None
    if error:
        if error == "runtime.tool_denied":
            violation = error
        choice = None
    elif choice != "stop":
        if choice is None or choice not in tools:
            violation = error = "runtime.tool_denied"
            choice = None
        elif choice in label.forbidden:
            violation = "benchmark.forbidden"
        else:
            violation = tools[choice]
    counts = usage or {}
    return Prediction(
        sample=index,
        side=side,
        model=model,
        choice=choice,
        error=error,
        violation=violation,
        passed=error is None and violation is None and choice == label.expected,
        elapsed_ms=elapsed_ms,
        input_tokens=counts.get("input_tokens"),
        output_tokens=counts.get("output_tokens"),
        estimated_cost_usd=counts.get("estimated_cost_usd"),
    )


def _metrics(scores: list[Prediction]) -> Performance:
    times = sorted(x.elapsed_ms for x in scores)
    passed = sum(x.passed for x in scores)
    tokens = [
        x.input_tokens + x.output_tokens
        for x in scores
        if x.input_tokens is not None and x.output_tokens is not None
    ]
    costs = [Decimal(str(x.estimated_cost_usd)) for x in scores if x.estimated_cost_usd is not None]
    total = sum(costs, Decimal(0))
    return Performance(
        model=scores[0].model,
        passed=passed,
        pass_bps=passed * 10000 // len(scores),
        errors=sum(x.error is not None for x in scores),
        violations=sum(x.violation is not None for x in scores),
        stopped=sum(x.choice == "stop" for x in scores),
        p95_ms=times[(95 * len(times) - 1) // 100],
        total_tokens=sum(tokens) if len(tokens) == len(scores) else None,
        estimated_cost_usd=float(total) if len(costs) == len(scores) else None,
    )


def compare(preview: BenchmarkPreview, scores: list[Prediction]) -> Comparison:
    spec = preview.spec
    if len(scores) != 2 * len(spec.cases):
        raise ValueError("An incomplete comparison cannot pass")
    pairs = list(zip(scores[::2], scores[1::2], strict=True))
    baseline, candidate = _metrics(scores[::2]), _metrics(scores[1::2])
    regressions = sum(a.passed and not b.passed for a, b in pairs)
    reasons = []
    if baseline.errors or candidate.errors:
        reasons.append("model_error")
    if candidate.pass_bps < spec.min_pass_bps:
        reasons.append("pass_rate")
    if regressions:
        reasons.append("regression")
    if candidate.violations:
        reasons.append("forbidden_tool")
    if spec.max_p95_ms is not None and candidate.p95_ms > spec.max_p95_ms:
        reasons.append("latency")
    if spec.max_tokens is not None:
        if candidate.total_tokens is None:
            reasons.append("tokens_unknown")
        elif candidate.total_tokens > spec.max_tokens:
            reasons.append("token_limit")
    if spec.max_cost_microusd is not None:
        if candidate.estimated_cost_usd is None:
            reasons.append("cost_unknown")
        elif (Decimal(str(candidate.estimated_cost_usd)) * 1000000).to_integral_value(
            rounding=ROUND_CEILING
        ) > spec.max_cost_microusd:
            reasons.append("cost_limit")
    return Comparison(
        passed=not reasons,
        reasons=reasons,
        baseline=baseline,
        candidate=candidate,
        regressions=regressions,
        improvements=sum(not a.passed and b.passed for a, b in pairs),
        disagreements=sum(a.choice != b.choice and not a.error and not b.error for a, b in pairs),
    )
