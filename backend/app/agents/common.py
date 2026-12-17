"""Shared helpers for agents: a step trace (shown in the UI pipeline) and activity logging."""
from __future__ import annotations

import time
from contextlib import contextmanager

from sqlalchemy.orm import Session

from ..models import AgentActivity, Business, Buyer, Invoice


class AgentTrace:
    def __init__(self):
        self.steps: list[dict] = []

    @contextmanager
    def step(self, agent: str, action: str):
        rec = {"agent": agent, "action": action, "status": "ok", "summary": "", "ms": 0}
        t = time.perf_counter()
        try:
            yield rec
        except Exception as exc:
            rec["status"] = "error"
            rec["summary"] = rec["summary"] or str(exc)[:300]
            raise
        finally:
            rec["ms"] = int((time.perf_counter() - t) * 1000)
            self.steps.append(rec)


def log_activity(db: Session, business: Business, agent: str, action: str, summary: str,
                 buyer: Buyer | None = None, invoice: Invoice | None = None, details: dict | None = None) -> None:
    db.add(AgentActivity(business_id=business.id, agent=agent, action=action, summary=summary,
                         buyer_id=buyer.id if buyer else None, invoice_id=invoice.id if invoice else None,
                         details=details or {}))
