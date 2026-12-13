"""Python SDK for Agent Blackbox. Network calls are explicit and synchronous."""

from .attestation import verify_signed_export
from .audit import AuditIntegrityError, export_audit, verify_export
from .benchmark import verify_benchmark, verify_signed_benchmark
from .client import Blackbox, BlackboxError, DeliveryState, Fault, Tool
from .experiment import verify_experiment, verify_signed_experiment
from .replay import verify_replay, verify_signed_replay
from .webhook import VerifiedWebhook, WebhookError, verify_webhook

__version__ = "0.3.2"

__all__ = [
    "AuditIntegrityError",
    "Blackbox",
    "BlackboxError",
    "DeliveryState",
    "Fault",
    "Tool",
    "VerifiedWebhook",
    "WebhookError",
    "__version__",
    "export_audit",
    "verify_benchmark",
    "verify_experiment",
    "verify_export",
    "verify_replay",
    "verify_signed_benchmark",
    "verify_signed_experiment",
    "verify_signed_export",
    "verify_signed_replay",
    "verify_webhook",
]
