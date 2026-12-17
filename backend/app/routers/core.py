"""Dashboard, buyers, invoices and payments."""
from __future__ import annotations

from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..agents.buyer_intel import find_buyer, gather_buyer_context
from ..agents.cashflow import project
from ..agents.common import AgentTrace, log_activity
from ..agents.orchestrator import serialize_dispute, serialize_negotiation, serialize_plan
from ..db import get_db
from ..deps import get_business, get_owned
from ..models import (AgentActivity, Business, Buyer, CommunicationLog, Dispute, InstallmentPlan, Invoice, MemoryEvent,
                      Negotiation, Payment)
from ..schemas import BuyerCreate, InvoiceCreate, PaymentCreate
from ..services.finance import (FinanceError, ageing_bucket, assess_risk, buyer_stats, days_overdue, from_cents,
                                outstanding_cents, paid_cents, record_payment, to_cents)

router = APIRouter(prefix="/api")


def serialize_invoice(db: Session, inv: Invoice, risk: dict | None = None) -> dict:
    out = outstanding_cents(db, inv)
    dpd = days_overdue(inv)
    return {"id": inv.id, "invoice_number": inv.invoice_number, "buyer_id": inv.buyer_id, "buyer": inv.buyer.name,
            "description": inv.description, "issue_date": inv.issue_date.isoformat(),
            "due_date": inv.due_date.isoformat(), "amount": from_cents(inv.amount_cents),
            "paid": from_cents(inv.amount_cents - out), "outstanding": from_cents(out), "status": inv.status,
            "days_overdue": dpd if out > 0 else 0,
            "ageing_bucket": ageing_bucket(dpd, inv.due_date < date.today()) if out > 0 else "settled",
            "is_synthetic": inv.is_synthetic,
            "risk_level": risk["level"] if risk else None, "risk_score": risk["score"] if risk else None}


def serialize_buyer(b: Buyer) -> dict:
    return {"id": b.id, "name": b.name, "contact_name": b.contact_name, "email": b.email, "phone": b.phone,
            "industry": b.industry, "preferred_channel": b.preferred_channel,
            "payment_terms_days": b.payment_terms_days, "is_synthetic": b.is_synthetic}


def _risk_map(db: Session, invoices: list[Invoice]) -> dict[int, dict]:
    cache, res = {}, {}
    for inv in invoices:
        if inv.status in ("paid", "written_off"):
            continue
        if inv.buyer_id not in cache:
            cache[inv.buyer_id] = buyer_stats(db, inv.buyer)
        res[inv.id] = assess_risk(db, inv, cache[inv.buyer_id], None)
    return res


# ------------------------------------------------------------------ dashboard
@router.get("/dashboard")
def dashboard(business: Business = Depends(get_business), db: Session = Depends(get_db)):
    invoices = db.scalars(select(Invoice).where(Invoice.business_id == business.id)).all()
    risks = _risk_map(db, invoices)
    billed = sum(i.amount_cents for i in invoices)
    outstanding = overdue = 0
    ageing = {"current": 0, "1-30": 0, "31-60": 0, "61-90": 0, "90+": 0}
    dist = {"low": 0, "medium": 0, "high": 0}
    dist_amt = {"low": 0, "medium": 0, "high": 0}
    upcoming = []
    today = date.today()
    for inv in invoices:
        out = outstanding_cents(db, inv)
        if out == 0:
            continue
        outstanding += out
        dpd = days_overdue(inv)
        is_over = inv.due_date < today
        if is_over:
            overdue += out
        ageing[ageing_bucket(dpd, is_over)] += out
        r = risks.get(inv.id)
        if r:
            dist[r["level"]] += 1
            dist_amt[r["level"]] += out
        if not is_over and inv.due_date <= today + timedelta(days=21):
            upcoming.append(serialize_invoice(db, inv, r))
    cf = project(db, business, business.monthly_cash_requirement_cents)
    activities = db.scalars(select(AgentActivity).where(AgentActivity.business_id == business.id)
                            .order_by(AgentActivity.created_at.desc()).limit(12)).all()
    mem_counts = dict(db.execute(select(MemoryEvent.operation, func.count()).where(
        MemoryEvent.business_id == business.id, MemoryEvent.status == "success").group_by(MemoryEvent.operation)).all())
    return {
        "business": {"name": business.name, "currency": business.currency},
        "total_outstanding": from_cents(outstanding), "overdue": from_cents(overdue),
        "total_invoices": len(invoices),
        "open_invoices": sum(1 for i in invoices if i.status not in ("paid", "written_off")),
        "collection_rate": round((billed - outstanding) / billed, 3) if billed else None,
        "risk_distribution": [{"level": k, "count": dist[k], "amount": from_cents(dist_amt[k])} for k in dist],
        "ageing": [{"bucket": k, "amount": from_cents(v)} for k, v in ageing.items()],
        "upcoming_collections": sorted(upcoming, key=lambda x: x["due_date"]),
        "cashflow": {k: cf[k] for k in ("expected_collections", "cash_requirement", "shortfall", "coverage_ratio",
                                        "horizon_end", "weekly_expected")},
        "recommended_actions": cf["recommended_actions"],
        "recent_activities": [{"id": a.id, "agent": a.agent, "action": a.action, "summary": a.summary,
                               "created_at": a.created_at.isoformat(), "buyer_id": a.buyer_id,
                               "invoice_id": a.invoice_id} for a in activities],
        "memory_stats": {"retain": mem_counts.get("retain", 0), "recall": mem_counts.get("recall", 0),
                         "reflect": mem_counts.get("reflect", 0)},
    }


# ------------------------------------------------------------------ buyers
@router.get("/buyers")
def list_buyers(business: Business = Depends(get_business), db: Session = Depends(get_db)):
    out = []
    for b in db.scalars(select(Buyer).where(Buyer.business_id == business.id).order_by(Buyer.name)).all():
        st = buyer_stats(db, b)
        out.append(serialize_buyer(b) | {"stats": st.as_dict()})
    return out


@router.post("/buyers", status_code=201)
def create_buyer(body: BuyerCreate, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    if find_buyer(db, business, body.name) and find_buyer(db, business, body.name).name.lower() == body.name.lower():
        raise HTTPException(409, "Buyer already exists")
    b = Buyer(business_id=business.id, **body.model_dump())
    db.add(b)
    db.commit()
    return serialize_buyer(b)


@router.get("/buyers/{buyer_id}")
def buyer_detail(buyer_id: int, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    b = get_owned(db, Buyer, buyer_id, business, "Buyer")
    invoices = db.scalars(select(Invoice).where(Invoice.buyer_id == b.id).order_by(Invoice.issue_date.desc())).all()
    risks = _risk_map(db, invoices)
    negs = db.scalars(select(Negotiation).where(Negotiation.buyer_id == b.id)
                      .order_by(Negotiation.created_at.desc())).all()
    disputes = db.scalars(select(Dispute).where(Dispute.buyer_id == b.id).order_by(Dispute.created_at.desc())).all()
    comms = db.scalars(select(CommunicationLog).where(CommunicationLog.buyer_id == b.id)
                       .order_by(CommunicationLog.created_at.desc()).limit(30)).all()
    plans = db.scalars(select(InstallmentPlan).join(Invoice).where(Invoice.buyer_id == b.id)).all()
    payments = db.scalars(select(Payment).join(Invoice).where(Invoice.buyer_id == b.id)
                          .order_by(Payment.paid_on.desc())).all()
    timeline = []
    for inv in invoices:
        if inv.payments and outstanding_cents(db, inv) == 0:
            last = max(p.paid_on for p in inv.payments)
            timeline.append({"invoice_number": inv.invoice_number, "due_date": inv.due_date.isoformat(),
                             "paid_on": last.isoformat(), "delay_days": max((last - inv.due_date).days, 0),
                             "amount": from_cents(inv.amount_cents)})
    timeline.sort(key=lambda x: x["due_date"])
    mem_events = db.scalar(select(func.count(MemoryEvent.id)).where(MemoryEvent.buyer_id == b.id,
                                                                    MemoryEvent.operation == "retain",
                                                                    MemoryEvent.status == "success"))
    return serialize_buyer(b) | {
        "stats": buyer_stats(db, b).as_dict(),
        "invoices": [serialize_invoice(db, i, risks.get(i.id)) for i in invoices],
        "payment_timeline": timeline,
        "payments": [{"id": p.id, "invoice_id": p.invoice_id, "amount": from_cents(p.amount_cents),
                      "paid_on": p.paid_on.isoformat(), "reference": p.reference, "provenance": p.provenance}
                     for p in payments],
        "negotiations": [serialize_negotiation(n) for n in negs],
        "disputes": [serialize_dispute(d) for d in disputes],
        "communications": [{"id": c.id, "channel": c.channel, "direction": c.direction, "status": c.status,
                            "content": c.content, "invoice_id": c.invoice_id, "created_at": c.created_at.isoformat()}
                           for c in comms],
        "installment_plans": [serialize_plan(p) for p in plans],
        "retained_memories": mem_events,
    }


@router.post("/buyers/{buyer_id}/insights")
def buyer_insights(buyer_id: int, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    """Buyer Intelligence Agent: Hindsight recall + reflect for an evidence-backed buyer profile."""
    b = get_owned(db, Buyer, buyer_id, business, "Buyer")
    trace = AgentTrace()
    pack = gather_buyer_context(db, business, b, None, use_memory=True, trace=trace, reflect=True,
                                purpose="Building a buyer intelligence profile")
    db.commit()
    return {k: pack[k] for k in ("status", "error", "recall", "reflection", "signals", "stats")} | {"trace": trace.steps}


# ------------------------------------------------------------------ invoices
@router.get("/invoices")
def list_invoices(business: Business = Depends(get_business), db: Session = Depends(get_db),
                  q: str | None = None, status: str | None = None, buyer_id: int | None = None,
                  overdue_only: bool = False, sort: str = Query("due_date")):
    stmt = select(Invoice).join(Buyer).where(Invoice.business_id == business.id)
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(or_(func.lower(Invoice.invoice_number).like(like), func.lower(Buyer.name).like(like),
                              func.lower(Invoice.description).like(like)))
    if status:
        stmt = stmt.where(Invoice.status == status)
    if buyer_id:
        stmt = stmt.where(Invoice.buyer_id == buyer_id)
    if overdue_only:
        stmt = stmt.where(Invoice.due_date < date.today(), Invoice.status.in_(["open", "partially_paid", "disputed"]))
    invoices = db.scalars(stmt.order_by(Invoice.due_date)).all()
    risks = _risk_map(db, invoices)
    rows = [serialize_invoice(db, i, risks.get(i.id)) for i in invoices]
    if sort == "outstanding":
        rows.sort(key=lambda r: r["outstanding"], reverse=True)
    elif sort == "days_overdue":
        rows.sort(key=lambda r: r["days_overdue"], reverse=True)
    return rows


@router.post("/invoices", status_code=201)
def create_invoice(body: InvoiceCreate, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    created_buyer = False
    if body.buyer_id:
        buyer = get_owned(db, Buyer, body.buyer_id, business, "Buyer")
    else:
        buyer = find_buyer(db, business, body.buyer_name)
        if buyer is None:
            buyer = Buyer(business_id=business.id, name=body.buyer_name.strip())
            db.add(buyer)
            db.flush()
            created_buyer = True
    if db.scalar(select(Invoice.id).where(Invoice.business_id == business.id,
                                          Invoice.invoice_number == body.invoice_number.strip())):
        raise HTTPException(409, f"Invoice number {body.invoice_number} already exists")
    inv = Invoice(business_id=business.id, buyer_id=buyer.id, invoice_number=body.invoice_number.strip(),
                  amount_cents=to_cents(body.amount), issue_date=body.issue_date, due_date=body.due_date,
                  description=body.description)
    db.add(inv)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(400, f"Invalid invoice: {exc.orig}") from exc
    log_activity(db, business, "Buyer Intelligence Agent", "invoice_created",
                 f"Invoice {inv.invoice_number} created; buyer {'created' if created_buyer else 'identified'}: {buyer.name}",
                 buyer=buyer, invoice=inv)
    db.commit()
    return serialize_invoice(db, inv) | {"buyer_created": created_buyer}


@router.get("/invoices/{invoice_id}")
def get_invoice(invoice_id: int, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    inv = get_owned(db, Invoice, invoice_id, business, "Invoice")
    risk = _risk_map(db, [inv]).get(inv.id)
    return serialize_invoice(db, inv, risk) | {
        "risk": risk,
        "payments": [{"id": p.id, "amount": from_cents(p.amount_cents), "paid_on": p.paid_on.isoformat(),
                      "reference": p.reference, "method": p.method, "provenance": p.provenance} for p in inv.payments],
        "buyer_detail": serialize_buyer(inv.buyer)}


@router.post("/invoices/{invoice_id}/payments", status_code=201)
def add_payment(invoice_id: int, body: PaymentCreate, business: Business = Depends(get_business),
                db: Session = Depends(get_db)):
    inv = get_owned(db, Invoice, invoice_id, business, "Invoice")
    try:
        pay = record_payment(db, inv, to_cents(body.amount), body.paid_on, body.reference, body.method,
                             body.provenance, body.notes)
    except FinanceError as exc:
        db.rollback()
        raise HTTPException(exc.status_code, str(exc)) from exc
    log_activity(db, business, "Payment Risk Agent", "payment_recorded",
                 f"{body.provenance.replace('_', ' ')} payment ₹{body.amount:,.2f} on {inv.invoice_number}",
                 buyer=inv.buyer, invoice=inv)
    # Payment events are also experiences: retain them so future negotiations know how this buyer actually paid.
    from ..agents.orchestrator import _retain_safe
    from ..services.finance import fmt_inr
    late = (body.paid_on - inv.due_date).days
    mem = _retain_safe(db, business, buyer=inv.buyer, invoice=inv, event_type="payment", provenance=body.provenance,
                       occurred_at=body.paid_on,
                       content=(f"Payment of {fmt_inr(pay.amount_cents)} received on {body.paid_on.isoformat()} for invoice "
                                f"{inv.invoice_number} (due {inv.due_date.isoformat()}, "
                                + (f"{late} days late" if late > 0 else "on time") + f"), ref {pay.reference}. "
                                f"Remaining outstanding: {fmt_inr(outstanding_cents(db, inv))}."))
    db.commit()
    return {"payment_id": pay.id, "invoice": serialize_invoice(db, inv), "memory": mem}
