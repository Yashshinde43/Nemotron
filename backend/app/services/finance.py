"""Deterministic financial logic. The LLM never computes or invents any amount handled here."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import Buyer, Dispute, Installment, InstallmentPlan, Invoice, Negotiation, Payment


class FinanceError(ValueError):
    """Raised for invalid financial operations (maps to HTTP 400/409)."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def to_cents(amount: float) -> int:
    return int(round(float(amount) * 100))


def from_cents(cents: int) -> float:
    return round(cents / 100.0, 2)


def fmt_inr(cents: int) -> str:
    rupees = cents / 100
    return f"₹{rupees:,.2f}"


# ---------------------------------------------------------------- invoice maths
def paid_cents(db: Session, invoice_id: int) -> int:
    return int(db.scalar(select(func.coalesce(func.sum(Payment.amount_cents), 0)).where(Payment.invoice_id == invoice_id)))


def outstanding_cents(db: Session, inv: Invoice) -> int:
    return max(inv.amount_cents - paid_cents(db, inv.id), 0)


def days_overdue(inv: Invoice, today: date | None = None) -> int:
    today = today or date.today()
    return max((today - inv.due_date).days, 0)


def ageing_bucket(days: int, is_overdue: bool) -> str:
    if not is_overdue:
        return "current"
    if days <= 30:
        return "1-30"
    if days <= 60:
        return "31-60"
    if days <= 90:
        return "61-90"
    return "90+"


def has_open_dispute(db: Session, invoice_id: int) -> bool:
    return db.scalar(select(func.count(Dispute.id)).where(
        Dispute.invoice_id == invoice_id, Dispute.status.in_(["open", "analyzed", "response_approved"]))) > 0


def refresh_invoice_status(db: Session, inv: Invoice) -> str:
    if inv.status == "written_off":
        return inv.status
    paid = paid_cents(db, inv.id)
    if paid >= inv.amount_cents:
        inv.status = "paid"
    elif has_open_dispute(db, inv.id):
        inv.status = "disputed"
    elif paid > 0:
        inv.status = "partially_paid"
    else:
        inv.status = "open"
    return inv.status


def record_payment(db: Session, inv: Invoice, amount_cents: int, paid_on: date, reference: str,
                   method: str = "bank_transfer", provenance: str = "user_reported", notes: str | None = None) -> Payment:
    if amount_cents <= 0:
        raise FinanceError("Payment amount must be greater than zero.")
    if provenance not in {"verified", "user_reported", "simulated"}:
        raise FinanceError("Invalid payment provenance.")
    if not reference or not reference.strip():
        raise FinanceError("A unique payment reference (UTR / cheque no.) is required.")
    dup = db.scalar(select(Payment.id).where(Payment.business_id == inv.business_id, Payment.reference == reference.strip()))
    if dup:
        raise FinanceError(f"Duplicate payment: reference '{reference}' is already recorded.", 409)
    outstanding = outstanding_cents(db, inv)
    if outstanding == 0:
        raise FinanceError("Invoice is already fully paid.", 409)
    if amount_cents > outstanding:
        raise FinanceError(f"Payment {fmt_inr(amount_cents)} exceeds outstanding balance {fmt_inr(outstanding)}.")
    if paid_on < inv.issue_date:
        raise FinanceError("Payment date cannot be before the invoice issue date.")
    pay = Payment(business_id=inv.business_id, invoice_id=inv.id, amount_cents=amount_cents, paid_on=paid_on,
                  reference=reference.strip(), method=method, provenance=provenance, notes=notes)
    db.add(pay)
    db.flush()
    refresh_invoice_status(db, inv)
    return pay


# ---------------------------------------------------------------- buyer history (structured DB records)
@dataclass
class BuyerStats:
    total_invoices: int = 0
    paid_invoices: int = 0
    open_invoices: int = 0
    total_billed_cents: int = 0
    total_outstanding_cents: int = 0
    overdue_cents: int = 0
    avg_delay_days: float | None = None
    max_delay_days: int | None = None
    on_time_rate: float | None = None
    negotiation_outcomes: dict = field(default_factory=dict)
    disputes: int = 0
    open_disputes: int = 0
    installment_plans: int = 0
    defaulted_plans: int = 0

    def as_dict(self) -> dict:
        d = self.__dict__.copy()
        for k in ("total_billed_cents", "total_outstanding_cents", "overdue_cents"):
            d[k.replace("_cents", "")] = from_cents(d.pop(k))
        return d


def buyer_stats(db: Session, buyer: Buyer, today: date | None = None, exclude_invoice_id: int | None = None) -> BuyerStats:
    today = today or date.today()
    s = BuyerStats()
    delays: list[int] = []
    on_time = 0
    invoices = db.scalars(select(Invoice).where(Invoice.buyer_id == buyer.id)).all()
    for inv in invoices:
        s.total_invoices += 1
        s.total_billed_cents += inv.amount_cents
        out = outstanding_cents(db, inv)
        s.total_outstanding_cents += out
        if out > 0:
            s.open_invoices += 1
            if inv.due_date < today:
                s.overdue_cents += out
        if inv.id == exclude_invoice_id:
            continue
        if out == 0 and inv.payments:
            s.paid_invoices += 1
            delay = (max(p.paid_on for p in inv.payments) - inv.due_date).days
            delays.append(max(delay, 0))
            on_time += 1 if delay <= 0 else 0
    if delays:
        s.avg_delay_days = round(sum(delays) / len(delays), 1)
        s.max_delay_days = max(delays)
        s.on_time_rate = round(on_time / len(delays), 2)
    for outcome, cnt in db.execute(select(Negotiation.outcome, func.count()).where(
            Negotiation.buyer_id == buyer.id, Negotiation.outcome.is_not(None)).group_by(Negotiation.outcome)):
        s.negotiation_outcomes[outcome] = cnt
    s.disputes = db.scalar(select(func.count(Dispute.id)).where(Dispute.buyer_id == buyer.id)) or 0
    s.open_disputes = db.scalar(select(func.count(Dispute.id)).where(
        Dispute.buyer_id == buyer.id, Dispute.status.in_(["open", "analyzed", "response_approved"]))) or 0
    plans = db.scalars(select(InstallmentPlan).join(Invoice).where(Invoice.buyer_id == buyer.id)).all()
    s.installment_plans = len(plans)
    s.defaulted_plans = sum(1 for p in plans if p.status == "defaulted")
    return s


# ---------------------------------------------------------------- risk (transparent points-based rules)
def assess_risk(db: Session, inv: Invoice, stats: BuyerStats | None, memory_signals: dict | None,
                today: date | None = None) -> dict:
    today = today or date.today()
    out = outstanding_cents(db, inv)
    dpd = days_overdue(inv, today)
    factors: list[dict] = []

    def add(points: int, factor: str, evidence: str, source: str):
        factors.append({"factor": factor, "points": points, "evidence": evidence, "source": source})

    if dpd > 90:
        add(35, "Severely overdue", f"{dpd} days past due date {inv.due_date.isoformat()}", "invoice")
    elif dpd > 60:
        add(25, "Long overdue", f"{dpd} days past due", "invoice")
    elif dpd > 30:
        add(15, "Overdue > 30 days", f"{dpd} days past due", "invoice")
    elif dpd > 0:
        add(8, "Recently overdue", f"{dpd} days past due", "invoice")
    else:
        add(0, "Not yet due", f"Due on {inv.due_date.isoformat()}", "invoice")
    if out >= to_cents(500000):
        add(10, "High exposure", f"Outstanding {fmt_inr(out)} ≥ ₹5,00,000", "invoice")
    if 0 < out < inv.amount_cents:
        add(-5, "Partial payment received", f"{fmt_inr(inv.amount_cents - out)} already paid", "invoice")
    if has_open_dispute(db, inv.id):
        add(15, "Open dispute on invoice", "Payment is blocked until the dispute is resolved", "invoice")

    if stats is not None:
        if stats.avg_delay_days is not None:
            if stats.avg_delay_days > 30:
                add(20, "Chronic late payer", f"Average historical delay {stats.avg_delay_days} days "
                                                f"across {stats.paid_invoices} paid invoices", "db_history")
            elif stats.avg_delay_days > 10:
                add(10, "Habitual delays", f"Average historical delay {stats.avg_delay_days} days", "db_history")
            else:
                add(-5, "Generally pays close to terms", f"Average delay {stats.avg_delay_days} days", "db_history")
        if stats.on_time_rate is not None and stats.on_time_rate < 0.5 and stats.paid_invoices >= 2:
            add(5, "Low on-time rate", f"{int(stats.on_time_rate * 100)}% of invoices paid on time", "db_history")
        if stats.defaulted_plans:
            add(10, "Defaulted installment plan", f"{stats.defaulted_plans} previous plan(s) defaulted", "db_history")

    if memory_signals:
        for sig in memory_signals.get("signals", []):
            if sig.get("risk_points"):
                add(sig["risk_points"], sig["label"], sig["evidence"], "hindsight")

    score = max(0, min(100, sum(f["points"] for f in factors)))
    level = "high" if score >= 60 else "medium" if score >= 35 else "low"
    return {"score": score, "level": level, "days_overdue": dpd, "outstanding": from_cents(out),
            "ageing_bucket": ageing_bucket(dpd, inv.due_date < today), "factors": factors,
            "method": "Transparent points model: each factor adds/subtracts points; ≥60 high, ≥35 medium."}


# ---------------------------------------------------------------- installment schedules
def build_schedule(outstanding: int, n: int, start: date, interval_days: int, upfront_pct: float = 0.0) -> list[dict]:
    if outstanding <= 0:
        raise FinanceError("Nothing outstanding to schedule.")
    if not 1 <= n <= 12:
        raise FinanceError("Number of installments must be between 1 and 12.")
    if not 0 <= upfront_pct < 100:
        raise FinanceError("Upfront percentage must be between 0 and 99.")
    if interval_days < 1:
        raise FinanceError("Interval must be at least 1 day.")
    amounts: list[int] = []
    remaining = outstanding
    if upfront_pct > 0 and n > 1:
        first = int(round(outstanding * upfront_pct / 100))
        amounts.append(first)
        remaining -= first
        n_rest = n - 1
    else:
        n_rest = n
    base = remaining // n_rest
    rest = [base] * n_rest
    rest[-1] += remaining - base * n_rest  # remainder on last installment so totals reconcile exactly
    amounts.extend(rest)
    sched = [{"seq": i + 1, "due_date": start + timedelta(days=interval_days * i), "amount_cents": a}
             for i, a in enumerate(amounts)]
    validate_schedule(sched, outstanding, start)
    return sched


def validate_schedule(sched: list[dict], outstanding: int, earliest: date) -> None:
    if not sched:
        raise FinanceError("Schedule must contain at least one installment.")
    if any(s["amount_cents"] <= 0 for s in sched):
        raise FinanceError("Every installment amount must be positive.")
    total = sum(s["amount_cents"] for s in sched)
    if total != outstanding:
        raise FinanceError(f"Installments total {fmt_inr(total)} but outstanding balance is {fmt_inr(outstanding)}.")
    dates = [s["due_date"] for s in sched]
    if dates != sorted(dates) or len(set(dates)) != len(dates):
        raise FinanceError("Installment dates must be strictly increasing.")
    if dates[0] < earliest:
        raise FinanceError("Installment dates cannot be in the past.")


def refresh_plan_status(db: Session, plan: InstallmentPlan, today: date | None = None) -> None:
    today = today or date.today()
    if plan.status not in ("approved", "completed", "defaulted"):
        return
    if all(i.status == "paid" for i in plan.installments):
        plan.status = "completed"
    elif any(i.status == "missed" for i in plan.installments):
        plan.status = "defaulted"


def mark_installment(db: Session, inst: Installment, status: str, paid_on: date | None, reference: str | None,
                     provenance: str) -> Payment | None:
    plan = inst.plan
    if plan.status not in ("approved", "defaulted"):
        raise FinanceError("Only installments of an approved plan can be updated.")
    if inst.status == "paid":
        raise FinanceError("Installment is already marked paid.", 409)
    pay = None
    if status == "paid":
        inv = db.get(Invoice, plan.invoice_id)
        pay = record_payment(db, inv, inst.amount_cents, paid_on or date.today(),
                             reference or f"INST-{plan.id}-{inst.seq}", provenance=provenance,
                             notes=f"Installment {inst.seq} of plan #{plan.id}")
        inst.payment_id = pay.id
        inst.status = "paid"
    elif status == "missed":
        inst.status = "missed"
    else:
        raise FinanceError("Status must be 'paid' or 'missed'.")
    refresh_plan_status(db, plan)
    return pay
