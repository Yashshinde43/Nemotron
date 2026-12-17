"""End-to-end backend & agent tests for PayWise."""
from __future__ import annotations

from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base, get_db
from app.main import app
from app.models import Business, Buyer, Invoice
from app.services.finance import build_schedule, to_cents, validate_schedule
from app.services.llm import LLMClient, LLMError, set_llm
from app.services.memory import HindsightMemory, MemoryUnavailable, set_memory


class InMemoryHindsight(HindsightMemory):
    """Test double that exercises PayWise's exact retain/recall/reflect + audit contract."""

    def __init__(self, fail_recall: bool = False, fail_retain: bool = False):
        super().__init__()
        self.fail_recall = fail_recall
        self.fail_retain = fail_retain
        self.store: dict[str, list[dict]] = {}

    def status(self) -> dict:
        return {"configured": True, "base_url": "http://test-hindsight", "reachable": not self.fail_recall,
                "version": {"api": "test"}, "error": "down" if self.fail_recall else None}

    def retain(self, db, business, *, content, event_type, provenance, buyer, invoice=None, occurred_at=None,
               extra_metadata=None, document_id=None):
        bank = self.bank_id(business)
        tags = [self.buyer_tag(buyer), f"event:{event_type}", f"provenance:{provenance}"]
        if invoice:
            tags.append(f"invoice:{invoice.invoice_number}")
        if self.fail_retain:
            self._audit(db, business, "retain", bank, content, buyer=buyer, invoice=invoice, tags=tags,
                        status="failed", started=0.0, error="Hindsight down")
            raise MemoryUnavailable("Hindsight retain failed: simulated outage")
        item = {"id": f"mem-{len(self.store.get(bank, [])) + 1}", "text": f"[{provenance}] {content}",
                "type": "experience", "tags": tags, "metadata": {"provenance": provenance, **(extra_metadata or {})},
                "provenance": provenance, "occurred_start": str(occurred_at or date.today())}
        self.store.setdefault(bank, []).append(item)
        return self._audit(db, business, "retain", bank, content, buyer=buyer, invoice=invoice, tags=tags,
                           status="success", started=0.0, event_type=event_type, provenance=provenance,
                           result={"response": {"success": True}})

    def recall(self, db, business, *, buyer, query, invoice=None, max_tokens=2048):
        bank = self.bank_id(business)
        tag = self.buyer_tag(buyer)
        if self.fail_recall:
            self._audit(db, business, "recall", bank, query, buyer=buyer, invoice=invoice, tags=[tag],
                        status="failed", started=0.0, error="Hindsight down")
            raise MemoryUnavailable("Hindsight recall failed: simulated outage")
        hits = [m for m in self.store.get(bank, []) if tag in m["tags"]]
        ev = self._audit(db, business, "recall", bank, query, buyer=buyer, invoice=invoice, tags=[tag],
                         status="success", started=0.0, result={"count": len(hits), "memories": hits})
        return {"memories": hits, "event_id": ev.id, "bank_id": bank, "query": query, "tags": [tag], "latency_ms": 1}

    def reflect(self, db, business, *, buyer, query, invoice=None):
        bank = self.bank_id(business)
        tag = self.buyer_tag(buyer)
        hits = [m for m in self.store.get(bank, []) if tag in m["tags"]]
        text = f"Synthesised {len(hits)} memories for {buyer.name}."
        ev = self._audit(db, business, "reflect", bank, query, buyer=buyer, invoice=invoice, tags=[tag],
                         status="success", started=0.0, result={"text": text, "based_on": hits[:3]})
        return {"text": text, "based_on": hits[:3], "event_id": ev.id, "latency_ms": 1}


class BrokenLLM(LLMClient):
    @property
    def configured(self) -> bool:
        return True

    def chat_json(self, system, user, schema, temperature=0.3):
        raise LLMError("Simulated 503 from Groq")


class RulesOnlyLLM(LLMClient):
    @property
    def configured(self) -> bool:
        return False


@pytest.fixture()
def ctx():
    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, expire_on_commit=False)

    def _override():
        with Session() as s:
            yield s

    app.dependency_overrides[get_db] = _override
    mem = InMemoryHindsight()
    set_memory(mem)
    set_llm(RulesOnlyLLM())  # deterministic rules engine in unit tests regardless of .env

    with Session() as s:
        b1 = Business(name="Biz One", slug="biz-one", api_key="key-1", monthly_cash_requirement_cents=to_cents(500_000))
        b2 = Business(name="Biz Two", slug="biz-two", api_key="key-2", monthly_cash_requirement_cents=to_cents(100_000))
        s.add_all([b1, b2])
        s.flush()
        buyer = Buyer(business_id=b1.id, name="ABC Manufacturing", contact_name="Rajesh", preferred_channel="whatsapp")
        s.add(buyer)
        s.flush()
        inv1 = Invoice(business_id=b1.id, buyer_id=buyer.id, invoice_number="INV-1",
                       issue_date=date.today() - timedelta(days=60), due_date=date.today() - timedelta(days=30),
                       amount_cents=to_cents(200_000))
        inv2 = Invoice(business_id=b1.id, buyer_id=buyer.id, invoice_number="INV-2",
                       issue_date=date.today() - timedelta(days=50), due_date=date.today() - timedelta(days=20),
                       amount_cents=to_cents(150_000))
        s.add_all([inv1, inv2])
        s.commit()
        ids = {"b1": b1.id, "b2": b2.id, "buyer": buyer.id, "inv1": inv1.id, "inv2": inv2.id}

    with TestClient(app) as client:
        yield client, mem, ids
    app.dependency_overrides.clear()


H1 = {"X-PayWise-Key": "key-1"}
H2 = {"X-PayWise-Key": "key-2"}


def test_auth_and_tenant_isolation(ctx):
    client, _mem, ids = ctx
    assert client.get("/api/invoices").status_code == 401
    assert client.get("/api/invoices", headers={"X-PayWise-Key": "wrong"}).status_code == 401
    # Business 2 cannot read Business 1's invoice or buyer
    assert client.get(f"/api/invoices/{ids['inv1']}", headers=H2).status_code == 404
    assert client.get(f"/api/buyers/{ids['buyer']}", headers=H2).status_code == 404


def test_invoice_creation_buyer_identification_and_validation(ctx):
    client, _mem, _ids = ctx
    # Bad amount (0 / negative / >2 decimals)
    r = client.post("/api/invoices", headers=H1, json={
        "invoice_number": "INV-BAD", "buyer_name": "ABC Manufacturing", "amount": -100,
        "issue_date": "2026-01-01", "due_date": "2026-01-10"})
    assert r.status_code == 422
    # Due before issue
    r = client.post("/api/invoices", headers=H1, json={
        "invoice_number": "INV-BAD2", "buyer_name": "ABC Manufacturing", "amount": 1000,
        "issue_date": "2026-01-15", "due_date": "2026-01-10"})
    assert r.status_code == 422
    # Missing buyer_id and buyer_name
    r = client.post("/api/invoices", headers=H1, json={
        "invoice_number": "INV-BAD3", "amount": 1000,
        "issue_date": "2026-01-01", "due_date": "2026-01-10"})
    assert r.status_code == 422
    # Buyer identification by partial name matches existing ABC Manufacturing
    r = client.post("/api/invoices", headers=H1, json={
        "invoice_number": "INV-NEW", "buyer_name": "ABC", "amount": 50000,
        "issue_date": str(date.today() - timedelta(days=10)), "due_date": str(date.today() + timedelta(days=20))})
    assert r.status_code == 201
    assert r.json()["buyer"] == "ABC Manufacturing"
    assert r.json()["buyer_created"] is False


def test_duplicate_payment_and_balance_guards(ctx):
    client, _mem, ids = ctx
    p = {"amount": 50000, "paid_on": str(date.today()), "reference": "UTR-DUP-1", "provenance": "verified"}
    assert client.post(f"/api/invoices/{ids['inv1']}/payments", headers=H1, json=p).status_code == 201
    # Duplicate UTR
    assert client.post(f"/api/invoices/{ids['inv1']}/payments", headers=H1, json=p).status_code == 409
    # Overpayment
    p2 = {"amount": 200000, "paid_on": str(date.today()), "reference": "UTR-OVER", "provenance": "verified"}
    assert client.post(f"/api/invoices/{ids['inv1']}/payments", headers=H1, json=p2).status_code == 400


def test_memory_retain_recall_and_adaptation_loop(ctx):
    client, _mem, ids = ctx
    # 1. Run negotiation on INV-1 with no memories yet -> generic friendly/professional email
    r1 = client.post("/api/negotiations/run", headers=H1, json={"invoice_id": ids["inv1"], "use_memory": True})
    assert r1.status_code == 200
    n1 = r1.json()
    assert n1["strategy"]["memory_influence"] == []

    # 2. Approve and record outcome: buyer ignored email, responded on WhatsApp & agreed to extension
    assert client.post(f"/api/negotiations/{n1['id']}/approve", headers=H1,
                       json={"final_message": n1["recommended_message"], "channel": "email"}).status_code == 200
    out = client.post(f"/api/negotiations/{n1['id']}/outcome", headers=H1, json={
        "outcome": "extension_agreed",
        "notes": "Ignored email reminder; replied on WhatsApp and agreed to 7-day extension.",
        "provenance": "simulated",
    })
    assert out.status_code == 200
    assert out.json()["memory"]["retained"] is True

    # 3. Process INV-2 for the same buyer -> Hindsight recalls the new experience and adapts!
    r2 = client.post("/api/negotiations/run", headers=H1, json={"invoice_id": ids["inv2"], "use_memory": True})
    assert r2.status_code == 200
    n2 = r2.json()
    assert n2["channel"] == "whatsapp"
    assert n2["strategy"]["offer"]["type"] == "extension"
    assert len(n2["strategy"]["memory_influence"]) >= 2

    # 4. Contrast with memory-disabled run on INV-2
    r_nomem = client.post("/api/negotiations/run", headers=H1, json={"invoice_id": ids["inv2"], "use_memory": False})
    assert r_nomem.status_code == 200
    assert r_nomem.json()["strategy"]["memory_influence"] == []
    assert r_nomem.json()["channel"] == "email"


def test_partial_payment_reconciliation_and_invalid_schedules(ctx):
    client, _mem, ids = ctx
    # Propose schedule and verify sum == outstanding exactly (even for awkward amounts)
    sched = build_schedule(to_cents(100_000.01), 3, date.today() + timedelta(days=1), 15, 33.33)
    assert sum(s["amount_cents"] for s in sched) == to_cents(100_000.01)

    with pytest.raises(Exception):
        validate_schedule([{"seq": 1, "due_date": date.today(), "amount_cents": 100}], 200, date.today())
    with pytest.raises(Exception):
        validate_schedule([{"seq": 1, "due_date": date.today() - timedelta(days=1), "amount_cents": 200}],
                          200, date.today())

    prop = client.post("/api/partial-payments/propose", headers=H1,
                       json={"invoice_id": ids["inv2"], "requested_installments": 3}).json()
    assert round(sum(i["amount"] for i in prop["schedule"]), 2) == 150_000.0

    # Approve and pay first installment
    app_r = client.post("/api/partial-payments/approve", headers=H1, json={
        "invoice_id": ids["inv2"], "schedule": [{"due_date": i["due_date"], "amount": i["amount"]} for i in prop["schedule"]],
        "agreement_draft": prop["agreement_draft"],
    })
    assert app_r.status_code == 201
    inst1_id = app_r.json()["plan"]["installments"][0]["id"]
    upd = client.post(f"/api/installments/{inst1_id}/status", headers=H1,
                      json={"status": "paid", "provenance": "verified"})
    assert upd.status_code == 200
    assert upd.json()["payment_id"] is not None


def test_dispute_classification_and_resolution(ctx):
    client, _mem, ids = ctx
    d = client.post("/api/disputes", headers=H1, json={
        "invoice_id": ids["inv1"],
        "description": "Buyer says 5 units were damaged and defective on arrival.",
        "available_evidence": ["purchase_order"],
    }).json()
    ana = client.post(f"/api/disputes/{d['id']}/analyze", headers=H1, json={"use_memory": True}).json()
    assert ana["category"] == "quality_defect"
    assert "quality_inspection_report" in ana["analysis"]["missing_evidence"]
    res = client.post(f"/api/disputes/{d['id']}/resolve", headers=H1, json={
        "resolution": "Issued credit note for 5 units; buyer released balance.",
        "outcome_status": "resolved",
        "provenance": "user_reported",
    })
    assert res.status_code == 200
    assert res.json()["memory"]["retained"] is True


def test_cashflow_projection_deterministic(ctx):
    client, _mem, _ids = ctx
    cf = client.post("/api/cashflow/project", headers=H1, json={"cash_requirement": 500_000, "horizon_days": 30}).json()
    assert cf["total_outstanding"] == 350_000.0
    assert cf["shortfall"] == round(max(500_000.0 - cf["expected_collections"], 0), 2)
    assert len(cf["recommended_actions"]) == 2


def test_hindsight_and_llm_failure_handling(ctx):
    client, mem, ids = ctx
    mem.fail_recall = True
    set_llm(BrokenLLM())
    # Hindsight recall endpoint must return 503 honestly (never silent local fallback)
    assert client.post("/api/memory/recall", headers=H1, json={"buyer_id": ids["buyer"], "query": "history"}).status_code == 503
    # Negotiation still degrades gracefully, explicitly flagging both Hindsight & LLM failures
    r = client.post("/api/negotiations/run", headers=H1, json={"invoice_id": ids["inv1"], "use_memory": True})
    assert r.status_code == 200
    body = r.json()
    assert body["generator"] == "rules"
    assert body["memory_context"]["status"] == "failed"
    assert any("LLM unavailable" in c for c in body["strategy"]["caveats"])


def test_realtime_negotiation_coach(ctx):
    client, _mem, ids = ctx
    # First retain a memory about ABC Manufacturing
    client.post("/api/memory/retain", headers=H1, json={
        "buyer_id": ids["buyer"],
        "content": "Buyer prefers WhatsApp and pays during month-end runs after a 7-day extension.",
        "event_type": "communication_preference",
        "provenance": "simulated",
    })
    r = client.post("/api/negotiations/coach", headers=H1, json={
        "message": "I am calling ABC Manufacturing now, he says cash is tight until month-end.",
    })
    assert r.status_code == 200
    data = r.json()
    assert data["buyer"]["name"] == "ABC Manufacturing"
    assert len(data["evidence"]) >= 2
    assert data["suggested_response"]
    assert data["reasoning"]
