"""Reproducible synthetic demonstration data for PayWise.

Every record created here is marked ``is_synthetic = True`` and every Hindsight memory is tagged
``provenance:simulated`` so it is never confused with verified production payments.

Can be run standalone:
    python -m app.seed           # seeds DB + retains Hindsight memories if configured
    python -m app.seed --reset   # wipes & recreates the demo business
"""
from __future__ import annotations

import argparse
import logging
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import SessionLocal, init_db
from .models import (AgentActivity, Business, Buyer, CommunicationLog, Dispute, Installment, InstallmentPlan,
                     Invoice, MemoryEvent, Negotiation, Payment)
from .services.finance import fmt_inr, refresh_invoice_status, to_cents
from .services.memory import MemoryUnavailable, get_memory

log = logging.getLogger("paywise.seed")

DEMO_BUSINESS_SLUG = "kaveri-precision"
DEMO_API_KEY = "demo-kaveri-key"


def _d(days_offset: int) -> date:
    return date.today() + timedelta(days=days_offset)


def seed_demo(db: Session, reset: bool = False, retain_hindsight: bool = True) -> dict:
    existing = db.scalar(select(Business).where(Business.slug == DEMO_BUSINESS_SLUG))
    if existing and not reset:
        return {"seeded": False, "reason": "already_exists", "business_id": existing.id}
    if existing and reset:
        db.delete(existing)
        db.flush()

    biz = Business(name="Kaveri Precision Components Pvt Ltd", slug=DEMO_BUSINESS_SLUG, api_key=DEMO_API_KEY,
                   currency="INR", monthly_cash_requirement_cents=to_cents(1_500_000))
    db.add(biz)
    db.flush()

    # 5 realistic Indian SME buyers with distinct behavioural profiles
    buyers_spec = [
        {"key": "abc", "name": "ABC Manufacturing Pvt Ltd", "contact_name": "Rajesh Kulkarni",
         "email": "accounts@abcmfg.example", "phone": "+91 98200 11223", "industry": "Industrial Equipment",
         "preferred_channel": "whatsapp", "payment_terms_days": 30},
        {"key": "zenith", "name": "Zenith Retail Mart LLP", "contact_name": "Meera Nair",
         "email": "finance@zenithretail.example", "phone": "+91 98450 22334", "industry": "Retail Chain",
         "preferred_channel": "email", "payment_terms_days": 30},
        {"key": "delta", "name": "Delta Auto Ancillaries", "contact_name": "Vikram Deshmukh",
         "email": "ap@deltaauto.example", "phone": "+91 98111 33445", "industry": "Automotive",
         "preferred_channel": "phone", "payment_terms_days": 45},
        {"key": "horizon", "name": "Horizon Logistics Solutions", "contact_name": "Ananya Iyer",
         "email": "payments@horizonlog.example", "phone": "+91 98330 44556", "industry": "Logistics",
         "preferred_channel": "email", "payment_terms_days": 30},
        {"key": "sterling", "name": "Sterling Agro Foods", "contact_name": "Suresh Patel",
         "email": "accounts@sterlingagro.example", "phone": "+91 98250 55667", "industry": "Food Processing",
         "preferred_channel": "whatsapp", "payment_terms_days": 30},
    ]
    buyers: dict[str, Buyer] = {}
    for bs in buyers_spec:
        k = bs.pop("key")
        b = Buyer(business_id=biz.id, is_synthetic=True, **bs)
        db.add(b)
        db.flush()
        buyers[k] = b

    # 16 invoices across the 5 buyers (paid history + overdue + partial + disputed + upcoming)
    inv_specs = [
        # ABC Manufacturing (flagship demo buyer): 3 paid late, 1 open overdue (demo target #1), 1 newer overdue (demo target #2)
        ("INV-2026-081", "abc", 180_000, -140, -110, "CNC machined shafts – Batch 14", [(180_000, -68, "UTR-ABC-081")]),
        ("INV-2026-094", "abc", 240_000, -105, -75, "Precision gear housings – Lot 8", [(240_000, -35, "UTR-ABC-094")]),
        ("INV-2026-102", "abc", 195_000, -82, -52, "Hydraulic valve manifolds", [(100_000, -32, "UTR-ABC-102A"), (95_000, -17, "UTR-ABC-102B")]),
        ("INV-2026-118", "abc", 320_000, -65, -35, "Custom alloy flanges & fasteners (PO-4412)", []),
        ("INV-2026-131", "abc", 210_000, -40, -10, "Spindle assembly spares (PO-4489)", []),

        # Zenith Retail: reliable on-time payer
        ("INV-2026-088", "zenith", 145_000, -90, -60, "Display rack brackets", [(145_000, -62, "UTR-ZEN-088")]),
        ("INV-2026-109", "zenith", 160_000, -55, -25, "Modular shelving fixtures", [(160_000, -24, "UTR-ZEN-109")]),
        ("INV-2026-134", "zenith", 175_000, -20, 10, "Warehouse racking kit Q4", []),

        # Delta Auto: chronic disputes & one broken commitment
        ("INV-2026-079", "delta", 290_000, -135, -90, "Brake caliper mounts", [(290_000, -48, "UTR-DEL-079")]),
        ("INV-2026-112", "delta", 410_000, -95, -50, "Transmission housing castings", [(120_000, -25, "UTR-DEL-112A")]),
        ("INV-2026-125", "delta", 265_000, -70, -25, "Steering knuckle forgings (PO-8821)", []),

        # Horizon Logistics: partial payment / installment scenario
        ("INV-2026-099", "horizon", 220_000, -98, -68, "Fleet conveyor rollers", [(220_000, -58, "UTR-HOR-099")]),
        ("INV-2026-116", "horizon", 360_000, -62, -32, "Automated sorter spare parts", [(90_000, -15, "UTR-HOR-116A")]),
        ("INV-2026-136", "horizon", 150_000, -15, 15, "Dock leveller cylinders", []),

        # Sterling Agro: newly overdue + disputed quantity
        ("INV-2026-105", "sterling", 125_000, -80, -50, "SS304 food-grade valves", [(125_000, -44, "UTR-STE-105")]),
        ("INV-2026-128", "sterling", 285_000, -52, -22, "Boiler feed pump assemblies", []),
    ]

    invs: dict[str, Invoice] = {}
    for num, bkey, amt, iss_off, due_off, desc, pays in inv_specs:
        inv = Invoice(business_id=biz.id, buyer_id=buyers[bkey].id, invoice_number=num, description=desc,
                      issue_date=_d(iss_off), due_date=_d(due_off), amount_cents=to_cents(amt), is_synthetic=True)
        db.add(inv)
        db.flush()
        for p_amt, p_off, ref in pays:
            db.add(Payment(business_id=biz.id, invoice_id=inv.id, amount_cents=to_cents(p_amt), paid_on=_d(p_off),
                           reference=ref, method="bank_transfer", provenance="simulated",
                           notes="Synthetic demonstration payment"))
        db.flush()
        refresh_invoice_status(db, inv)
        invs[num] = inv

    # Active dispute on Delta Auto INV-2026-125 + Sterling Agro INV-2026-128
    d1 = Dispute(business_id=biz.id, invoice_id=invs["INV-2026-125"].id, buyer_id=buyers["delta"].id,
                 description="Buyer claims 12 units of steering knuckle forgings failed hardness inspection and is "
                             "withholding the entire ₹2,65,000 invoice.",
                 available_evidence=["purchase_order", "proof_of_delivery"], is_synthetic=True)
    d2 = Dispute(business_id=biz.id, invoice_id=invs["INV-2026-128"].id, buyer_id=buyers["sterling"].id,
                 description="Buyer says only 8 of 10 boiler feed pump assemblies arrived at the Surat plant "
                             "(quantity shortfall).",
                 available_evidence=["purchase_order", "delivery_challan"], is_synthetic=True)
    db.add_all([d1, d2])
    db.flush()
    refresh_invoice_status(db, invs["INV-2026-125"])
    refresh_invoice_status(db, invs["INV-2026-128"])

    # Active installment plan on Horizon Logistics INV-2026-116 (1st paid, 2 pending)
    plan = InstallmentPlan(business_id=biz.id, invoice_id=invs["INV-2026-116"].id, total_cents=to_cents(270_000),
                           status="approved", rationale="Synthetic demo plan after ₹90,000 upfront.",
                           agreement_draft="Approved 3-part schedule (synthetic demo).")
    plan.installments = [
        Installment(seq=1, due_date=_d(5), amount_cents=to_cents(90_000), status="pending"),
        Installment(seq=2, due_date=_d(20), amount_cents=to_cents(90_000), status="pending"),
        Installment(seq=3, due_date=_d(35), amount_cents=to_cents(90_000), status="pending"),
    ]
    db.add(plan)

    # One past negotiation record for ABC Manufacturing so Buyer Intelligence shows structured history too
    db.add(Negotiation(
        business_id=biz.id, invoice_id=invs["INV-2026-102"].id, buyer_id=buyers["abc"].id,
        memory_enabled=True, generator="rules",
        risk={"level": "medium", "score": 48, "days_overdue": 20},
        strategy={"strategy_name": "WhatsApp + 50% partial split", "tone": "firm", "channel": "whatsapp"},
        channel="whatsapp", recommended_message="[Synthetic past reminder]",
        final_message="[Synthetic past reminder]", status="outcome_recorded",
        outcome="paid_in_full", outcome_notes="Cleared in two tranches after WhatsApp follow-up.",
        outcome_provenance="simulated", is_synthetic=True,
    ))
    db.add(CommunicationLog(business_id=biz.id, buyer_id=buyers["abc"].id, invoice_id=invs["INV-2026-102"].id,
                            channel="whatsapp", direction="inbound", status="buyer_response",
                            content="Rajesh (ABC): Processing ₹1L today, balance in 15 days after month-end run."))
    db.add(AgentActivity(business_id=biz.id, agent="Orchestrator", action="seed_initialized",
                         summary="Synthetic hackathon dataset loaded (5 buyers, 16 invoices, 2 disputes)",
                         details={"is_synthetic": True}))

    # Historical experiences to retain into Hindsight
    memories = [
        ("abc", "INV-2026-081", -95, "negotiation_outcome",
         "Buyer ignored the first polite email reminder on invoice INV-2026-081 (₹1,80,000). After a firm WhatsApp "
         "follow-up 10 days later, Rajesh Kulkarni asked for a 7-day extension to align with their month-end payment "
         "run, and honoured the commitment in full 42 days past due."),
        ("abc", "INV-2026-094", -55, "negotiation_outcome",
         "On INV-2026-094 (₹2,40,000), ABC Manufacturing again ignored the initial email reminder. When contacted on "
         "WhatsApp with a firm deadline and a 7-day extension option, Rajesh responded the same afternoon and paid in "
         "full 40 days after due date."),
        ("abc", "INV-2026-102", -34, "installment_outcome",
         "On INV-2026-102 (₹1,95,000), ABC Manufacturing requested a 2-part partial payment plan (₹1,00,000 upfront + "
         "₹95,000 after 15 days) via WhatsApp. They honoured both installments on the promised dates."),
        ("abc", None, -20, "communication_preference",
         "Rajesh Kulkarni at ABC Manufacturing rarely replies to email reminders, responds quickly on WhatsApp, and "
         "releases payments in the last week of the month (month-end payment run)."),

        ("zenith", "INV-2026-088", -62, "payment",
         "Zenith Retail Mart paid INV-2026-088 (₹1,45,000) 2 days before the due date via NEFT. Meera Nair prefers "
         "concise email reminders 3 days before due date with PDF invoice attached."),
        ("zenith", "INV-2026-109", -24, "payment",
         "Zenith Retail Mart paid INV-2026-109 (₹1,60,000) just 1 day after due date. Consistently reliable payer."),

        ("delta", "INV-2026-079", -60, "dispute_outcome",
         "Delta Auto Ancillaries raised a late quality dispute on INV-2026-079 after ignoring 2 reminders. Once we "
         "attached the PO, signed POD and inspection certificate, a phone call to Vikram Deshmukh resolved it and "
         "full payment followed 42 days past due."),
        ("delta", "INV-2026-112", -30, "negotiation_outcome",
         "On INV-2026-112 (₹4,10,000), Delta Auto promised ₹2,00,000 upfront and balance in 15 days, but broke the "
         "commitment and paid only ₹1,20,000 after a phone escalation. Requires strict upfront terms."),

        ("horizon", "INV-2026-099", -58, "payment",
         "Horizon Logistics paid INV-2026-099 (₹2,20,000) 10 days past due after a polite email reminder."),
        ("horizon", "INV-2026-116", -15, "installment_plan",
         "Horizon Logistics requested a structured installment plan for INV-2026-116 due to seasonal working-capital "
         "tightness and paid the ₹90,000 upfront tranche on the agreed day."),

        ("sterling", "INV-2026-105", -44, "payment",
         "Sterling Agro Foods paid INV-2026-105 (₹1,25,000) 6 days late after a WhatsApp reminder with delivery challan."),
    ]

    db.commit()

    hindsight_result = {"retained": 0, "status": "skipped"}
    if retain_hindsight:
        mem = get_memory()
        if mem.settings.hindsight_configured:
            items = []
            for bkey, inv_num, day_off, ev_type, text in memories:
                buyer = buyers[bkey]
                tags = [mem.buyer_tag(buyer), f"event:{ev_type}", "provenance:simulated"]
                if inv_num:
                    tags.append(f"invoice:{inv_num}")
                dt = _d(day_off)
                items.append({
                    "content": f"[SIMULATED DEMO EVENT (synthetic)] Buyer: {buyer.name}. {text}",
                    "timestamp": datetime(dt.year, dt.month, dt.day, 10, 0, 0).isoformat(),
                    "context": f"paywise:{ev_type}",
                    "tags": tags,
                    "metadata": {"business_id": str(biz.id), "buyer_id": str(buyer.id), "buyer_name": buyer.name,
                                 "event_type": ev_type, "provenance": "simulated", "is_synthetic": "true"},
                })
            try:
                mem.retain_batch(biz, items)
                for bkey, inv_num, _d_off, ev_type, text in memories:
                    db.add(MemoryEvent(
                        business_id=biz.id, buyer_id=buyers[bkey].id,
                        invoice_id=invs[inv_num].id if inv_num else None,
                        operation="retain", bank_id=mem.bank_id(biz), event_type=ev_type, provenance="simulated",
                        query_or_content=text, tags=[mem.buyer_tag(buyers[bkey]), "provenance:simulated"],
                        status="success", result={"seeded": True}))
                db.commit()
                hindsight_result = {"retained": len(items), "status": "ok", "bank_id": mem.bank_id(biz)}
            except Exception as exc:  # noqa: BLE001
                log.warning("Hindsight seed retain failed: %s", exc)
                hindsight_result = {"retained": 0, "status": "failed", "error": str(exc)}
        else:
            hindsight_result = {"retained": 0, "status": "not_configured"}

    return {"seeded": True, "business_id": biz.id, "buyers": len(buyers), "invoices": len(invs),
            "hindsight": hindsight_result}


def seed_if_empty(db: Session) -> None:
    if db.scalar(select(Business.id).limit(1)) is None:
        seed_demo(db, reset=False, retain_hindsight=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--reset", action="store_true", help="Drop and recreate the demo business")
    parser.add_argument("--no-hindsight", action="store_true", help="Seed SQLite only")
    args = parser.parse_args()
    init_db()
    with SessionLocal() as session:
        res = seed_demo(session, reset=args.reset, retain_hindsight=not args.no_hindsight)
        print(res)
