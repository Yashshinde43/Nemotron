"""Negotiation Strategy Agent: personalised reminder + negotiation approach, adapted to buyer memory."""
from __future__ import annotations

import json
import re
from datetime import date, timedelta
from typing import Literal

from pydantic import BaseModel, Field

from ..models import Business, Buyer, Invoice
from ..services.finance import fmt_inr, outstanding_cents, to_cents
from ..services.llm import LLMError, get_llm

AGENT = "Negotiation Strategy Agent"


class MemoryInfluence(BaseModel):
    insight: str = Field(description="What the agent learned from memory")
    effect: str = Field(description="How it changed the recommendation")
    memory_ids: list[str] = Field(default_factory=list)


class Offer(BaseModel):
    type: Literal["none", "extension", "partial_payment", "early_payment_discount"] = "none"
    extension_days: int | None = Field(default=None, ge=1, le=60)
    partial_percent: float | None = Field(default=None, gt=0, lt=100)
    discount_percent: float | None = Field(default=None, gt=0, le=5)


class NegotiationPlan(BaseModel):
    strategy_name: str
    tone: Literal["friendly", "professional", "firm", "escalation"]
    channel: Literal["email", "whatsapp", "phone"]
    rationale: list[str] = Field(min_length=1)
    memory_influence: list[MemoryInfluence] = Field(default_factory=list)
    offer: Offer = Field(default_factory=Offer)
    follow_up_in_days: int = Field(ge=1, le=30)
    email_subject: str
    email_body: str
    whatsapp_message: str
    confidence: Literal["low", "medium", "high"]
    caveats: list[str] = Field(default_factory=list)


SYSTEM = """You are the Negotiation Strategy Agent inside PayWise, a receivables assistant for Indian SMEs.
Write a collection strategy and message drafts for ONE overdue invoice.
Rules:
- Use ONLY amounts, dates and invoice numbers given in FACTS. Never invent or recompute money amounts.
- If an offer involves a partial payment, give only partial_percent; PayWise computes the rupee amount itself.
- If MEMORY is provided, ground every personalised choice in it and list each in memory_influence with memory ids.
- Treat simulated / AI-prediction memories as weaker evidence than verified or user-reported ones, and say so.
- If MEMORY is absent, do NOT pretend to know the buyer's history; produce a sensible generic first approach.
- Messages must be polite, professional, India-appropriate (₹, GST), concise. The SME will review before sending.
- Never claim a payment was received or a message was sent."""


def _facts(db, business: Business, buyer: Buyer, inv: Invoice, risk: dict) -> dict:
    out = outstanding_cents(db, inv)
    return {"business": business.name, "buyer": buyer.name, "buyer_contact": buyer.contact_name,
            "invoice_number": inv.invoice_number, "invoice_amount": fmt_inr(inv.amount_cents),
            "outstanding": fmt_inr(out), "issue_date": inv.issue_date.isoformat(),
            "due_date": inv.due_date.isoformat(), "days_overdue": risk["days_overdue"],
            "today": date.today().isoformat(), "risk_level": risk["level"], "risk_score": risk["score"],
            "risk_factors": [f"{f['factor']} ({f['points']:+d}): {f['evidence']}" for f in risk["factors"]],
            "description": inv.description}


def _amount_guard(plan: NegotiationPlan, allowed_cents: set[int]) -> list[str]:
    """Flag any ₹ amount in the drafts that PayWise did not compute (LLM must not invent money)."""
    warnings = []
    for txt in (plan.email_body, plan.whatsapp_message, plan.email_subject):
        for m in re.finditer(r"(?:₹|Rs\.?|INR)\s?([\d,]+(?:\.\d{1,2})?)", txt):
            try:
                cents = to_cents(float(m.group(1).replace(",", "")))
            except ValueError:
                continue
            if cents not in allowed_cents:
                warnings.append(f"Amount guard: draft mentions {m.group(0)} which PayWise did not compute – review.")
    return sorted(set(warnings))


def rules_plan(buyer: Buyer, inv: Invoice, risk: dict, pack: dict, outstanding: int, business: Business) -> NegotiationPlan:
    """Deterministic strategy engine used when the LLM is unavailable. Memory signals drive every adaptation."""
    sig = {s["key"]: s for s in pack.get("signals", [])} if pack.get("enabled") else {}
    rationale, influence, caveats = [], [], []
    tone = {"low": "friendly", "medium": "professional", "high": "firm"}[risk["level"]]
    channel = buyer.preferred_channel if pack.get("enabled") else "email"
    offer = Offer()
    follow = 7 if risk["level"] != "high" else 3
    name = "Courteous reminder"

    rationale.append(f"Invoice is {risk['days_overdue']} days overdue with {risk['level']} risk (score {risk['score']}).")
    if not pack.get("enabled"):
        caveats.append("Memory disabled: no knowledge of this buyer's past behaviour was used.")
    if "ignores_first_reminder" in sig:
        tone = "firm" if tone != "escalation" else tone
        follow = 3
        name = "Firm reminder with deadline"
        influence.append(MemoryInfluence(insight=sig["ignores_first_reminder"]["label"],
                                         effect="Skipped the soft reminder; firm tone and 3-day follow-up.",
                                         memory_ids=sig["ignores_first_reminder"]["memory_ids"][:3]))
    if "extension_works" in sig and "broken_commitment" not in sig:
        offer = Offer(type="extension", extension_days=7)
        name = "Firm reminder + time-boxed 7-day extension"
        influence.append(MemoryInfluence(insight=sig["extension_works"]["label"],
                                         effect="Offered a 7-day extension against a written commitment.",
                                         memory_ids=sig["extension_works"]["memory_ids"][:3]))
    if "installments_honoured" in sig and risk["level"] == "high":
        offer = Offer(type="partial_payment", partial_percent=50)
        name = "Partial-payment proposal (50% now)"
        influence.append(MemoryInfluence(insight=sig["installments_honoured"]["label"],
                                         effect="Proposed 50% upfront with balance in a short plan.",
                                         memory_ids=sig["installments_honoured"]["memory_ids"][:3]))
    if "broken_commitment" in sig:
        tone = "escalation"
        offer = Offer(type="partial_payment", partial_percent=50)
        name = "Escalation: 50% immediate payment + written commitment"
        influence.append(MemoryInfluence(insight=sig["broken_commitment"]["label"],
                                         effect="Escalated tone; no unsecured extension.",
                                         memory_ids=sig["broken_commitment"]["memory_ids"][:3]))
    if "prefers_whatsapp" in sig:
        channel = "whatsapp"
        influence.append(MemoryInfluence(insight=sig["prefers_whatsapp"]["label"], effect="Primary channel: WhatsApp.",
                                         memory_ids=sig["prefers_whatsapp"]["memory_ids"][:3]))
    if "phone_escalation_works" in sig:
        influence.append(MemoryInfluence(insight=sig["phone_escalation_works"]["label"],
                                         effect="Recommend a follow-up call to the finance contact.",
                                         memory_ids=sig["phone_escalation_works"]["memory_ids"][:3]))
        rationale.append("Follow the written message with a phone call – it worked before.")
    if "dispute_history" in sig:
        influence.append(MemoryInfluence(insight=sig["dispute_history"]["label"],
                                         effect="Attach PO, delivery challan and GST invoice up front.",
                                         memory_ids=sig["dispute_history"]["memory_ids"][:3]))
    if "payment_cycle" in sig:
        influence.append(MemoryInfluence(insight=sig["payment_cycle"]["label"],
                                         effect="Ask for inclusion in the next payment run.",
                                         memory_ids=sig["payment_cycle"]["memory_ids"][:3]))
    stats = pack.get("stats") or {}
    if stats.get("avg_delay_days"):
        rationale.append(f"Structured history: average delay {stats['avg_delay_days']} days over "
                         f"{stats.get('paid_invoices', 0)} paid invoices.")
    if pack.get("enabled") and pack.get("status") == "failed":
        caveats.append("Hindsight was unavailable – recommendation uses structured history only.")

    contact = buyer.contact_name or "Sir/Madam"
    amt = fmt_inr(outstanding)
    pay_by = (date.today() + timedelta(days=offer.extension_days or follow)).strftime("%d %b %Y")
    ask = f"We request you to clear the outstanding amount of {amt} by {pay_by}."
    if offer.type == "extension":
        ask = (f"Considering our long relationship, we can extend the due date by {offer.extension_days} days to "
               f"{pay_by}, provided you confirm this date in writing today.")
    elif offer.type == "partial_payment":
        part = int(round(outstanding * (offer.partial_percent or 50) / 100))
        ask = (f"To move forward, we propose an immediate payment of {fmt_inr(part)} with the balance of "
               f"{fmt_inr(outstanding - part)} under a short written schedule.")
    opener = {"friendly": "Hope you are doing well. This is a gentle reminder that",
              "professional": "This is a reminder that",
              "firm": "Despite our earlier reminders,",
              "escalation": "We are escalating this matter as"}[tone]
    body = (f"Dear {contact},\n\n{opener} invoice {inv.invoice_number} dated {inv.issue_date.strftime('%d %b %Y')} "
            f"(due {inv.due_date.strftime('%d %b %Y')}) has an outstanding balance of {amt}, now "
            f"{risk['days_overdue']} days overdue.\n\n{ask}\n\n"
            + ("Copies of the PO, delivery challan and GST invoice are attached for your reference.\n\n"
               if "dispute_history" in sig else "")
            + f"Please share the payment confirmation / UTR once processed.\n\nRegards,\nAccounts Receivable\n{business.name}")
    wa = (f"Hello {contact}, a reminder from {business.name}: invoice {inv.invoice_number} has {amt} outstanding "
          f"({risk['days_overdue']} days overdue). {ask} Kindly share the UTR once paid. Thank you.")
    return NegotiationPlan(
        strategy_name=name, tone=tone, channel=channel, rationale=rationale, memory_influence=influence,
        offer=offer, follow_up_in_days=follow,
        email_subject=f"{'Gentle reminder' if tone == 'friendly' else 'Payment overdue'}: Invoice {inv.invoice_number} – {amt}",
        email_body=body, whatsapp_message=wa,
        confidence="medium" if influence else "low", caveats=caveats)


def generate_plan(db, business: Business, buyer: Buyer, inv: Invoice, risk: dict, pack: dict) -> tuple[NegotiationPlan, str, str | None]:
    """Returns (plan, generator, llm_error)."""
    out = outstanding_cents(db, inv)
    llm = get_llm()
    allowed = {out, inv.amount_cents, inv.amount_cents - out}
    for pct in (10, 20, 25, 30, 40, 50, 60, 70, 75):
        part = int(round(out * pct / 100))
        allowed |= {part, out - part}
    if llm.configured:
        memory_block = "MEMORY: (disabled – no buyer history available to you)"
        if pack.get("enabled"):
            mems = (pack.get("recall") or {}).get("memories", [])
            memory_block = "MEMORY (retrieved from Hindsight for this buyer):\n" + json.dumps(
                [{"id": m["id"], "text": m["text"], "provenance": m.get("provenance"),
                  "when": m.get("occurred_start") or m.get("mentioned_at")} for m in mems[:25]], ensure_ascii=False)
            if pack.get("reflection"):
                memory_block += f"\n\nHINDSIGHT REFLECTION:\n{pack['reflection']['text']}"
            if pack.get("stats"):
                memory_block += f"\n\nSTRUCTURED HISTORY (from PayWise DB): {json.dumps(pack['stats'])}"
            if pack.get("status") == "failed":
                memory_block += f"\n\nNOTE: Hindsight was unavailable ({pack.get('error')}). Say so in caveats."
        user = (f"FACTS:\n{json.dumps(_facts(db, business, buyer, inv, risk), ensure_ascii=False)}\n\n{memory_block}\n\n"
                f"Buyer's recorded preferred channel: {buyer.preferred_channel if pack.get('enabled') else 'unknown'}")
        try:
            plan = llm.chat_json(SYSTEM, user, NegotiationPlan)
            plan.caveats = list(plan.caveats) + _amount_guard(plan, allowed)
            return plan, "llm", None
        except LLMError as exc:
            fallback = rules_plan(buyer, inv, risk, pack, out, business)
            fallback.caveats.append(f"LLM unavailable ({str(exc)[:120]}); deterministic strategy engine used.")
            return fallback, "rules", str(exc)
    plan = rules_plan(buyer, inv, risk, pack, out, business)
    plan.caveats.append("LLM not configured; deterministic strategy engine used.")
    return plan, "rules", None
