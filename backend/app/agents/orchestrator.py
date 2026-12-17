"""Central Agent Orchestrator: routes requests to workflows, coordinates agents, passes context, records outcomes."""
from __future__ import annotations

import logging
import re
from datetime import date, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import (Business, Buyer, CommunicationLog, Dispute, Installment, InstallmentPlan, Invoice, Negotiation,
                      utcnow)
from ..services.finance import (FinanceError, assess_risk, fmt_inr, from_cents, mark_installment, outstanding_cents,
                                record_payment, refresh_invoice_status, to_cents, validate_schedule)
from ..services.memory import MemoryUnavailable, get_memory
from . import dispute as dispute_agent
from . import negotiation as negotiation_agent
from . import partial as partial_agent
from .buyer_intel import gather_buyer_context
from .common import AgentTrace, log_activity

log = logging.getLogger("paywise.orchestrator")
ORCH = "Orchestrator"
RISK = "Payment Risk Agent"

OUTCOME_TEXT = {
    "paid_in_full": "paid the full outstanding amount",
    "partial_payment": "made a partial payment",
    "promised_payment": "promised to pay by a specific date (promise not yet fulfilled)",
    "extension_agreed": "agreed to the offered extension and committed to a new payment date",
    "ignored": "ignored the reminder and did not respond",
    "refused": "refused to pay / pushed back",
    "disputed": "raised a dispute instead of paying",
}


def _retain_safe(db: Session, business: Business, **kw) -> dict:
    """Retain into Hindsight; on failure keep the business action but report the memory failure honestly."""
    try:
        ev = get_memory().retain(db, business, **kw)
        return {"retained": True, "memory_event_id": ev.id, "error": None}
    except MemoryUnavailable as exc:
        return {"retained": False, "memory_event_id": None, "error": str(exc)}


def serialize_negotiation(n: Negotiation) -> dict:
    return {
        "id": n.id, "invoice_id": n.invoice_id, "buyer_id": n.buyer_id, "memory_enabled": n.memory_enabled,
        "generator": n.generator, "risk": n.risk, "strategy": n.strategy, "memory_context": n.memory_context,
        "channel": n.channel, "recommended_message": n.recommended_message, "final_message": n.final_message,
        "status": n.status, "outcome": n.outcome, "outcome_notes": n.outcome_notes,
        "outcome_provenance": n.outcome_provenance, "created_at": n.created_at.isoformat(),
        "approved_at": n.approved_at.isoformat() if n.approved_at else None,
        "outcome_at": n.outcome_at.isoformat() if n.outcome_at else None,
    }


# =========================================================================== Workflow 1: adaptive negotiation
def run_negotiation(db: Session, business: Business, inv: Invoice, use_memory: bool = True,
                    reflect: bool = True) -> dict:
    trace = AgentTrace()
    buyer: Buyer = inv.buyer
    with trace.step(ORCH, "select workflow") as s:
        s["summary"] = f"Adaptive negotiation for {inv.invoice_number} ({buyer.name})"
    if outstanding_cents(db, inv) == 0:
        raise FinanceError("Invoice is fully paid – nothing to negotiate.", 409)
    pack = gather_buyer_context(db, business, buyer, inv, use_memory=use_memory, trace=trace, reflect=reflect,
                                purpose="Negotiating an overdue invoice")
    with trace.step(RISK, "assess risk") as s:
        from ..services.finance import BuyerStats
        stats = None
        if use_memory and pack.get("stats"):
            st = pack["stats"]
            stats = BuyerStats(paid_invoices=st["paid_invoices"], avg_delay_days=st["avg_delay_days"],
                               on_time_rate=st["on_time_rate"], defaulted_plans=st["defaulted_plans"])
        risk = assess_risk(db, inv, stats, {"signals": pack["signals"]} if use_memory else None)
        s["summary"] = f"Risk {risk['level']} ({risk['score']}/100) from {len(risk['factors'])} factors"
    with trace.step(negotiation_agent.AGENT, "generate strategy") as s:
        plan, generator, llm_err = negotiation_agent.generate_plan(db, business, buyer, inv, risk, pack)
        s["summary"] = f"{plan.strategy_name} via {plan.channel} ({'LLM ' + negotiation_agent.get_llm().model if generator == 'llm' else 'rules engine'})"
    msg = plan.whatsapp_message if plan.channel == "whatsapp" else plan.email_body
    neg = Negotiation(business_id=business.id, invoice_id=inv.id, buyer_id=buyer.id, memory_enabled=use_memory,
                      generator=generator, risk=risk, strategy=plan.model_dump(), channel=plan.channel,
                      recommended_message=msg,
                      memory_context={k: pack[k] for k in ("status", "error", "recall", "reflection", "signals",
                                                           "stats", "enabled")} | {"trace": trace.steps,
                                                                                   "llm_error": llm_err})
    db.add(neg)
    db.flush()
    db.add(CommunicationLog(business_id=business.id, buyer_id=buyer.id, invoice_id=inv.id, channel=plan.channel,
                            direction="outbound", status="draft", content=msg))
    log_activity(db, business, negotiation_agent.AGENT, "strategy_generated",
                 f"{'Memory-enabled' if use_memory else 'Memory-disabled'} strategy for {buyer.name} "
                 f"{inv.invoice_number}: {plan.strategy_name}", buyer=buyer, invoice=inv,
                 details={"negotiation_id": neg.id, "generator": generator, "risk": risk["level"]})
    db.commit()
    return serialize_negotiation(neg)


def approve_negotiation(db: Session, business: Business, neg: Negotiation, final_message: str, channel: str) -> dict:
    if neg.status != "draft":
        raise FinanceError("Only draft recommendations can be approved.", 409)
    if not final_message.strip():
        raise FinanceError("Message cannot be empty.")
    inv = db.get(Invoice, neg.invoice_id)
    buyer = db.get(Buyer, neg.buyer_id)
    neg.final_message = final_message.strip()
    neg.channel = channel
    neg.status = "approved"
    neg.approved_at = utcnow()
    edited = neg.final_message != (neg.recommended_message or "").strip()
    db.add(CommunicationLog(business_id=business.id, buyer_id=buyer.id, invoice_id=inv.id, channel=channel,
                            direction="outbound", status="approved_not_sent", content=neg.final_message))
    strat = neg.strategy or {}
    mem = _retain_safe(
        db, business, buyer=buyer, invoice=inv, event_type="negotiation_action", provenance="user_reported",
        occurred_at=date.today(),
        content=(f"On {date.today().isoformat()} the SME approved a '{strat.get('strategy_name')}' approach "
                 f"({strat.get('tone')} tone, via {channel}) for invoice {inv.invoice_number}, outstanding "
                 f"{fmt_inr(outstanding_cents(db, inv))}, {neg.risk.get('days_overdue')} days overdue. "
                 f"Offer: {strat.get('offer', {}).get('type', 'none')}. Message was {'edited by the SME' if edited else 'used as recommended'}. "
                 f"AI PREDICTION (unverified): risk level {neg.risk.get('level')}. Buyer outcome is still pending."),
        extra_metadata={"negotiation_id": str(neg.id), "strategy": str(strat.get("strategy_name"))})
    log_activity(db, business, ORCH, "negotiation_approved",
                 f"SME approved {channel} draft for {buyer.name} {inv.invoice_number} (draft only – not sent by PayWise)",
                 buyer=buyer, invoice=inv, details={"negotiation_id": neg.id, "memory": mem})
    db.commit()
    return {"negotiation": serialize_negotiation(neg), "memory": mem}


def record_outcome(db: Session, business: Business, neg: Negotiation, outcome: str, notes: str | None,
                   provenance: str, payment_amount: float | None, payment_reference: str | None,
                   promised_date: date | None) -> dict:
    if outcome not in OUTCOME_TEXT:
        raise FinanceError(f"Unknown outcome '{outcome}'.")
    if provenance not in ("verified", "user_reported", "simulated"):
        raise FinanceError("Outcome provenance must be verified, user_reported or simulated.")
    if neg.status == "outcome_recorded":
        raise FinanceError("Outcome already recorded for this negotiation.", 409)
    inv = db.get(Invoice, neg.invoice_id)
    buyer = db.get(Buyer, neg.buyer_id)
    payment = None
    if outcome in ("paid_in_full", "partial_payment"):
        amt = to_cents(payment_amount) if payment_amount else (outstanding_cents(db, inv) if outcome == "paid_in_full" else 0)
        if amt <= 0:
            raise FinanceError("Payment amount is required for a partial payment outcome.")
        payment = record_payment(db, inv, amt, date.today(), payment_reference or f"NEG-{neg.id}-{inv.invoice_number}",
                                 provenance=provenance, notes=f"Recorded with negotiation #{neg.id}")
    neg.outcome, neg.outcome_notes, neg.outcome_provenance = outcome, notes, provenance
    neg.outcome_at = utcnow()
    neg.status = "outcome_recorded"
    if notes:
        db.add(CommunicationLog(business_id=business.id, buyer_id=buyer.id, invoice_id=inv.id, channel=neg.channel,
                                direction="inbound", status="buyer_response", content=notes))
    strat = neg.strategy or {}
    pay_txt = f" Payment recorded: {fmt_inr(payment.amount_cents)} (ref {payment.reference})." if payment else ""
    promise_txt = f" Promised payment date: {promised_date.isoformat()}." if promised_date else ""
    content = (f"OUTCOME on {date.today().isoformat()}: after the '{strat.get('strategy_name')}' approach "
               f"({strat.get('tone')} tone via {neg.channel}, offer: {strat.get('offer', {}).get('type', 'none')}) for invoice "
               f"{inv.invoice_number} ({neg.risk.get('days_overdue')} days overdue), the buyer "
               f"{OUTCOME_TEXT[outcome]}.{pay_txt}{promise_txt}"
               + (f" Buyer said: \"{notes}\"" if notes else "")
               + f" Remaining outstanding: {fmt_inr(outstanding_cents(db, inv))}.")
    mem = _retain_safe(db, business, buyer=buyer, invoice=inv, event_type="negotiation_outcome",
                       provenance=provenance, occurred_at=date.today(), content=content,
                       extra_metadata={"negotiation_id": str(neg.id), "outcome": outcome})
    log_activity(db, business, ORCH, "outcome_recorded",
                 f"{buyer.name} {inv.invoice_number}: {outcome.replace('_', ' ')} ({provenance})"
                 + (" – retained in Hindsight" if mem["retained"] else " – Hindsight retain FAILED"),
                 buyer=buyer, invoice=inv, details={"negotiation_id": neg.id, "memory": mem})
    db.commit()
    return {"negotiation": serialize_negotiation(neg), "memory": mem, "retained_content": content,
            "payment_id": payment.id if payment else None, "invoice_status": inv.status,
            "outstanding": from_cents(outstanding_cents(db, inv))}


# =========================================================================== Workflow 2: partial payments
def serialize_plan(p: InstallmentPlan) -> dict:
    return {"id": p.id, "invoice_id": p.invoice_id, "total": from_cents(p.total_cents), "status": p.status,
            "rationale": p.rationale, "agreement_draft": p.agreement_draft, "memory_context": p.memory_context,
            "created_at": p.created_at.isoformat(),
            "installments": [{"id": i.id, "seq": i.seq, "due_date": i.due_date.isoformat(),
                              "amount": from_cents(i.amount_cents), "status": i.status, "payment_id": i.payment_id}
                             for i in p.installments]}


def propose_partial(db: Session, business: Business, inv: Invoice, buyer_request: str | None,
                    requested_installments: int | None, start: date | None, use_memory: bool = True) -> dict:
    trace = AgentTrace()
    buyer = inv.buyer
    out = outstanding_cents(db, inv)
    if out == 0:
        raise FinanceError("Invoice is fully paid.", 409)
    pack = gather_buyer_context(db, business, buyer, inv, use_memory=use_memory, trace=trace, reflect=False,
                                purpose="Buyer requested a partial payment / installment plan")
    with trace.step(RISK, "assess risk") as s:
        risk = assess_risk(db, inv, None, {"signals": pack["signals"]} if use_memory else None)
        s["summary"] = f"Risk {risk['level']} ({risk['score']})"
    with trace.step(partial_agent.AGENT, "build installment schedule") as s:
        proposal = partial_agent.propose(db, business, buyer, inv, out, risk, pack, requested_installments, start)
        s["summary"] = f"{len(proposal['schedule'])} installments totalling {fmt_inr(out)}"
    proposal.update({"invoice_id": inv.id, "buyer": buyer.name, "risk": risk, "buyer_request": buyer_request,
                     "memory": {k: pack[k] for k in ("status", "error", "recall", "signals", "enabled")},
                     "trace": trace.steps})
    log_activity(db, business, partial_agent.AGENT, "installments_proposed",
                 f"Proposed {len(proposal['schedule'])}-part plan for {buyer.name} {inv.invoice_number}",
                 buyer=buyer, invoice=inv)
    db.commit()
    return proposal


def approve_plan(db: Session, business: Business, inv: Invoice, schedule: list[dict], agreement_draft: str,
                 rationale: str | None, memory_context: dict | None) -> dict:
    out = outstanding_cents(db, inv)
    sched = [{"seq": i + 1, "due_date": date.fromisoformat(s["due_date"]), "amount_cents": to_cents(s["amount"])}
             for i, s in enumerate(schedule)]
    validate_schedule(sched, out, date.today())
    existing = db.scalar(select(InstallmentPlan).where(InstallmentPlan.invoice_id == inv.id,
                                                       InstallmentPlan.status == "approved"))
    if existing:
        raise FinanceError("An approved installment plan already exists for this invoice.", 409)
    plan = InstallmentPlan(business_id=business.id, invoice_id=inv.id, total_cents=out, status="approved",
                           rationale=rationale, agreement_draft=agreement_draft, memory_context=memory_context or {})
    plan.installments = [Installment(seq=s["seq"], due_date=s["due_date"], amount_cents=s["amount_cents"])
                         for s in sched]
    db.add(plan)
    db.flush()
    buyer = inv.buyer
    rows = "; ".join(f"#{s['seq']} {fmt_inr(s['amount_cents'])} due {s['due_date'].isoformat()}" for s in sched)
    mem = _retain_safe(db, business, buyer=buyer, invoice=inv, event_type="installment_plan",
                       provenance="user_reported", occurred_at=date.today(),
                       content=(f"On {date.today().isoformat()} {buyer.name} requested a partial payment arrangement and "
                                f"the SME approved a {len(sched)}-installment plan for invoice {inv.invoice_number} "
                                f"covering {fmt_inr(out)}: {rows}. Whether the buyer honours it is not yet known."),
                       extra_metadata={"plan_id": str(plan.id)})
    log_activity(db, business, ORCH, "plan_approved", f"Installment plan #{plan.id} approved for {buyer.name}",
                 buyer=buyer, invoice=inv, details={"memory": mem})
    db.commit()
    return {"plan": serialize_plan(plan), "memory": mem}


def update_installment(db: Session, business: Business, inst: Installment, status: str, reference: str | None,
                       provenance: str) -> dict:
    plan = inst.plan
    inv = db.get(Invoice, plan.invoice_id)
    buyer = inv.buyer
    pay = mark_installment(db, inst, status, date.today(), reference, provenance)
    late = (date.today() - inst.due_date).days
    content = (f"Installment {inst.seq} of {len(plan.installments)} ({fmt_inr(inst.amount_cents)}, due "
               f"{inst.due_date.isoformat()}) on invoice {inv.invoice_number} was "
               + (f"PAID on {date.today().isoformat()}" + (f", {late} days late" if late > 0 else " on time")
                  if status == "paid" else "MISSED – the buyer did not pay")
               + f". Plan status: {plan.status}.")
    mem = _retain_safe(db, business, buyer=buyer, invoice=inv, event_type="installment_outcome",
                       provenance=provenance, occurred_at=date.today(), content=content,
                       extra_metadata={"plan_id": str(plan.id), "installment_seq": str(inst.seq)})
    log_activity(db, business, ORCH, "installment_" + status, f"{buyer.name}: {content}", buyer=buyer, invoice=inv,
                 details={"memory": mem})
    db.commit()
    return {"plan": serialize_plan(plan), "memory": mem, "payment_id": pay.id if pay else None}


# =========================================================================== Workflow 3: disputes
def serialize_dispute(d: Dispute) -> dict:
    return {"id": d.id, "invoice_id": d.invoice_id, "buyer_id": d.buyer_id, "description": d.description,
            "category": d.category, "available_evidence": d.available_evidence, "analysis": d.analysis,
            "response_draft": d.response_draft, "status": d.status, "resolution_outcome": d.resolution_outcome,
            "created_at": d.created_at.isoformat(), "resolved_at": d.resolved_at.isoformat() if d.resolved_at else None}


def analyze_dispute(db: Session, business: Business, d: Dispute, use_memory: bool = True) -> dict:
    trace = AgentTrace()
    inv = db.get(Invoice, d.invoice_id)
    buyer = inv.buyer
    pack = gather_buyer_context(db, business, buyer, inv, use_memory=use_memory, trace=trace, reflect=False,
                                purpose="Resolving a payment dispute: past disputes, their causes and resolutions")
    with trace.step(dispute_agent.AGENT, "classify & analyse") as s:
        analysis, generator, err = dispute_agent.analyze(db, business, buyer, inv, d.description,
                                                         d.available_evidence or [], outstanding_cents(db, inv), pack)
        s["summary"] = f"Category {analysis['category']}; {len(analysis['missing_evidence'])} evidence gaps"
    analysis.update({"generator": generator, "llm_error": err, "trace": trace.steps,
                     "memory": {k: pack[k] for k in ("status", "error", "recall", "signals", "enabled")}})
    d.category = analysis["category"]
    d.analysis = analysis
    d.response_draft = analysis["response_draft"]
    if d.status == "open":
        d.status = "analyzed"
    log_activity(db, business, dispute_agent.AGENT, "dispute_analyzed",
                 f"{buyer.name} {inv.invoice_number}: classified as {d.category}", buyer=buyer, invoice=inv)
    db.commit()
    return serialize_dispute(d)


def approve_dispute_response(db: Session, business: Business, d: Dispute, response: str) -> dict:
    if d.status not in ("analyzed", "response_approved"):
        raise FinanceError("Analyse the dispute before approving a response.", 409)
    inv = db.get(Invoice, d.invoice_id)
    d.response_draft = response
    d.status = "response_approved"
    db.add(CommunicationLog(business_id=business.id, buyer_id=d.buyer_id, invoice_id=inv.id, channel="email",
                            direction="outbound", status="approved_not_sent", content=response))
    log_activity(db, business, dispute_agent.AGENT, "response_approved",
                 f"Dispute response approved for {inv.invoice_number} (draft – not sent by PayWise)",
                 invoice=inv)
    db.commit()
    return serialize_dispute(d)


def resolve_dispute(db: Session, business: Business, d: Dispute, resolution: str, outcome_status: str,
                    provenance: str) -> dict:
    if outcome_status not in ("resolved", "rejected"):
        raise FinanceError("Outcome must be 'resolved' or 'rejected'.")
    if d.status in ("resolved", "rejected"):
        raise FinanceError("Dispute already closed.", 409)
    inv = db.get(Invoice, d.invoice_id)
    buyer = inv.buyer
    d.status = outcome_status
    d.resolution_outcome = resolution
    d.resolved_at = utcnow()
    db.flush()
    refresh_invoice_status(db, inv)
    missing = (d.analysis or {}).get("missing_evidence", [])
    mem = _retain_safe(db, business, buyer=buyer, invoice=inv, event_type="dispute_outcome", provenance=provenance,
                       occurred_at=date.today(),
                       content=(f"DISPUTE on invoice {inv.invoice_number} ({fmt_inr(inv.amount_cents)}) raised by the buyer: "
                                f"\"{d.description}\". Classified as {d.category}. Evidence gaps at analysis time: "
                                f"{', '.join(missing) or 'none'}. Dispute {outcome_status} on {date.today().isoformat()}: "
                                f"{resolution}"),
                       extra_metadata={"dispute_id": str(d.id), "category": str(d.category)})
    log_activity(db, business, dispute_agent.AGENT, "dispute_" + outcome_status,
                 f"{buyer.name} {inv.invoice_number}: {resolution[:120]}", buyer=buyer, invoice=inv,
                 details={"memory": mem})
    db.commit()
    return {"dispute": serialize_dispute(d), "memory": mem}


# =========================================================================== intent routing (command bar)
INTENTS = [
    ("dispute", r"disput|defect|wrong|short|quality|complain"),
    ("partial", r"partial|installment|instalment|emi|split|part payment"),
    ("cashflow", r"cash ?flow|shortfall|forecast|projection|collections? next|runway"),
    ("buyer_insight", r"who is|history|behaviou?r|profile|insight|pattern"),
    ("negotiate", r"remind|negotiat|follow ?up|overdue|chase|collect|strategy"),
]


def route_intent(db: Session, business: Business, text: str) -> dict:
    t = text.lower()
    intent = next((name for name, pat in INTENTS if re.search(pat, t)), "negotiate")
    inv = None
    m = re.search(r"\b(inv[-\s]?\d+[\w-]*)", t)
    if m:
        num = m.group(1).upper().replace(" ", "-")
        inv = db.scalar(select(Invoice).where(Invoice.business_id == business.id, Invoice.invoice_number == num))
    buyer = None
    for b in db.scalars(select(Buyer).where(Buyer.business_id == business.id)).all():
        first = b.name.lower().split()[0]
        if b.name.lower() in t or (len(first) > 2 and re.search(rf"\b{re.escape(first)}\b", t)):
            buyer = b
            break
    if inv is None and buyer is not None:
        inv = db.scalar(select(Invoice).where(Invoice.buyer_id == buyer.id,
                                              Invoice.status.in_(["open", "partially_paid", "disputed"]))
                        .order_by(Invoice.due_date))
    if buyer is None and inv is not None:
        buyer = inv.buyer
    route = {"negotiate": "/negotiate", "partial": "/partial-payments", "dispute": "/disputes",
             "cashflow": "/cashflow", "buyer_insight": "/buyers"}[intent]
    log_activity(db, business, ORCH, "intent_routed", f"'{text[:80]}' → {intent}", buyer=buyer, invoice=inv)
    db.commit()
    return {"intent": intent, "route": route, "buyer_id": buyer.id if buyer else None,
            "buyer": buyer.name if buyer else None, "invoice_id": inv.id if inv else None,
            "invoice_number": inv.invoice_number if inv else None,
            "explanation": f"Matched intent '{intent}'" + (f" for {buyer.name}" if buyer else "")}
