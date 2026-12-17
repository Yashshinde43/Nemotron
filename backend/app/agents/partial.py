"""Partial-payment negotiation: deterministic schedule + memory-informed parameters + agreement draft."""
from __future__ import annotations

import json
from datetime import date, timedelta

from pydantic import BaseModel, Field

from ..models import Business, Buyer, Invoice
from ..services.finance import build_schedule, fmt_inr, from_cents
from ..services.llm import LLMError, get_llm

AGENT = "Negotiation Strategy Agent"


class PlanNarrative(BaseModel):
    rationale: list[str] = Field(min_length=1)
    cover_message: str
    risk_safeguards: list[str] = Field(default_factory=list)


def choose_parameters(pack: dict, risk: dict, requested_installments: int | None) -> tuple[dict, list[str]]:
    """Memory-informed but fully deterministic schedule parameters."""
    sig = {s["key"] for s in pack.get("signals", [])} if pack.get("enabled") else set()
    n = requested_installments or 3
    upfront, interval = 20.0, 15
    why = []
    if "broken_commitment" in sig:
        upfront, interval, n = 40.0, 10, min(n, 3)
        why.append("Memory: buyer broke a previous commitment → 40% upfront, 10-day intervals, max 3 parts.")
    elif "installments_honoured" in sig:
        upfront, interval = 20.0, 15
        why.append("Memory: buyer honoured a previous installment plan → standard 20% upfront, 15-day intervals.")
    if risk["level"] == "high" and "broken_commitment" not in sig:
        upfront = max(upfront, 30.0)
        n = min(n, 4)
        why.append("High risk score → at least 30% upfront and at most 4 installments.")
    if not sig:
        why.append("No relevant installment history in memory → conservative default (20% upfront, 15 days).")
    return {"n": max(1, min(n, 12)), "upfront_pct": upfront, "interval_days": interval}, why


def agreement_text(business: Business, buyer: Buyer, inv: Invoice, schedule: list[dict], outstanding: int) -> str:
    rows = "\n".join(f"  {s['seq']}. {s['due_date'].strftime('%d %b %Y')}  –  {fmt_inr(s['amount_cents'])}"
                     for s in schedule)
    return (f"PAYMENT SCHEDULE AGREEMENT (DRAFT – for review, not legally vetted)\n\n"
            f"Between: {business.name} (\"Supplier\") and {buyer.name} (\"Buyer\")\n"
            f"Invoice: {inv.invoice_number} dated {inv.issue_date.strftime('%d %b %Y')}, "
            f"original amount {fmt_inr(inv.amount_cents)}\n"
            f"Outstanding balance covered by this agreement: {fmt_inr(outstanding)}\n\n"
            f"The Buyer agrees to pay the outstanding balance in {len(schedule)} installment(s):\n{rows}\n"
            f"  Total: {fmt_inr(sum(s['amount_cents'] for s in schedule))}\n\n"
            "Terms:\n"
            "1. Payments shall be made by bank transfer quoting the invoice number; UTR to be shared on payment.\n"
            "2. If any installment is more than 5 days late, the entire remaining balance becomes due immediately.\n"
            "3. This arrangement does not waive the Supplier's rights under the original invoice terms.\n"
            "4. Ownership/rights in the goods remain as per the original purchase order.\n\n"
            f"For {business.name}: ____________________     For {buyer.name}: ____________________\n")


def propose(db, business: Business, buyer: Buyer, inv: Invoice, outstanding: int, risk: dict, pack: dict,
            requested_installments: int | None, start: date | None) -> dict:
    params, why = choose_parameters(pack, risk, requested_installments)
    start = start or (date.today() + timedelta(days=3))
    schedule = build_schedule(outstanding, params["n"], start, params["interval_days"], params["upfront_pct"])
    narrative, generator, err = None, "rules", None
    llm = get_llm()
    if llm.configured:
        try:
            mems = [m["text"] for m in ((pack.get("recall") or {}).get("memories") or [])][:15]
            narrative = llm.chat_json(
                "You are PayWise's negotiation agent. Explain a partial-payment plan to an SME owner and write a short "
                "cover message to the buyer. NEVER state amounts other than those in SCHEDULE; do not recompute.",
                json.dumps({"buyer": buyer.name, "invoice": inv.invoice_number, "outstanding": fmt_inr(outstanding),
                            "risk": {"level": risk["level"], "score": risk["score"]},
                            "SCHEDULE": [{"seq": s["seq"], "due": s["due_date"].isoformat(),
                                          "amount": fmt_inr(s["amount_cents"])} for s in schedule],
                            "parameter_reasons": why, "memories": mems if pack.get("enabled") else "memory disabled"},
                           ensure_ascii=False),
                PlanNarrative)
            generator = "llm"
        except LLMError as exc:
            err = str(exc)
    if narrative is None:
        narrative = PlanNarrative(
            rationale=why,
            cover_message=(f"Dear {buyer.contact_name or 'Sir/Madam'},\n\nFurther to your request for a partial payment "
                           f"arrangement on invoice {inv.invoice_number}, please find attached a proposed schedule "
                           f"covering the outstanding balance of {fmt_inr(outstanding)} in {len(schedule)} installments. "
                           f"Kindly confirm acceptance in writing.\n\nRegards,\n{business.name}"),
            risk_safeguards=["Acceleration clause if any installment is >5 days late",
                             "UTR confirmation required for each installment"])
    return {
        "parameters": params, "parameter_reasons": why, "generator": generator, "llm_error": err,
        "schedule": [{"seq": s["seq"], "due_date": s["due_date"].isoformat(), "amount": from_cents(s["amount_cents"])}
                     for s in schedule],
        "schedule_total": from_cents(sum(s["amount_cents"] for s in schedule)),
        "outstanding": from_cents(outstanding),
        "narrative": narrative.model_dump(),
        "agreement_draft": agreement_text(business, buyer, inv, schedule, outstanding),
    }
