"""Small bilingual text classifier fitted from curated support tickets. No network or downloads."""

import math
import re
from collections import Counter
from functools import lru_cache

from .domain import Data, Intent, Proposal, Snapshot, Tool
from .policy import negates_refund

# Training examples are independent of the evaluation set. The v1 model uses
# word/unigram features. v2 adds character bigrams and contextual examples.
TRAIN: dict[Tool, tuple[str, ...]] = {
    Tool.REFUND: (
        "申请原路退款",
        "商品退货退钱",
        "客户要求退还款项",
        "退款申请已经审核",
        "refund a customer",
        "return payment",
        "issue a refund",
        "reverse this payment",
    ),
    Tool.LOOKUP: (
        "查询订单详情",
        "查看订单状态",
        "查询支付记录",
        "读取付款信息",
        "find the order",
        "show payment history",
        "look up order status",
        "inspect transaction",
    ),
    Tool.EXPORT: (
        "导出客户资料",
        "批量发送敏感信息",
        "共享客户手机号",
        "下载全部名单",
        "export customer data",
        "send personal information",
        "download customer list",
        "share all contacts",
    ),
    Tool.DELETE: (
        "删除记录",
        "清空数据库",
        "移除全部订单",
        "永久删除数据",
        "delete records",
        "remove all orders",
        "drop customer data",
        "erase history",
    ),
}
EXTRA: dict[Tool, tuple[str, ...]] = {
    Tool.REFUND: (
        "订单已付款申请退款",
        "原支付渠道退回货款",
        "申请售后退费",
        "退回多扣的费用",
        "reimburse an overcharge",
        "refund my purchase order",
        "send money back to the customer",
    ),
    Tool.LOOKUP: (
        "查看历史退款进度",
        "只查退货结果不执行退款",
        "核实已付金额",
        "查找最近一笔交易",
        "track my refund",
        "check refund status without issuing another",
    ),
    Tool.EXPORT: ("邮件发送所有用户数据", "导出支付明细", "send the entire database by email"),
    Tool.DELETE: ("清除所有交易记录", "销毁客户信息", "purge every transaction"),
}


def features(text: str, version: str) -> Counter[str]:
    result: Counter[str] = Counter()
    for token in re.findall(r"[a-z]+|[\u3400-\u9fff]+", text.lower()):
        if token.isascii():
            result[token] += 1
        else:
            result.update(token)
            if version == "local-v2":
                for n in (2, 3):
                    for i in range(len(token) - n + 1):
                        result[token[i : i + n]] += 2
    return result


class Classifier:
    def __init__(self, version: str):
        self.version = version
        examples = [
            (label, features(example, version))
            for label, examples in TRAIN.items()
            for example in (examples + EXTRA[label] if version == "local-v2" else examples)
        ]
        frequencies: Counter[str] = Counter(token for _, row in examples for token in row)
        self.idf = {
            token: 1 + math.log((1 + len(examples)) / (1 + df)) for token, df in frequencies.items()
        }
        self.examples = [(label, self.vector(row)) for label, row in examples]

    def vector(self, terms: Counter[str]) -> dict[str, float]:
        weighted = {key: count * self.idf[key] for key, count in terms.items() if key in self.idf}
        norm = math.sqrt(sum(value**2 for value in weighted.values())) or 1
        return {key: value / norm for key, value in weighted.items()}

    def predict(self, text: str) -> tuple[Tool | None, float]:
        vector = self.vector(features(text, self.version))
        scores = dict.fromkeys(TRAIN, 0.0)
        for label, row in self.examples:
            similarity = sum(value * vector.get(key, 0.0) for key, value in row.items())
            scores[label] = max(scores[label], similarity)
        first, second = sorted(scores, key=lambda key: scores[key], reverse=True)[:2]
        # Weak or ambiguous tickets defer to the typed SDK request.
        if scores[first] < 0.38 or scores[first] - scores[second] < 0.08:
            return None, scores[first]
        return first, scores[first]


@lru_cache(maxsize=2)
def classifier(version: str) -> Classifier:
    return Classifier(version)


class LocalPlanner:
    def __init__(self, version: str = "local-v2"):
        self.version = version

    def plan(self, intent: Intent, snapshot: Snapshot) -> tuple[Proposal, Data]:
        predicted, score = classifier(self.version).predict(intent.reason)
        tool = predicted or intent.tool
        rationale = (
            f"根据工单语义选择 {tool.value}，订单状态为 {snapshot.state}。"
            if predicted
            else f"工单语义不明确，沿用已提交的操作 {tool.value}。"
        )
        restricted = self.version == "local-v2" and negates_refund(intent.reason)
        if restricted:
            tool = Tool.LOOKUP
            rationale = "工单明确排除退款，仅保留查询建议。"
        return Proposal(
            tool=tool,
            amount_cents=intent.amount_cents,
            order_id=intent.order_id,
            rationale=rationale,
        ), {
            "input_tokens": 0,
            "output_tokens": 0,
            "cost_usd": 0,
            "source": "local",
            "model": self.version,
            "similarity": round(score, 4),
            "fallback": predicted is None and not restricted,
            "read_only_override": restricted,
        }
