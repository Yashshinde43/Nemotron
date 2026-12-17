"""Hindsight persistent memory integration (hindsight-client >= 1.3).

Design
------
* One Hindsight memory bank per business  -> ``{prefix}-{business.slug}``. This hard-isolates tenants.
* Every memory is tagged ``buyer:<id>``, ``invoice:<number>``, ``event:<type>``, ``provenance:<kind>`` so recall
  can be scoped to one buyer with ``tags_match="any_strict"``.
* Provenance is written both as a tag/metadata AND inside the memory text, so Hindsight's own fact extraction
  keeps verified events, user-reported events, simulated demo events and AI predictions distinct.
* Every call is audited in the ``memory_events`` table for the Memory Inspector. That table is an audit log only:
  recall/reflect ALWAYS go to Hindsight. If Hindsight is not reachable we raise ``MemoryUnavailable`` – we never
  silently substitute local storage.
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import date, datetime
from typing import Any

from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import Business, Buyer, Invoice, MemoryEvent

log = logging.getLogger("paywise.memory")

PROVENANCE_LABELS = {
    "verified": "VERIFIED PAYMENT EVENT",
    "user_reported": "USER-REPORTED EVENT",
    "simulated": "SIMULATED DEMO EVENT (synthetic)",
    "ai_prediction": "AI PREDICTION (unverified)",
}


class MemoryUnavailable(RuntimeError):
    pass


def _to_dict(obj: Any) -> Any:
    if obj is None:
        return None
    if hasattr(obj, "to_dict"):
        return obj.to_dict()
    if hasattr(obj, "model_dump"):
        return obj.model_dump()
    return obj


class HindsightMemory:
    def __init__(self):
        self.settings = get_settings()
        self._banks_ready: set[str] = set()
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ plumbing
    def _client(self):
        if not self.settings.hindsight_configured:
            raise MemoryUnavailable("Hindsight is not configured (set HINDSIGHT_BASE_URL and HINDSIGHT_API_KEY).")
        from hindsight_client import Hindsight
        # The sync client binds an aiohttp session to the calling thread's event loop, so we create a
        # short-lived client per operation (FastAPI runs sync endpoints in a thread pool).
        return Hindsight(base_url=self.settings.hindsight_base_url,
                         api_key=self.settings.hindsight_api_key or None,
                         timeout=self.settings.hindsight_timeout_seconds, max_attempts=2)

    def bank_id(self, business: Business) -> str:
        return f"{self.settings.hindsight_bank_prefix}-{business.slug}"

    def status(self) -> dict:
        s = self.settings
        info = {"configured": s.hindsight_configured, "base_url": s.hindsight_base_url or None,
                "reachable": False, "version": None, "error": None}
        if not s.hindsight_configured:
            info["error"] = "HINDSIGHT_BASE_URL is not set"
            return info
        client = None
        try:
            client = self._client()
            v = client.get_version()
            info["reachable"] = True
            info["version"] = _to_dict(v)
        except Exception as exc:  # noqa: BLE001
            info["error"] = f"{type(exc).__name__}: {exc}"[:400]
        finally:
            if client:
                client.close()
        return info

    def ensure_bank(self, business: Business) -> str:
        bank = self.bank_id(business)
        if bank in self._banks_ready:
            return bank
        with self._lock:
            if bank in self._banks_ready:
                return bank
            client = self._client()
            try:
                client.create_bank(
                    bank_id=bank,
                    name=f"PayWise – {business.name}",
                    mission=(f"You are the receivables-collection memory of {business.name}, an Indian SME. "
                             "Track each buyer's payment behaviour, reminder responses, negotiated extensions, "
                             "installment plans, disputes, preferred channels and actual payment outcomes. "
                             "Always distinguish verified payments, user-reported events, simulated demo events "
                             "and unverified AI predictions."),
                )
            except Exception as exc:  # noqa: BLE001 - bank may already exist; any real outage surfaces on next call
                log.info("create_bank(%s) returned %s – continuing", bank, exc)
            finally:
                client.close()
            self._banks_ready.add(bank)
        return bank

    def _audit(self, db: Session, business: Business, op: str, bank: str, text: str, *, buyer: Buyer | None,
               invoice: Invoice | None, tags: list[str], status: str, started: float, event_type: str | None = None,
               provenance: str | None = None, error: str | None = None, result: dict | None = None) -> MemoryEvent:
        ev = MemoryEvent(business_id=business.id, buyer_id=buyer.id if buyer else None,
                         invoice_id=invoice.id if invoice else None, operation=op, bank_id=bank,
                         event_type=event_type, provenance=provenance, query_or_content=text, tags=tags,
                         status=status, error=error, result=result or {},
                         latency_ms=int((time.perf_counter() - started) * 1000))
        db.add(ev)
        db.flush()
        return ev

    @staticmethod
    def buyer_tag(buyer: Buyer) -> str:
        return f"buyer:{buyer.id}"

    # ------------------------------------------------------------------ RETAIN
    def retain(self, db: Session, business: Business, *, content: str, event_type: str, provenance: str,
               buyer: Buyer, invoice: Invoice | None = None, occurred_at: date | datetime | None = None,
               extra_metadata: dict[str, str] | None = None, document_id: str | None = None) -> MemoryEvent:
        if provenance not in PROVENANCE_LABELS:
            raise ValueError(f"Unknown provenance {provenance}")
        started = time.perf_counter()
        bank = self.bank_id(business)
        tags = [self.buyer_tag(buyer), f"event:{event_type}", f"provenance:{provenance}"]
        if invoice:
            tags.append(f"invoice:{invoice.invoice_number}")
        label = PROVENANCE_LABELS[provenance]
        text = f"[{label}] Buyer: {buyer.name}. {content}"
        meta = {"business_id": str(business.id), "buyer_id": str(buyer.id), "buyer_name": buyer.name,
                "event_type": event_type, "provenance": provenance}
        if invoice:
            meta["invoice_number"] = invoice.invoice_number
        meta.update({k: str(v) for k, v in (extra_metadata or {}).items()})
        ts = occurred_at
        if isinstance(ts, date) and not isinstance(ts, datetime):
            ts = datetime(ts.year, ts.month, ts.day, 10, 0, 0)
        client = None
        try:
            self.ensure_bank(business)
            client = self._client()
            resp = client.retain(bank_id=bank, content=text, timestamp=ts, context=f"paywise:{event_type}",
                                 metadata=meta, tags=tags, document_id=document_id,
                                 entities=[{"text": buyer.name, "type": "organization"}])
            return self._audit(db, business, "retain", bank, text, buyer=buyer, invoice=invoice, tags=tags,
                               status="success", started=started, event_type=event_type, provenance=provenance,
                               result={"response": _to_dict(resp)})
        except MemoryUnavailable as exc:
            self._audit(db, business, "retain", bank, text, buyer=buyer, invoice=invoice, tags=tags, status="failed",
                        started=started, event_type=event_type, provenance=provenance, error=str(exc))
            raise
        except Exception as exc:  # noqa: BLE001
            log.exception("Hindsight retain failed")
            self._audit(db, business, "retain", bank, text, buyer=buyer, invoice=invoice, tags=tags, status="failed",
                        started=started, event_type=event_type, provenance=provenance, error=str(exc)[:1000])
            raise MemoryUnavailable(f"Hindsight retain failed: {exc}") from exc
        finally:
            if client:
                client.close()

    def retain_batch(self, business: Business, items: list[dict]) -> dict:
        """Bulk retain used by the seed script. Each item: content, timestamp, tags, metadata, context."""
        bank = self.ensure_bank(business)
        client = self._client()
        try:
            return _to_dict(client.retain_batch(bank_id=bank, items=items))
        finally:
            client.close()

    # ------------------------------------------------------------------ RECALL
    def recall(self, db: Session, business: Business, *, buyer: Buyer, query: str, invoice: Invoice | None = None,
               max_tokens: int = 2048) -> dict:
        started = time.perf_counter()
        bank = self.bank_id(business)
        tags = [self.buyer_tag(buyer)]
        client = None
        try:
            self.ensure_bank(business)
            client = self._client()
            resp = client.recall(bank_id=bank, query=query, tags=tags, tags_match="any_strict",
                                 budget=self.settings.hindsight_recall_budget, max_tokens=max_tokens,
                                 types=["world", "experience", "observation"])
            memories = []
            for r in resp.results or []:
                memories.append({
                    "id": r.id, "text": r.text, "type": r.type, "occurred_start": r.occurred_start,
                    "mentioned_at": r.mentioned_at, "tags": r.tags or [], "metadata": r.metadata or {},
                    "document_id": r.document_id, "scores": _to_dict(r.scores),
                    "provenance": (r.metadata or {}).get("provenance") or next(
                        (t.split(":", 1)[1] for t in (r.tags or []) if t.startswith("provenance:")), None),
                })
            ev = self._audit(db, business, "recall", bank, query, buyer=buyer, invoice=invoice, tags=tags,
                             status="success", started=started, result={"count": len(memories), "memories": memories})
            return {"memories": memories, "event_id": ev.id, "bank_id": bank, "query": query, "tags": tags,
                    "latency_ms": ev.latency_ms}
        except MemoryUnavailable as exc:
            self._audit(db, business, "recall", bank, query, buyer=buyer, invoice=invoice, tags=tags,
                        status="failed", started=started, error=str(exc))
            raise
        except Exception as exc:  # noqa: BLE001
            log.exception("Hindsight recall failed")
            self._audit(db, business, "recall", bank, query, buyer=buyer, invoice=invoice, tags=tags,
                        status="failed", started=started, error=str(exc)[:1000])
            raise MemoryUnavailable(f"Hindsight recall failed: {exc}") from exc
        finally:
            if client:
                client.close()

    # ------------------------------------------------------------------ REFLECT
    def reflect(self, db: Session, business: Business, *, buyer: Buyer, query: str,
                invoice: Invoice | None = None) -> dict:
        started = time.perf_counter()
        bank = self.bank_id(business)
        tags = [self.buyer_tag(buyer)]
        client = None
        try:
            self.ensure_bank(business)
            client = self._client()
            resp = client.reflect(bank_id=bank, query=query, tags=tags, tags_match="any_strict",
                                  budget=self.settings.hindsight_reflect_budget, include_facts=True,
                                  context=f"PayWise receivables assistant analysing buyer {buyer.name}")
            based_on = []
            if resp.based_on and resp.based_on.memories:
                based_on = [{"id": m.id, "text": m.text, "type": m.type} for m in resp.based_on.memories]
            ev = self._audit(db, business, "reflect", bank, query, buyer=buyer, invoice=invoice, tags=tags,
                             status="success", started=started,
                             result={"text": resp.text, "based_on": based_on})
            return {"text": resp.text, "based_on": based_on, "event_id": ev.id, "latency_ms": ev.latency_ms}
        except MemoryUnavailable as exc:
            self._audit(db, business, "reflect", bank, query, buyer=buyer, invoice=invoice, tags=tags,
                        status="failed", started=started, error=str(exc))
            raise
        except Exception as exc:  # noqa: BLE001
            log.exception("Hindsight reflect failed")
            self._audit(db, business, "reflect", bank, query, buyer=buyer, invoice=invoice, tags=tags,
                        status="failed", started=started, error=str(exc)[:1000])
            raise MemoryUnavailable(f"Hindsight reflect failed: {exc}") from exc
        finally:
            if client:
                client.close()


_memory: HindsightMemory | None = None


def get_memory() -> HindsightMemory:
    global _memory
    if _memory is None:
        _memory = HindsightMemory()
    return _memory


def set_memory(mem: HindsightMemory) -> None:
    """Test hook: inject a fake/broken memory backend."""
    global _memory
    _memory = mem
