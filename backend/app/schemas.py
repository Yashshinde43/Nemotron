"""Request schemas (validated input). Responses are plain dicts produced by serializers."""
from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

Provenance = Literal["verified", "user_reported", "simulated"]


class BuyerCreate(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    contact_name: str | None = None
    email: str | None = None
    phone: str | None = None
    industry: str | None = None
    preferred_channel: Literal["email", "whatsapp", "phone"] = "email"
    payment_terms_days: int = Field(default=30, ge=0, le=180)


class InvoiceCreate(BaseModel):
    invoice_number: str = Field(min_length=1, max_length=60)
    buyer_id: int | None = None
    buyer_name: str | None = Field(default=None, description="Used to identify or create the buyer if buyer_id absent")
    amount: float = Field(gt=0, le=1_000_000_000, description="Invoice amount in rupees")
    issue_date: date
    due_date: date
    description: str | None = None

    @field_validator("amount")
    @classmethod
    def two_decimals(cls, v: float) -> float:
        if round(v, 2) != v:
            raise ValueError("Amount can have at most 2 decimal places")
        return v

    @model_validator(mode="after")
    def check(self):
        if self.due_date < self.issue_date:
            raise ValueError("Due date cannot be before issue date")
        if not self.buyer_id and not (self.buyer_name and self.buyer_name.strip()):
            raise ValueError("Provide buyer_id or buyer_name")
        return self


class PaymentCreate(BaseModel):
    amount: float = Field(gt=0)
    paid_on: date
    reference: str = Field(min_length=1, max_length=120)
    method: Literal["bank_transfer", "upi", "cheque", "cash", "other"] = "bank_transfer"
    provenance: Provenance = "user_reported"
    notes: str | None = None


class NegotiationRequest(BaseModel):
    invoice_id: int
    use_memory: bool = True
    reflect: bool = True


class ApproveRequest(BaseModel):
    final_message: str = Field(min_length=1)
    channel: Literal["email", "whatsapp", "phone"]


class OutcomeRequest(BaseModel):
    outcome: Literal["paid_in_full", "partial_payment", "promised_payment", "extension_agreed", "ignored", "refused",
                     "disputed"]
    notes: str | None = None
    provenance: Provenance = "user_reported"
    payment_amount: float | None = Field(default=None, gt=0)
    payment_reference: str | None = None
    promised_date: date | None = None


class PartialProposalRequest(BaseModel):
    invoice_id: int
    buyer_request: str | None = None
    requested_installments: int | None = Field(default=None, ge=1, le=12)
    start_date: date | None = None
    use_memory: bool = True


class ScheduleItem(BaseModel):
    due_date: str
    amount: float = Field(gt=0)


class PlanApproveRequest(BaseModel):
    invoice_id: int
    schedule: list[ScheduleItem] = Field(min_length=1, max_length=12)
    agreement_draft: str
    rationale: str | None = None
    memory_context: dict | None = None


class InstallmentUpdate(BaseModel):
    status: Literal["paid", "missed"]
    reference: str | None = None
    provenance: Provenance = "user_reported"


class DisputeCreate(BaseModel):
    invoice_id: int
    description: str = Field(min_length=5)
    available_evidence: list[str] = Field(default_factory=list)


class DisputeAnalyzeRequest(BaseModel):
    use_memory: bool = True


class DisputeApprove(BaseModel):
    response: str = Field(min_length=1)


class DisputeResolve(BaseModel):
    resolution: str = Field(min_length=3)
    outcome_status: Literal["resolved", "rejected"] = "resolved"
    provenance: Provenance = "user_reported"


class CashflowRequest(BaseModel):
    cash_requirement: float | None = Field(default=None, ge=0)
    horizon_days: int = Field(default=30, ge=7, le=120)
    default_delay_days_no_history: int = Field(default=15, ge=0, le=120)
    probability_low: float = Field(default=0.9, ge=0, le=1)
    probability_medium: float = Field(default=0.65, ge=0, le=1)
    probability_high: float = Field(default=0.35, ge=0, le=1)


class IntentRequest(BaseModel):
    text: str = Field(min_length=2, max_length=500)


class MemoryNote(BaseModel):
    buyer_id: int
    invoice_id: int | None = None
    content: str = Field(min_length=5, max_length=4000)
    event_type: Literal["note", "communication_preference", "payment_behaviour", "negotiation_outcome",
                        "dispute_outcome"] = "note"
    provenance: Provenance = "user_reported"


class MemoryQuery(BaseModel):
    buyer_id: int
    query: str = Field(min_length=3, max_length=500)


class CoachTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class CoachRequest(BaseModel):
    buyer_id: int | None = None
    invoice_id: int | None = None
    session_id: str | None = None
    message: str = Field(min_length=2, max_length=2000)
    history: list[CoachTurn] = Field(default_factory=list)
    fast_mode: bool = True
