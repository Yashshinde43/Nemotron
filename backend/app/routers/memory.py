"""Hindsight Memory Inspector endpoints."""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import get_business, get_owned
from ..models import Business, Buyer, Invoice, MemoryEvent
from ..schemas import MemoryNote, MemoryQuery
from ..services.memory import MemoryUnavailable, get_memory

router = APIRouter(prefix="/api/memory")


@router.get("/status")
def memory_status(business: Business = Depends(get_business)):
    mem = get_memory()
    st = mem.status()
    st["bank_id"] = mem.bank_id(business)
    return st


@router.get("/events")
def list_events(buyer_id: int | None = None, operation: str | None = None, limit: int = 80,
                business: Business = Depends(get_business), db: Session = Depends(get_db)):
    stmt = select(MemoryEvent).where(MemoryEvent.business_id == business.id)
    if buyer_id:
        stmt = stmt.where(MemoryEvent.buyer_id == buyer_id)
    if operation:
        stmt = stmt.where(MemoryEvent.operation == operation)
    rows = db.scalars(stmt.order_by(MemoryEvent.created_at.desc()).limit(min(limit, 200))).all()
    buyers = {b.id: b.name for b in db.scalars(select(Buyer).where(Buyer.business_id == business.id)).all()}
    return [{
        "id": e.id, "buyer_id": e.buyer_id, "buyer": buyers.get(e.buyer_id) if e.buyer_id else None,
        "invoice_id": e.invoice_id, "operation": e.operation, "bank_id": e.bank_id,
        "event_type": e.event_type, "provenance": e.provenance, "query_or_content": e.query_or_content,
        "tags": e.tags, "status": e.status, "error": e.error, "result": e.result,
        "latency_ms": e.latency_ms, "created_at": e.created_at.isoformat(),
    } for e in rows]


@router.post("/recall")
def recall_memories(body: MemoryQuery, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    buyer = get_owned(db, Buyer, body.buyer_id, business, "Buyer")
    try:
        res = get_memory().recall(db, business, buyer=buyer, query=body.query)
        db.commit()
        return res
    except MemoryUnavailable as exc:
        db.commit()
        raise HTTPException(503, str(exc)) from exc


@router.post("/reflect")
def reflect_memories(body: MemoryQuery, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    buyer = get_owned(db, Buyer, body.buyer_id, business, "Buyer")
    try:
        res = get_memory().reflect(db, business, buyer=buyer, query=body.query)
        db.commit()
        return res
    except MemoryUnavailable as exc:
        db.commit()
        raise HTTPException(503, str(exc)) from exc


@router.post("/retain", status_code=201)
def retain_note(body: MemoryNote, business: Business = Depends(get_business), db: Session = Depends(get_db)):
    buyer = get_owned(db, Buyer, body.buyer_id, business, "Buyer")
    inv = get_owned(db, Invoice, body.invoice_id, business, "Invoice") if body.invoice_id else None
    try:
        ev = get_memory().retain(db, business, buyer=buyer, invoice=inv, content=body.content,
                                 event_type=body.event_type, provenance=body.provenance, occurred_at=date.today())
        db.commit()
        return {"id": ev.id, "bank_id": ev.bank_id, "tags": ev.tags, "status": ev.status}
    except MemoryUnavailable as exc:
        db.commit()
        raise HTTPException(503, str(exc)) from exc
