"""Workflow routers: Adaptive Negotiation, Partial Payments, Disputes, Cash-Flow, Intent routing."""
from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..agents import coach as coach_agent
from ..agents import orchestrator
from ..agents.cashflow import project
from ..db import get_db
from ..deps import get_business, get_owned
from ..models import Business, Dispute, Installment, InstallmentPlan, Invoice, Negotiation
from ..schemas import (ApproveRequest, CashflowRequest, CoachRequest, DisputeAnalyzeRequest, DisputeApprove,
                       DisputeCreate, DisputeResolve, InstallmentUpdate, IntentRequest, NegotiationRequest,
                       OutcomeRequest, PartialProposalRequest, PlanApproveRequest)
from ..services.finance import FinanceError, refresh_invoice_status, to_cents
from ..services.llm import LLMError, get_llm

router = APIRouter(prefix="/api")


# ------------------------------------------------------------------ Workflow 1: Adaptive Negotiation
@router.get("/negotiations")
def list_negotiations(invoice_id: int | None = None, buyer_id: int | None = None,
                      business: Business = Depends(get_business), db: Session = Depends(get_db)):
    stmt = select(Negotiation).where(Negotiation.business_id == business.id)
    if invoice_id:
        stmt = stmt.where(Negotiation.invoice_id == invoice_id)
    if buyer_id:
        stmt = stmt.where(Negotiation.buyer_id == buyer_id)
    rows = db.scalars(stmt.order_by(Negotiation.created_at.desc()).limit(50)).all()
    return [orchestrator.serialize_negotiation(n) for n in rows]


@router.post("/negotiations/run")
def run_negotiation(body: NegotiationRequest, business: Business = Depends(get_business),
                    db: Session = Depends(get_db)):
    inv = get_owned(db, Invoice, body.invoice_id, business, "Invoice")
    try:
        return orchestrator.run_negotiation(db, business, inv, use_memory=body.use_memory, reflect=body.reflect)
    except FinanceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc


@router.post("/negotiations/{neg_id}/approve")
def approve_negotiation(neg_id: int, body: ApproveRequest, business: Business = Depends(get_business),
                        db: Session = Depends(get_db)):
    neg = get_owned(db, Negotiation, neg_id, business, "Negotiation")
    try:
        return orchestrator.approve_negotiation(db, business, neg, body.final_message, body.channel)
    except FinanceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc


@router.post("/negotiations/{neg_id}/outcome")
def record_outcome(neg_id: int, body: OutcomeRequest, business: Business = Depends(get_business),
                   db: Session = Depends(get_db)):
    neg = get_owned(db, Negotiation, neg_id, business, "Negotiation")
    try:
        return orchestrator.record_outcome(db, business, neg, body.outcome, body.notes, body.provenance,
                                           body.payment_amount, body.payment_reference, body.promised_date)
    except FinanceError as exc:
        db.rollback()
        raise HTTPException(exc.status_code, str(exc)) from exc


# ------------------------------------------------------------------ Workflow 2: Partial Payments
@router.get("/partial-payments")
def list_plans(invoice_id: int | None = None, business: Business = Depends(get_business),
               db: Session = Depends(get_db)):
    stmt = select(InstallmentPlan).where(InstallmentPlan.business_id == business.id)
    if invoice_id:
        stmt = stmt.where(InstallmentPlan.invoice_id == invoice_id)
    plans = db.scalars(stmt.order_by(InstallmentPlan.created_at.desc())).all()
    out = []
    for p in plans:
        inv = db.get(Invoice, p.invoice_id)
        out.append(orchestrator.serialize_plan(p) | {
            "invoice_number": inv.invoice_number if inv else None,
            "buyer": inv.buyer.name if inv else None,
            "buyer_id": inv.buyer_id if inv else None,
        })
    return out


@router.post("/partial-payments/propose")
def propose_partial(body: PartialProposalRequest, business: Business = Depends(get_business),
                    db: Session = Depends(get_db)):
    inv = get_owned(db, Invoice, body.invoice_id, business, "Invoice")
    try:
        return orchestrator.propose_partial(db, business, inv, body.buyer_request, body.requested_installments,
                                            body.start_date, body.use_memory)
    except FinanceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc


@router.post("/partial-payments/approve", status_code=201)
def approve_plan(body: PlanApproveRequest, business: Business = Depends(get_business),
                 db: Session = Depends(get_db)):
    inv = get_owned(db, Invoice, body.invoice_id, business, "Invoice")
    try:
        return orchestrator.approve_plan(db, business, inv, [s.model_dump() for s in body.schedule],
                                         body.agreement_draft, body.rationale, body.memory_context)
    except FinanceError as exc:
        db.rollback()
        raise HTTPException(exc.status_code, str(exc)) from exc


@router.post("/installments/{inst_id}/status")
def update_installment(inst_id: int, body: InstallmentUpdate, business: Business = Depends(get_business),
                       db: Session = Depends(get_db)):
    inst = db.get(Installment, inst_id)
    if inst is None or inst.plan.business_id != business.id:
        raise HTTPException(404, "Installment not found")
    try:
        return orchestrator.update_installment(db, business, inst, body.status, body.reference, body.provenance)
    except FinanceError as exc:
        db.rollback()
        raise HTTPException(exc.status_code, str(exc)) from exc


# ------------------------------------------------------------------ Workflow 3: Disputes
@router.get("/disputes")
def list_disputes(business: Business = Depends(get_business), db: Session = Depends(get_db)):
    rows = db.scalars(select(Dispute).where(Dispute.business_id == business.id)
                      .order_by(Dispute.created_at.desc())).all()
    out = []
    for d in rows:
        inv = db.get(Invoice, d.invoice_id)
        out.append(orchestrator.serialize_dispute(d) | {
            "invoice_number": inv.invoice_number if inv else None,
            "buyer": inv.buyer.name if inv else None,
        })
    return out


@router.post("/disputes", status_code=201)
def create_dispute(body: DisputeCreate, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    inv = get_owned(db, Invoice, body.invoice_id, business, "Invoice")
    d = Dispute(business_id=business.id, invoice_id=inv.id, buyer_id=inv.buyer_id,
                description=body.description.strip(), available_evidence=body.available_evidence)
    db.add(d)
    db.flush()
    refresh_invoice_status(db, inv)
    db.commit()
    return orchestrator.serialize_dispute(d)


@router.post("/disputes/{dispute_id}/analyze")
def analyze_dispute(dispute_id: int, body: DisputeAnalyzeRequest, business: Business = Depends(get_business),
                    db: Session = Depends(get_db)):
    d = get_owned(db, Dispute, dispute_id, business, "Dispute")
    return orchestrator.analyze_dispute(db, business, d, use_memory=body.use_memory)


@router.post("/disputes/{dispute_id}/approve")
def approve_dispute(dispute_id: int, body: DisputeApprove, business: Business = Depends(get_business),
                    db: Session = Depends(get_db)):
    d = get_owned(db, Dispute, dispute_id, business, "Dispute")
    try:
        return orchestrator.approve_dispute_response(db, business, d, body.response)
    except FinanceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc


@router.post("/disputes/{dispute_id}/resolve")
def resolve_dispute(dispute_id: int, body: DisputeResolve, business: Business = Depends(get_business),
                    db: Session = Depends(get_db)):
    d = get_owned(db, Dispute, dispute_id, business, "Dispute")
    try:
        return orchestrator.resolve_dispute(db, business, d, body.resolution, body.outcome_status, body.provenance)
    except FinanceError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc


# ------------------------------------------------------------------ Workflow 4: Cash-Flow Protection
@router.post("/cashflow/project")
def cashflow_project(body: CashflowRequest, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    req_cents = to_cents(body.cash_requirement) if body.cash_requirement is not None else business.monthly_cash_requirement_cents
    assumptions = {
        "horizon_days": body.horizon_days,
        "default_delay_days_no_history": body.default_delay_days_no_history,
        "probability_by_risk": {"low": body.probability_low, "medium": body.probability_medium,
                                "high": body.probability_high},
    }
    return project(db, business, req_cents, assumptions)


# ------------------------------------------------------------------ Intent Routing & Real-Time Coach
@router.post("/orchestrator/route")
def route_intent(body: IntentRequest, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    return orchestrator.route_intent(db, business, body.text)


@router.post("/negotiations/coach")
def negotiation_coach(body: CoachRequest, business: Business = Depends(get_business),
                      db: Session = Depends(get_db)):
    return coach_agent.coach_turn(
        db, business, buyer_id=body.buyer_id, invoice_id=body.invoice_id,
        session_id=body.session_id, message=body.message, history=[h.model_dump() for h in body.history],
        fast_mode=body.fast_mode,
    )


@router.post("/negotiations/coach/warm/{buyer_id}")
def negotiation_coach_warm(buyer_id: int, business: Business = Depends(get_business),
                           db: Session = Depends(get_db)):
    from ..models import Buyer
    buyer = get_owned(db, Buyer, buyer_id, business, "Buyer")
    return coach_agent.warm_buyer_cache(db, business, buyer)


@router.post("/negotiations/coach/stream")
def negotiation_coach_stream(body: CoachRequest, business: Business = Depends(get_business),
                             db: Session = Depends(get_db)):
    gen = coach_agent.coach_stream(
        db, business, buyer_id=body.buyer_id, invoice_id=body.invoice_id,
        session_id=body.session_id, message=body.message, history=[h.model_dump() for h in body.history],
    )
    return StreamingResponse(gen, media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/negotiations/coach/listen")
async def negotiation_coach_listen(
    audio: UploadFile = File(...),
    buyer_id: int | None = Form(default=None),
    session_id: str | None = Form(default=None),
    history_json: str | None = Form(default=None),
    speaker: str = Form(default="client"),
    business: Business = Depends(get_business),
    db: Session = Depends(get_db),
):
    import json
    import re
    raw = await audio.read()
    if len(raw) < 1200:
        return {"transcript": "", "skipped": True}
    try:
        transcript = get_llm().transcribe_audio(raw, audio.filename or "meet.webm", audio.content_type or "audio/webm")
    except LLMError as exc:
        raise HTTPException(502, str(exc)) from exc
    cleaned = re.sub(r"[^a-zA-Z0-9\s]", "", transcript or "").strip().lower()
    noise_phrases = {"thanks for watching", "thank you for watching", "subscribe", "subtitles by", "amara org", "you"}
    if not cleaned or len(cleaned) < 2 or cleaned in noise_phrases:
        return {"transcript": "", "skipped": True}
    if speaker.lower() in ("me", "owner", "you"):
        return {"transcript": transcript, "speaker": "me", "context_only": True}
    hist = []
    if history_json:
        try:
            hist = json.loads(history_json)
        except json.JSONDecodeError:
            hist = []

    def _stream():
        yield f"data: {json.dumps({'type': 'transcript', 'text': transcript})}\n\n"
        yield from coach_agent.coach_stream(
            db, business, buyer_id=buyer_id, invoice_id=None, session_id=session_id,
            message=f"[Client on Google Meet]: {transcript}", history=hist,
        )

    return StreamingResponse(_stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/negotiations/coach/sessions")
def negotiation_coach_sessions(business: Business = Depends(get_business), db: Session = Depends(get_db)):
    return coach_agent.list_coach_sessions(db, business)
