"""Cash Flow Intelligence: deterministic projections with explicit, configurable assumptions."""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Business, Buyer, Invoice
from ..services.finance import assess_risk, buyer_stats, days_overdue, from_cents, outstanding_cents

DEFAULT_ASSUMPTIONS = {
    "horizon_days": 30,
    "default_delay_days_no_history": 15,
    "probability_by_risk": {"low": 0.9, "medium": 0.65, "high": 0.35},
    "disputed_probability": 0.15,
    "overdue_reschedule_days": 7,
}


def project(db: Session, business: Business, cash_requirement_cents: int, assumptions: dict | None = None,
            today: date | None = None) -> dict:
    a = {**DEFAULT_ASSUMPTIONS, **(assumptions or {})}
    a["probability_by_risk"] = {**DEFAULT_ASSUMPTIONS["probability_by_risk"], **(a.get("probability_by_risk") or {})}
    today = today or date.today()
    horizon_end = today + timedelta(days=int(a["horizon_days"]))
    invoices = db.scalars(select(Invoice).where(Invoice.business_id == business.id,
                                                Invoice.status.in_(["open", "partially_paid", "disputed"]))).all()
    stats_cache: dict[int, object] = {}
    rows = []
    for inv in invoices:
        out = outstanding_cents(db, inv)
        if out <= 0:
            continue
        buyer: Buyer = inv.buyer
        if buyer.id not in stats_cache:
            stats_cache[buyer.id] = buyer_stats(db, buyer, today)
        st = stats_cache[buyer.id]
        risk = assess_risk(db, inv, st, None, today)
        delay = st.avg_delay_days if st.avg_delay_days is not None else a["default_delay_days_no_history"]
        expected = inv.due_date + timedelta(days=round(delay))
        basis = (f"due {inv.due_date.isoformat()} + avg delay {delay}d" if st.avg_delay_days is not None
                 else f"due date + assumed {delay}d (no history)")
        if expected < today:
            expected = today + timedelta(days=int(a["overdue_reschedule_days"]))
            basis += f"; already past → rescheduled to today+{a['overdue_reschedule_days']}d"
        prob = a["disputed_probability"] if inv.status == "disputed" else a["probability_by_risk"][risk["level"]]
        in_horizon = expected <= horizon_end
        expected_amt = int(round(out * prob)) if in_horizon else 0
        dpd = days_overdue(inv, today)
        priority = round(from_cents(out) * (1 + min(dpd, 120) / 30) * (1.25 if risk["level"] == "medium" else 1.0))
        rows.append({
            "invoice_id": inv.id, "invoice_number": inv.invoice_number, "buyer_id": buyer.id, "buyer": buyer.name,
            "outstanding": from_cents(out), "due_date": inv.due_date.isoformat(), "days_overdue": dpd,
            "risk_level": risk["level"], "risk_score": risk["score"], "status": inv.status,
            "expected_date": expected.isoformat(), "expected_date_basis": basis, "probability": prob,
            "in_horizon": in_horizon, "expected_amount": from_cents(expected_amt), "priority_score": priority,
        })
    rows.sort(key=lambda r: r["priority_score"], reverse=True)
    total_out = sum(r["outstanding"] for r in rows)
    expected_total = round(sum(r["expected_amount"] for r in rows), 2)
    requirement = from_cents(cash_requirement_cents)
    shortfall = round(max(requirement - expected_total, 0), 2)

    actions = []
    for r in rows[:6]:
        if r["status"] == "disputed":
            act = "Resolve dispute – share missing evidence and request release of undisputed amount"
            wf = "dispute"
        elif r["risk_level"] == "high":
            act = "Escalate: memory-informed negotiation with partial-payment proposal"
            wf = "partial"
        elif r["days_overdue"] > 0:
            act = "Send personalised reminder from the Negotiation Workspace"
            wf = "negotiate"
        else:
            act = "Pre-due courtesy reminder"
            wf = "negotiate"
        actions.append({**{k: r[k] for k in ("invoice_id", "invoice_number", "buyer", "outstanding", "risk_level",
                                              "days_overdue")}, "action": act, "workflow": wf})
    weekly: dict[str, float] = {}
    for r in rows:
        if r["in_horizon"]:
            d = date.fromisoformat(r["expected_date"])
            wk = (d - timedelta(days=d.weekday())).isoformat()
            weekly[wk] = round(weekly.get(wk, 0) + r["expected_amount"], 2)
    return {
        "as_of": today.isoformat(), "horizon_end": horizon_end.isoformat(), "assumptions": a,
        "total_outstanding": round(total_out, 2), "expected_collections": expected_total,
        "cash_requirement": requirement, "shortfall": shortfall,
        "coverage_ratio": round(expected_total / requirement, 2) if requirement else None,
        "invoices": rows, "recommended_actions": actions,
        "weekly_expected": [{"week_start": k, "amount": v} for k, v in sorted(weekly.items())],
        "method": ("Expected amount = outstanding × collection probability (by risk level) if the expected date, "
                   "estimated from each buyer's historical average delay, falls within the horizon."),
    }
