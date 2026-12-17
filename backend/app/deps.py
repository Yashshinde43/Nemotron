"""Tenant resolution. Each request carries X-PayWise-Key; every query is scoped to that business."""
from __future__ import annotations

from typing import TypeVar

from fastapi import Depends, Header, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .models import Business

M = TypeVar("M")


def get_business(x_paywise_key: str | None = Header(default=None), db: Session = Depends(get_db)) -> Business:
    if not x_paywise_key:
        raise HTTPException(401, "Missing X-PayWise-Key header")
    biz = db.scalar(select(Business).where(Business.api_key == x_paywise_key))
    if not biz:
        raise HTTPException(401, "Invalid business key")
    return biz


def get_owned(db: Session, model: type[M], obj_id: int, business: Business, label: str | None = None) -> M:
    """Fetch an entity only if it belongs to the caller's business (404 otherwise, to avoid leaking existence)."""
    obj = db.get(model, obj_id)
    if obj is None or getattr(obj, "business_id", None) != business.id:
        raise HTTPException(404, f"{label or model.__name__} not found")
    return obj
