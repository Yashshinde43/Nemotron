"""Dispute Resolution Agent: classify, check evidence, recommend resolution, draft a response."""
from __future__ import annotations

import json
import re
from typing import Literal

from pydantic import BaseModel, Field

from ..models import Business, Buyer, Invoice
from ..services.finance import fmt_inr
from ..services.llm import LLMError, get_llm

AGENT = "Dispute Resolution Agent"

Category = Literal["pricing_discrepancy", "quantity_shortfall", "quality_defect", "delivery_delay",
                   "duplicate_billing", "tax_gst_mismatch", "missing_documentation", "unauthorized_order", "other"]

CATEGORY_RULES: list[tuple[str, str]] = [
    ("duplicate_billing", r"duplicate|billed twice|double bill|already paid"),
    ("tax_gst_mismatch", r"\bgst\b|gstin|tax|hsn|igst|cgst|sgst"),
    ("quality_defect", r"defect|damaged|quality|broken|rejected|faulty|not as per spec|substandard"),
    ("quantity_shortfall", r"short|fewer|quantity|missing items|less than ordered|count"),
    ("pricing_discrepancy", r"price|rate|overcharg|discount|quoted|higher than"),
    ("delivery_delay", r"late delivery|delayed delivery|delivered late|delay in delivery|not delivered"),
    ("unauthorized_order", r"not ordered|unauthori[sz]ed|no po|without po|never placed"),
    ("missing_documentation", r"no invoice|document|challan|proof|pod|receipt not"),
]

REQUIRED_EVIDENCE: dict[str, list[str]] = {
    "pricing_discrepancy": ["purchase_order", "rate_contract_or_quotation", "tax_invoice"],
    "quantity_shortfall": ["purchase_order", "delivery_challan", "proof_of_delivery", "goods_receipt_note"],
    "quality_defect": ["purchase_order", "proof_of_delivery", "quality_inspection_report", "photos_of_goods"],
    "delivery_delay": ["purchase_order", "dispatch_record", "proof_of_delivery"],
    "duplicate_billing": ["tax_invoice", "payment_ledger", "bank_statement"],
    "tax_gst_mismatch": ["tax_invoice", "gst_return_gstr1", "purchase_order"],
    "missing_documentation": ["tax_invoice", "delivery_challan", "proof_of_delivery"],
    "unauthorized_order": ["purchase_order", "email_order_confirmation", "proof_of_delivery"],
    "other": ["tax_invoice", "purchase_order"],
}


class DisputeAnalysis(BaseModel):
    category: Category
    confidence: Literal["low", "medium", "high"]
    summary: str
    recommendation: str
    resolution_options: list[str] = Field(min_length=1)
    historical_pattern: str
    response_draft: str


def classify_rules(text: str) -> str:
    t = text.lower()
    for cat, pat in CATEGORY_RULES:
        if re.search(pat, t):
            return cat
    return "other"


def analyze(db, business: Business, buyer: Buyer, inv: Invoice, description: str, available: list[str],
            outstanding: int, pack: dict) -> tuple[dict, str, str | None]:
    rule_cat = classify_rules(description)
    llm = get_llm()
    analysis: DisputeAnalysis | None = None
    err = None
    mems = [{"id": m["id"], "text": m["text"], "provenance": m.get("provenance")}
            for m in ((pack.get("recall") or {}).get("memories") or [])][:20]
    if llm.configured:
        try:
            analysis = llm.chat_json(
                "You are PayWise's Dispute Resolution Agent for an Indian SME. Classify the buyer's dispute, compare "
                "with the buyer's dispute history from MEMORY, recommend a fair resolution and draft a professional "
                "response. Never invent amounts; use only those given. Do not admit liability beyond the evidence.",
                json.dumps({"business": business.name, "buyer": buyer.name, "invoice": inv.invoice_number,
                            "invoice_amount": fmt_inr(inv.amount_cents), "outstanding": fmt_inr(outstanding),
                            "invoice_description": inv.description, "dispute_text": description,
                            "available_evidence": available, "rule_based_category": rule_cat,
                            "MEMORY": mems if pack.get("enabled") else "memory disabled",
                            "REFLECTION": (pack.get("reflection") or {}).get("text")}, ensure_ascii=False),
                DisputeAnalysis)
        except LLMError as exc:
            err = str(exc)
    category = analysis.category if analysis else rule_cat
    required = REQUIRED_EVIDENCE[category]
    missing = [e for e in required if e not in available]
    if analysis is None:
        past = [s for s in pack.get("signals", []) if s["key"] == "dispute_history"]
        pattern = (f"Memory shows prior disputes: {past[0]['evidence']}" if past else
                   "No prior dispute pattern found in memory." if pack.get("enabled") else "Memory disabled.")
        rec = ("Share the missing documents before negotiating; " if missing else "Evidence is complete; ") + {
            "pricing_discrepancy": "reconcile billed rates against the PO/rate contract and issue a credit note only for verified differences.",
            "quantity_shortfall": "match delivery challan and signed POD with the buyer's GRN; credit only the verified shortfall.",
            "quality_defect": "request photos/inspection report, offer replacement or credit for verified defective units, and ask for release of the undisputed amount.",
            "delivery_delay": "share dispatch and POD records; delays do not usually waive payment unless a penalty clause exists in the PO.",
            "duplicate_billing": "reconcile the ledger and bank statement; cancel any genuine duplicate with a credit note.",
            "tax_gst_mismatch": "verify GSTIN/HSN and GSTR-1 filing; issue a corrected invoice or credit/debit note if needed.",
            "missing_documentation": "resend the tax invoice, delivery challan and signed POD.",
            "unauthorized_order": "produce the PO or written order confirmation and signed POD.",
            "other": "clarify the buyer's concern on a call and document the agreed position.",
        }[category]
        draft = (f"Dear {buyer.contact_name or 'Sir/Madam'},\n\nThank you for raising your concern regarding invoice "
                 f"{inv.invoice_number} ({fmt_inr(inv.amount_cents)}). We have logged it as a "
                 f"{category.replace('_', ' ')} query and are reviewing our records.\n\n"
                 + (f"To resolve this quickly, we are sharing: {', '.join(e.replace('_', ' ') for e in available)}.\n"
                    if available else "")
                 + (f"Could you please share {', '.join(e.replace('_', ' ') for e in missing)} from your side, "
                    "if available?\n" if missing else "")
                 + "\nWe request you to release the undisputed portion while we resolve this, and we will revert "
                   f"within 3 working days.\n\nRegards,\nAccounts Receivable\n{business.name}")
        analysis = DisputeAnalysis(category=category, confidence="medium" if rule_cat != "other" else "low",
                                   summary=f"Keyword classifier: {category.replace('_', ' ')}.",
                                   recommendation=rec, resolution_options=[rec], historical_pattern=pattern,
                                   response_draft=draft)
    result = analysis.model_dump()
    result.update({"rule_based_category": rule_cat, "required_evidence": required, "missing_evidence": missing,
                   "available_evidence": available})
    return result, ("llm" if err is None and llm.configured else "rules"), err
