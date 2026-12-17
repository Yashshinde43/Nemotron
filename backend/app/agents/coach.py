"""Real-time Negotiation Coach: conversational agent grounded in Hindsight memories & SME documents."""
from __future__ import annotations

from datetime import date
import json
import logging
import re
import threading
import time
import uuid

log = logging.getLogger(__name__)

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import SessionLocal
from ..models import Business, Buyer, Dispute, InstallmentPlan, Invoice, MemoryEvent
from ..services.finance import buyer_stats, days_overdue, fmt_inr, from_cents, outstanding_cents
from ..services.llm import LLMError, get_llm
from ..services.memory import MemoryUnavailable, get_memory
from .buyer_intel import gather_buyer_context
from .common import AgentTrace, log_activity

AGENT = "Real-Time Negotiation Coach"

# Short-lived in-memory cache of Hindsight recall + structured docs per (business_id, buyer_id)
# so live Google Meet turns respond in <1s instead of repeating recall+reflect every sentence.
_CTX_CACHE: dict[tuple[int, int], tuple[float, dict]] = {}
_CACHE_TTL_SEC = 300.0


class CoachReply(BaseModel):
    reply: str = Field(description="Direct, actionable real-time coaching advice for the SME owner")
    suggested_response: str | None = Field(
        default=None,
        description="Ready-to-use talking points or message the SME can say/send right now",
    )
    tactics: list[str] = Field(default_factory=list, description="2-4 concrete tactics grounded in buyer history")
    warnings: list[str] = Field(default_factory=list, description="Risks or pitfalls to watch out for")
    reasoning: str = Field(description="Why this advice was given based on Hindsight memories and documents")


SYSTEM = """You are PayWise's Real-Time Negotiation Coach helping an Indian SME owner during a live negotiation (call, WhatsApp, or email) with a buyer.
Rules:
- Ground every recommendation in the buyer's HINDSIGHT_MEMORIES and STRUCTURED_DOCUMENTS provided.
- Use ONLY exact rupee amounts and invoice numbers from STRUCTURED_DOCUMENTS. Never invent amounts.
- Be concise, practical, and tactical — the user may be on a live phone call right now.
- Distinguish verified payments, user-reported events, and simulated demo events when citing evidence.
- In `reasoning`, explicitly cite which memories and documents drove your advice."""


def _identify_buyer_from_text(db: Session, business: Business, text: str) -> Buyer | None:
    t = text.lower()
    for b in db.scalars(select(Buyer).where(Buyer.business_id == business.id)).all():
        first = b.name.lower().split()[0]
        if b.name.lower() in t or (len(first) > 2 and re.search(rf"\b{re.escape(first)}\b", t)):
            return b
    return None


def _clean_utterance(message: str) -> str:
    return re.sub(r"^\[(?:Client on Google Meet|Buyer on Meet)\]:\s*", "", message.strip(), flags=re.IGNORECASE)


def _live_script_for_utterance(buyer: Buyer, message: str, open_invs: list[dict], disputes: list[dict],
                               history: list[dict] | None = None) -> str:
    """Context-aware, non-repetitive spoken script when LLM is unavailable or rate-limited."""
    raw = _clean_utterance(message)
    t = raw.lower().strip()
    contact = buyer.contact_name or "there"
    top_inv = open_invs[0] if open_invs else None
    inv_num = top_inv["invoice_number"] if top_inv else "your account"
    amt_str = f"₹{top_inv['outstanding']:,.2f}" if top_inv else "the open balance"
    days = top_inv["days_overdue"] if top_inv else 0
    channel = buyer.preferred_channel.upper()

    if "utr" in t or "transaction reference" in t or "reference number" in t:
        return (
            f"UTR stands for Unique Transaction Reference — it's the bank reference number on your NEFT, RTGS, or IMPS "
            f"receipt so we can immediately match your payment against {inv_num}."
        )

    if re.search(r"\b(hi|hello|hey|good morning|good afternoon|good evening|namaste)\b", t) and len(t.split()) <= 6:
        return (
            f"Hi {contact}, great to connect with you! Hope your week is going well — I wanted to quickly check in on "
            f"{inv_num} ({amt_str}) and see how we can wrap it up smoothly."
        )

    if re.search(r"\b(thank you|thanks|appreciate|welcome|cheers)\b", t) and len(t.split()) <= 8:
        return (
            f"You're most welcome, {contact}. Whenever it's convenient on your end, what exact date works best for "
            f"clearing {inv_num}?"
        )

    if any(k in t for k in ("paid", "transferred", "sent", "cleared", "processed", "remitted")):
        return (
            f"That's great to hear, {contact}! Could you share the UTR or transfer screenshot on {channel} so I can "
            f"mark {inv_num} as settled right away?"
        )

    if any(k in t for k in ("which invoice", "how much", "amount", "balance", "due date", "resend", "send invoice", "copy")):
        return (
            f"It's {inv_num} for {amt_str}, currently {days} days past due. I can resend the invoice PDF on {channel} "
            f"right now if that helps your accounts team."
        )

    if any(k in t for k in ("quality", "defect", "damage", "shortage", "wrong", "dispute", "issue", "claim")):
        cat = disputes[0]["category"] if disputes else "concern"
        return (
            f"I completely understand wanting that {cat} sorted first, {contact}. Let's review the details on {inv_num} "
            f"together today and release the undisputed portion while we close this out."
        )

    if any(k in t for k in ("tight", "split", "partial", "extend", "extension", "next week", "month", "delay", "time", "friday", "monday")):
        upfront = round(top_inv["outstanding"] * 0.4, 2) if top_inv else 0
        return (
            f"We value our relationship, {contact}. To ease your cash cycle on {inv_num}, let's do ₹{upfront:,.2f} "
            f"(40%) this week and lock the remaining balance on a firm written date."
        )

    if re.search(r"\b(ok|okay|sure|got it|alright|yes|yeah|right)\b", t) and len(t.split()) <= 5:
        return (
            f"Perfect, {contact}. Should we pencil that in for this week's payment run and have you drop the UTR on {channel}?"
        )

    last_assistant = next((h.get("content", "") for h in reversed(history or []) if h.get("role") == "assistant"), "")
    default_line = (
        f"{contact}, regarding {inv_num} ({amt_str}, {days}d overdue), can you confirm when it's scheduled in your "
        f"payment run so we can plan on our side?"
    )
    if last_assistant and inv_num in last_assistant and "payment run" in last_assistant:
        return (
            f"Just to make it easy for your team, {contact} — would a 40% partial transfer this week or a confirmed "
            f"date next week work better for {inv_num}?"
        )
    return default_line


def _rules_coach(buyer: Buyer, message: str, open_invs: list[dict], disputes: list[dict],
                 plans: list[dict], pack: dict, history: list[dict] | None = None) -> CoachReply:
    signals = pack.get("signals") or []
    memories = (pack.get("recall") or {}).get("memories") or []
    reflection = (pack.get("reflection") or {}).get("text")
    stats = pack.get("stats") or {}

    tactics = [s["effect"] for s in signals[:4]]
    warnings = []
    if disputes:
        warnings.append(f"Open dispute on {disputes[0]['invoice_number']} ({disputes[0]['category'] or 'unclassified'}) — share supporting docs before demanding full payment.")
    if any(s["key"] == "broken_commitment" for s in signals):
        warnings.append("Buyer broke a prior commitment — insist on upfront partial payment + written date.")
    if not tactics:
        tactics = [
            f"Lead with {buyer.preferred_channel.upper()} as it is {buyer.name}'s recorded preferred channel.",
            "Ask for a specific payment date and UTR confirmation rather than an open-ended promise.",
        ]

    total_open = sum(i["outstanding"] for i in open_invs)
    top_inv = open_invs[0] if open_invs else None
    inv_line = (
        f"Focus on {top_inv['invoice_number']} (₹{top_inv['outstanding']:,.2f}, {top_inv['days_overdue']}d overdue)"
        if top_inv
        else "All invoices are currently settled"
    )

    reply_parts = [f"Coaching for **{buyer.name}** (Total open: ₹{total_open:,.2f}). {inv_line}."]
    if stats.get("avg_delay_days") is not None:
        reply_parts.append(f"Historically they pay ~{stats['avg_delay_days']} days past due.")
    if reflection:
        reply_parts.append(reflection)
    elif memories:
        reply_parts.append(f"Key recalled context: {memories[0]['text']}")

    script = f"\"{_live_script_for_utterance(buyer, message, open_invs, disputes, history)}\""

    reasoning = (
        f"Used {len(memories)} recalled Hindsight memories, {len(signals)} behavioural signals, "
        f"and {len(open_invs)} open invoice record(s) for {buyer.name}."
    )
    return CoachReply(reply=" ".join(reply_parts), suggested_response=script, tactics=tactics,
                      warnings=warnings, reasoning=reasoning)


def _retain_async(business_id: int, buyer_id: int, invoice_id: int | None, sid: str, turn_no: int,
                  message: str, reply: str, script: str | None, generator: str) -> None:
    def _worker():
        try:
            with SessionLocal() as bg_db:
                biz = bg_db.get(Business, business_id)
                buyer = bg_db.get(Buyer, buyer_id)
                inv = bg_db.get(Invoice, invoice_id) if invoice_id else None
                if not biz or not buyer:
                    return
                get_memory().retain(
                    bg_db, biz, buyer=buyer, invoice=inv,
                    event_type="coaching_session", provenance="user_reported",
                    occurred_at=date.today(),
                    document_id=f"coach-session-{sid}-{turn_no}",
                    content=(f"COACHING SESSION ({sid}) on {date.today().isoformat()}: SME asked \"{message}\". "
                             f"Coach advised: {reply}" + (f" Suggested script: {script}" if script else "")),
                    extra_metadata={"session_id": sid, "generator": generator},
                )
                bg_db.commit()
        except Exception:  # noqa: BLE001
            pass

    threading.Thread(target=_worker, daemon=True).start()


def _buyer_summary_snapshot(db: Session, buyer: Buyer) -> dict:
    open_invs = []
    for i in db.scalars(select(Invoice).where(Invoice.buyer_id == buyer.id).order_by(Invoice.due_date)).all():
        out = outstanding_cents(db, i)
        if out > 0:
            open_invs.append({
                "invoice_number": i.invoice_number,
                "outstanding": from_cents(out),
                "days_overdue": days_overdue(i),
            })
    open_disputes = db.scalars(
        select(Dispute).where(
            Dispute.buyer_id == buyer.id,
            Dispute.status.in_(["open", "analyzed", "response_approved"]),
        )
    ).all()
    stats = buyer_stats(db, buyer).as_dict()
    return {
        "id": buyer.id,
        "name": buyer.name,
        "contact_name": buyer.contact_name,
        "preferred_channel": buyer.preferred_channel,
        "total_open": round(sum(i["outstanding"] for i in open_invs), 2),
        "open_count": len(open_invs),
        "top_invoice": open_invs[0] if open_invs else None,
        "open_disputes_count": len(open_disputes),
        "avg_delay_days": stats.get("avg_delay_days"),
    }


def warm_buyer_cache(db: Session, business: Business, buyer: Buyer) -> dict:
    trace = AgentTrace()
    pack = gather_buyer_context(db, business, buyer, None, use_memory=True, trace=trace, reflect=False,
                                purpose=f"Pre-warming live call context for {buyer.name}")
    _CTX_CACHE[(business.id, buyer.id)] = (time.monotonic(), pack)
    db.commit()
    return {
        "warmed": True,
        "buyer_id": buyer.id,
        "memories": len((pack.get("recall") or {}).get("memories") or []),
        "summary": _buyer_summary_snapshot(db, buyer),
    }


def coach_turn(db: Session, business: Business, *, buyer_id: int | None, invoice_id: int | None,
               session_id: str | None, message: str, history: list[dict], fast_mode: bool = True) -> dict:
    trace = AgentTrace()
    sid = session_id or f"coach-{uuid.uuid4().hex[:10]}"
    inv = db.get(Invoice, invoice_id) if invoice_id else None
    if inv and inv.business_id != business.id:
        inv = None
    buyer = db.get(Buyer, buyer_id) if buyer_id else (inv.buyer if inv else None)
    if buyer and buyer.business_id != business.id:
        buyer = None
    if buyer is None:
        with trace.step(AGENT, "identify buyer") as s:
            buyer = _identify_buyer_from_text(db, business, message)
            s["summary"] = f"Matched {buyer.name}" if buyer else "No buyer matched"

    if buyer is None:
        buyers = db.scalars(select(Buyer).where(Buyer.business_id == business.id).order_by(Buyer.name)).all()
        names = ", ".join(b.name for b in buyers)
        return {
            "session_id": sid,
            "buyer": None,
            "invoice": None,
            "reply": f"Which buyer are you negotiating with? I have records and Hindsight memories for: {names}. Select one above or mention their name in your message.",
            "suggested_response": None,
            "tactics": [],
            "warnings": [],
            "reasoning": "No buyer was selected or matched in the message.",
            "generator": "rules",
            "memory_status": "skipped",
            "session_retained": False,
            "evidence": [],
            "trace": trace.steps,
        }

    # Gather Hindsight memories (use 5-min warm cache in fast_mode to keep live call latency <1s)
    cache_key = (business.id, buyer.id)
    cached = _CTX_CACHE.get(cache_key)
    if fast_mode and cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SEC:
        pack = cached[1]
        with trace.step("Hindsight Memory", "cached recall") as s:
            s["summary"] = f"Using {len((pack.get('recall') or {}).get('memories') or [])} warm Hindsight memories"
    else:
        pack = gather_buyer_context(db, business, buyer, inv, use_memory=True, trace=trace, reflect=not fast_mode,
                                    purpose=f"Real-time negotiation coaching: {message[:180]}")
        _CTX_CACHE[cache_key] = (time.monotonic(), pack)

    all_invs = db.scalars(select(Invoice).where(Invoice.buyer_id == buyer.id).order_by(Invoice.due_date)).all()
    open_invs = []
    for i in all_invs:
        out = outstanding_cents(db, i)
        if out > 0:
            open_invs.append({
                "id": i.id,
                "invoice_number": i.invoice_number,
                "amount": from_cents(i.amount_cents),
                "outstanding": from_cents(out),
                "due_date": i.due_date.isoformat(),
                "days_overdue": days_overdue(i),
                "status": i.status,
                "description": i.description,
            })

    disputes = [
        {"id": d.id, "invoice_number": db.get(Invoice, d.invoice_id).invoice_number,
         "category": d.category, "status": d.status, "description": d.description}
        for d in db.scalars(select(Dispute).where(Dispute.buyer_id == buyer.id,
                                                  Dispute.status.in_(["open", "analyzed", "response_approved"]))).all()
    ]
    plans = [
        {"id": p.id, "invoice_id": p.invoice_id, "total": from_cents(p.total_cents), "status": p.status}
        for p in db.scalars(select(InstallmentPlan).join(Invoice).where(Invoice.buyer_id == buyer.id)).all()
    ]

    docs = {
        "buyer": {"name": buyer.name, "contact": buyer.contact_name, "preferred_channel": buyer.preferred_channel,
                  "terms_days": buyer.payment_terms_days, "industry": buyer.industry},
        "stats": buyer_stats(db, buyer).as_dict(),
        "open_invoices": open_invs,
        "open_disputes": disputes,
        "installment_plans": plans,
    }

    memories = (pack.get("recall") or {}).get("memories") or []
    llm = get_llm()
    generator = "rules"
    llm_err = None
    coach_out: CoachReply | None = None

    if llm.configured:
        mem_limit = 6 if fast_mode else 20
        payload = {
            "USER_MESSAGE": message,
            "CONVERSATION_HISTORY": history[-4:] if fast_mode else history[-6:],
            "STRUCTURED_DOCUMENTS": docs,
            "HINDSIGHT_MEMORIES": [
                {"id": m["id"], "text": m["text"], "provenance": m.get("provenance"),
                 "when": m.get("occurred_start") or m.get("mentioned_at")}
                for m in memories[:mem_limit]
            ],
            "HINDSIGHT_REFLECTION": (pack.get("reflection") or {}).get("text"),
            "BEHAVIOUR_SIGNALS": pack.get("signals") or [],
        }
        try:
            with trace.step(AGENT, "synthesise live coaching") as s:
                coach_out = llm.chat_json(
                    SYSTEM + ("\nKeep reply under 2 sentences and tactics concise for a live call." if fast_mode else ""),
                    json.dumps(payload, ensure_ascii=False), CoachReply,
                    temperature=0.2 if fast_mode else 0.35,
                    max_tokens=320 if fast_mode else None,
                )
                generator = "llm"
                s["summary"] = f"Generated tactical advice using {llm.model}"
        except LLMError as exc:
            llm_err = str(exc)

    if coach_out is None:
        with trace.step(AGENT, "rules-based coaching") as s:
            coach_out = _rules_coach(buyer, message, open_invs, disputes, plans, pack, history=history)
            s["summary"] = "Generated tactical advice from Hindsight signals & ledger"
        if llm_err:
            coach_out.warnings.append(f"LLM unavailable ({llm_err[:100]}); used deterministic coach.")

    # Save this coaching exchange into Hindsight asynchronously so the live call response returns immediately
    _retain_async(business.id, buyer.id, inv.id if inv else None, sid, len(history) // 2 + 1,
                  message, coach_out.reply, coach_out.suggested_response, generator)
    session_retained = True

    evidence = [
        {"source": "Hindsight Memory", "content": m["text"], "provenance": m.get("provenance"),
         "meta": m.get("occurred_start") or m.get("mentioned_at")}
        for m in memories[:8]
    ] + [
        {"source": "Invoice Ledger",
         "content": f"{i['invoice_number']}: {fmt_inr(int(round(i['outstanding'] * 100)))} open ({i['days_overdue']}d overdue, status: {i['status']})",
         "provenance": "verified"}
        for i in open_invs[:5]
    ] + [
        {"source": "Dispute Record", "content": f"{d['invoice_number']} ({d['category'] or 'open'}): {d['description']}",
         "provenance": "user_reported"}
        for d in disputes
    ]

    log_activity(db, business, AGENT, "coach_turn",
                 f"Real-time coaching for {buyer.name} ({generator}, {len(memories)} memories)",
                 buyer=buyer, invoice=inv, details={"session_id": sid, "retained": session_retained})
    db.commit()

    return {
        "session_id": sid,
        "buyer": {"id": buyer.id, "name": buyer.name, "contact_name": buyer.contact_name,
                  "preferred_channel": buyer.preferred_channel},
        "invoice": open_invs[0] if open_invs else None,
        "reply": coach_out.reply,
        "suggested_response": coach_out.suggested_response,
        "tactics": coach_out.tactics,
        "warnings": coach_out.warnings,
        "reasoning": coach_out.reasoning,
        "generator": generator,
        "memory_status": pack.get("status"),
        "session_retained": session_retained,
        "evidence": evidence,
        "trace": trace.steps,
    }


def list_coach_sessions(db: Session, business: Business, limit: int = 20) -> list[dict]:
    rows = db.scalars(
        select(MemoryEvent).where(
            MemoryEvent.business_id == business.id,
            MemoryEvent.event_type == "coaching_session",
            MemoryEvent.operation == "retain",
        ).order_by(MemoryEvent.created_at.desc()).limit(limit)
    ).all()
    buyers = {b.id: b.name for b in db.scalars(select(Buyer).where(Buyer.business_id == business.id)).all()}
    return [{
        "id": r.id,
        "buyer_id": r.buyer_id,
        "buyer": buyers.get(r.buyer_id) if r.buyer_id else None,
        "content": r.query_or_content,
        "status": r.status,
        "created_at": r.created_at.isoformat(),
    } for r in rows]


LIVE_SYSTEM = (
    "You are whispering in an Indian SME owner's ear during a live Google Meet call with a buyer. "
    "RECENT_TURNS includes both what the owner already said ('You: ...') and what the buyer said ('Client: ...'). "
    "Respond directly, naturally, and differently each turn to what CLIENT_JUST_SAID without repeating what the owner already said: "
    "if they greet or say thank you, reply warmly and transition smoothly without repeating earlier pitches; "
    "if they ask a question (like what is UTR, which invoice, how much, etc.), answer it clearly and accurately first; "
    "if they raise an objection or payment term, counter it using their Hindsight memories and open invoice numbers/amounts. "
    "Never repeat the same sentence from RECENT_TURNS. "
    "Output ONLY the exact 1 to 2 spoken sentences the owner should say next. No labels, no bullet points, no quotes."
)


def coach_stream(db: Session, business: Business, *, buyer_id: int | None, invoice_id: int | None,
                 session_id: str | None, message: str, history: list[dict]):
    """Generator yielding SSE JSON lines: meta -> token* -> done."""
    sid = session_id or f"meet-{uuid.uuid4().hex[:10]}"
    inv = db.get(Invoice, invoice_id) if invoice_id else None
    if inv and inv.business_id != business.id:
        inv = None
    buyer = db.get(Buyer, buyer_id) if buyer_id else (inv.buyer if inv else None)
    if buyer and buyer.business_id != business.id:
        buyer = None
    if buyer is None:
        buyer = _identify_buyer_from_text(db, business, message)

    if buyer is None:
        buyers = db.scalars(select(Buyer).where(Buyer.business_id == business.id).order_by(Buyer.name)).all()
        names = ", ".join(b.name for b in buyers)
        yield f"data: {json.dumps({'type': 'meta', 'session_id': sid, 'buyer': None, 'evidence': [], 'reasoning': 'No buyer matched'})}\n\n"
        yield f"data: {json.dumps({'type': 'token', 'text': f'Select a buyer first ({names}) so I can tailor your live response.'})}\n\n"
        yield f"data: {json.dumps({'type': 'done'})}\n\n"
        return

    cache_key = (business.id, buyer.id)
    cached = _CTX_CACHE.get(cache_key)
    if cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SEC:
        pack = cached[1]
    else:
        trace = AgentTrace()
        pack = gather_buyer_context(db, business, buyer, inv, use_memory=True, trace=trace, reflect=False,
                                    purpose=f"Live Google Meet negotiation: {message[:120]}")
        _CTX_CACHE[cache_key] = (time.monotonic(), pack)

    open_invs = []
    for i in db.scalars(select(Invoice).where(Invoice.buyer_id == buyer.id).order_by(Invoice.due_date)).all():
        out = outstanding_cents(db, i)
        if out > 0:
            open_invs.append({
                "invoice_number": i.invoice_number, "outstanding": from_cents(out),
                "days_overdue": days_overdue(i), "status": i.status,
            })

    disputes = [
        {"invoice_number": db.get(Invoice, d.invoice_id).invoice_number, "category": d.category,
         "description": d.description}
        for d in db.scalars(select(Dispute).where(Dispute.buyer_id == buyer.id,
                                                  Dispute.status.in_(["open", "analyzed", "response_approved"]))).all()
    ]
    memories = (pack.get("recall") or {}).get("memories") or []
    evidence = [
        {"source": "Hindsight Memory", "content": m["text"], "provenance": m.get("provenance"),
         "meta": m.get("occurred_start") or m.get("mentioned_at")}
        for m in memories[:6]
    ] + [
        {"source": "Invoice Ledger",
         "content": f"{i['invoice_number']}: {fmt_inr(int(round(i['outstanding'] * 100)))} open ({i['days_overdue']}d overdue)",
         "provenance": "verified"}
        for i in open_invs[:4]
    ]
    reasoning = f"Grounded in {len(memories[:6])} Hindsight memories and {len(open_invs)} open invoice(s) for {buyer.name}."

    summary = _buyer_summary_snapshot(db, buyer)
    yield f"data: {json.dumps({'type': 'meta', 'session_id': sid, 'buyer': summary, 'evidence': evidence, 'reasoning': reasoning})}\n\n"

    llm = get_llm()
    full_reply = []
    if llm.configured:
        user_prompt = json.dumps({
            "CLIENT_JUST_SAID": _clean_utterance(message),
            "RECENT_TURNS": history[-6:],
            "BUYER": {"name": buyer.name, "contact": buyer.contact_name, "channel": buyer.preferred_channel},
            "OPEN_INVOICES": open_invs[:4],
            "OPEN_DISPUTES": disputes[:2],
            "HINDSIGHT_MEMORIES": [m["text"] for m in memories[:6]],
        }, ensure_ascii=False)
        for attempt in range(2):
            try:
                for tok in llm.stream_text(LIVE_SYSTEM, user_prompt, temperature=0.35, max_tokens=450):
                    full_reply.append(tok)
                    yield f"data: {json.dumps({'type': 'token', 'text': tok})}\n\n"
                if full_reply:
                    break
            except LLMError as exc:
                log.warning("coach_stream LLM attempt %s failed: %s", attempt + 1, exc)
                if attempt == 0:
                    time.sleep(0.35)

    if not full_reply:
        fallback = _live_script_for_utterance(buyer, message, open_invs, disputes, history)
        full_reply.append(fallback)
        yield f"data: {json.dumps({'type': 'token', 'text': fallback})}\n\n"

    reply_text = "".join(full_reply).strip()
    _retain_async(business.id, buyer.id, inv.id if inv else None, sid, len(history) // 2 + 1,
                  message, reply_text, None, "llm" if llm.configured else "rules")
    yield f"data: {json.dumps({'type': 'done'})}\n\n"
