"""Buyer Intelligence Agent: identifies the buyer and assembles evidence from Hindsight + structured history."""
from __future__ import annotations

import re

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import Business, Buyer, Invoice
from ..services.finance import BuyerStats, buyer_stats
from ..services.memory import MemoryUnavailable, get_memory
from .common import AgentTrace, log_activity

AGENT = "Buyer Intelligence Agent"

# Transparent keyword rules that turn recalled memory text into behavioural signals. Each signal keeps the
# memory id + snippet it came from so the UI can show exactly which experience caused which adjustment.
SIGNAL_RULES = [
    {"key": "ignores_first_reminder", "label": "Ignores first reminders",
     "all": [r"ignor|no response|did not respond|unanswered"], "any": [r"remind"], "risk_points": 5,
     "effect": "Skip the soft first reminder; open firm and set a short follow-up."},
    {"key": "extension_works", "label": "Responds to short negotiated extensions",
     "all": [r"extension"], "any": [r"agreed|accepted|honou?red|paid|kept"], "risk_points": -5,
     "effect": "Offer a short, time-boxed extension in exchange for a firm commitment date."},
    {"key": "installments_honoured", "label": "Honoured previous installment plan",
     "all": [r"install|partial"], "any": [r"honou?red|completed|paid on time|cleared|kept"], "risk_points": -5,
     "effect": "A structured partial-payment plan is a credible option."},
    {"key": "broken_commitment", "label": "Broke a previous payment commitment",
     "all": [r"missed|defaulted|broke|bounced|failed to pay|did not pay"], "any": [r"."], "risk_points": 10,
     "effect": "Demand a larger upfront payment and written confirmation."},
    {"key": "dispute_history", "label": "History of invoice disputes",
     "all": [r"disput"], "any": [r"."], "risk_points": 5,
     "effect": "Attach PO, delivery proof and GST invoice proactively to pre-empt disputes."},
    {"key": "prefers_whatsapp", "label": "Responsive on WhatsApp",
     "all": [r"whatsapp"], "any": [r"respond|repl|prefer|quick|faster"], "risk_points": 0,
     "effect": "Use WhatsApp as the primary channel."},
    {"key": "phone_escalation_works", "label": "Phone call / escalation got results",
     "all": [r"call|phone|escalat"], "any": [r"paid|commit|agreed|result|released|cleared"], "risk_points": 0,
     "effect": "Follow the written message with a call to the finance contact."},
    {"key": "payment_cycle", "label": "Pays in a fixed payment run",
     "all": [r"month[- ]end|payment run|payment cycle|batch|last week of the month|first week"], "any": [r"."],
     "risk_points": 0, "effect": "Time the reminder before the buyer's payment run."},
]


def extract_signals(memories: list[dict]) -> list[dict]:
    found: dict[str, dict] = {}
    for m in memories:
        text = (m.get("text") or "").lower()
        for rule in SIGNAL_RULES:
            if all(re.search(p, text) for p in rule["all"]) and any(re.search(p, text) for p in rule["any"]):
                sig = found.setdefault(rule["key"], {
                    "key": rule["key"], "label": rule["label"], "risk_points": rule["risk_points"],
                    "effect": rule["effect"], "evidence": "", "memory_ids": [], "provenances": []})
                sig["memory_ids"].append(m.get("id"))
                if m.get("provenance"):
                    sig["provenances"].append(m["provenance"])
                if not sig["evidence"]:
                    sig["evidence"] = (m.get("text") or "")[:240]
    return list(found.values())


def find_buyer(db: Session, business: Business, name: str) -> Buyer | None:
    """Buyer identification: exact (case-insensitive) match, then prefix/contains match within this business."""
    name = name.strip()
    b = db.scalar(select(Buyer).where(Buyer.business_id == business.id, func.lower(Buyer.name) == name.lower()))
    if b:
        return b
    return db.scalar(select(Buyer).where(Buyer.business_id == business.id,
                                         func.lower(Buyer.name).contains(name.lower())))


def gather_buyer_context(db: Session, business: Business, buyer: Buyer, invoice: Invoice | None, *,
                         use_memory: bool, purpose: str, trace: AgentTrace, reflect: bool = True) -> dict:
    """Returns the memory pack used by downstream agents."""
    pack: dict = {"enabled": use_memory, "status": "disabled", "error": None, "recall": None,
                  "reflection": None, "signals": [], "stats": None}
    if not use_memory:
        with trace.step(AGENT, "identify buyer (memory disabled)") as s:
            s["summary"] = f"Identified {buyer.name}. Memory disabled – agent sees only the current invoice."
        return pack

    with trace.step(AGENT, "structured payment history") as s:
        stats: BuyerStats = buyer_stats(db, buyer, exclude_invoice_id=invoice.id if invoice else None)
        pack["stats"] = stats.as_dict()
        s["summary"] = (f"{stats.paid_invoices} paid invoices, avg delay "
                        f"{stats.avg_delay_days if stats.avg_delay_days is not None else 'n/a'} days")

    mem = get_memory()
    inv_txt = f" regarding invoice {invoice.invoice_number}" if invoice else ""
    query = (f"{purpose} for buyer {buyer.name}{inv_txt}: past payment delays, reminder responses, negotiated "
             f"extensions, installment plans, disputes, preferred communication channel and actual outcomes")
    try:
        with trace.step(AGENT, "Hindsight recall") as s:
            pack["recall"] = mem.recall(db, business, buyer=buyer, query=query, invoice=invoice)
            s["summary"] = f"Recalled {len(pack['recall']['memories'])} memories for {buyer.name}"
        pack["signals"] = extract_signals(pack["recall"]["memories"])
        if reflect and pack["recall"]["memories"]:
            with trace.step(AGENT, "Hindsight reflect") as s:
                pack["reflection"] = mem.reflect(
                    db, business, buyer=buyer, invoice=invoice,
                    query=(f"Based only on recorded experiences, what payment and negotiation behaviour patterns does "
                           f"{buyer.name} show, and which collection approaches worked or failed? Note which "
                           f"evidence is verified, user-reported, simulated or an unverified prediction. Be concise."))
                s["summary"] = "Synthesised behavioural insight from past experiences"
        pack["status"] = "ok"
    except MemoryUnavailable as exc:
        pack["status"] = "failed"
        pack["error"] = str(exc)
    log_activity(db, business, AGENT, "buyer_context",
                 (f"Retrieved {len(pack['recall']['memories'])} Hindsight memories for {buyer.name}"
                  if pack["status"] == "ok" else f"Hindsight unavailable for {buyer.name}: {pack['error']}"),
                 buyer=buyer, invoice=invoice,
                 details={"signals": [s["label"] for s in pack["signals"]], "status": pack["status"]})
    return pack
