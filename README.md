# PayWise — Agentic Payment Negotiation Intelligence for SMEs

PayWise helps Small and Medium Enterprises (SMEs) manage overdue invoices, understand buyer payment behaviour, negotiate intelligently, resolve payment disputes, and protect cash flow — powered by **Hindsight** as its persistent memory layer.

## Architecture

```mermaid
flowchart LR
  UI["Next.js 15 + shadcn/ui Dashboard"] -->|REST + X-PayWise-Key| API["FastAPI Backend"]
  API --> ORCH["Central Agent Orchestrator"]
  ORCH --> BI["Buyer Intelligence Agent"]
  ORCH --> PR["Payment Risk Agent (Deterministic)"]
  ORCH --> NS["Negotiation Strategy Agent"]
  ORCH --> DR["Dispute Resolution Agent"]
  ORCH --> CF["Cash Flow Intelligence"]
  ORCH --> RC["Real-Time Negotiation Coach (/coach)"]
  EXT["Chrome Extension (Google Meet Overlay)"] -->|REST + SSE| API
  BI <-->|Retain / Recall / Reflect| HS["Hindsight Memory (Per-Business Bank)"]
  NS -->|Structured JSON| LLM["Azure OpenAI / Groq LLM"]
  DR -->|Structured JSON| LLM
  RC -->|SSE Streaming + Whisper| LLM
  ORCH <--> DB["SQLite / PostgreSQL"]
```

### Multi-Agent & Memory Design
- **Hindsight Persistent Memory (`backend/app/services/memory.py`)**: Uses `hindsight-client` (`retain`, `recall`, `reflect`) with one memory bank per business (`paywise-<slug>`) and per-buyer tag scoping (`buyer:<id>`, `tags_match="any_strict"`).
- **Provenance Separation**: Every memory is tagged and prefixed as `VERIFIED PAYMENT EVENT`, `USER-REPORTED EVENT`, `SIMULATED DEMO EVENT (synthetic)`, or `AI PREDICTION (unverified)`.
- **Deterministic Financial Maths (`backend/app/services/finance.py`)**: Invoice balances, ageing, risk scoring, installment schedules, and cash-flow projections are computed deterministically in Python using integer minor units (`paise`). The LLM never computes or invents money amounts.
- **Honest Failure Handling**: If Hindsight is unreachable, PayWise surfaces the error in the UI and Memory Inspector (`503` on direct memory endpoints; explicit caveat in agent runs) rather than faking memory locally. If the LLM is unavailable or unconfigured, PayWise falls back to its transparent rules engine and marks `generator = "rules"`.

## Database Schema

Relational tables in `backend/app/models.py`:
- `businesses` (tenant isolation via `api_key`)
- `buyers` (preferred channel, payment terms, contact info)
- `invoices` (integer `amount_cents`, due dates, status)
- `payments` (unique `reference` per business, `provenance`)
- `negotiations` (memory-enabled flag, risk snapshot, strategy, outcome & provenance)
- `installment_plans` & `installments` (exact sum reconciliation)
- `disputes` (classification, available/missing evidence, resolution)
- `communication_logs` (drafts marked `draft` / `approved_not_sent` — PayWise never auto-sends)
- `agent_activities` & `memory_events` (audit log for the Memory Inspector)

## Setup & Running

### 1. Environment Variables
Copy `.env.example` to `backend/.env` and add your keys:
```powershell
copy .env.example backend\.env
```
Required for live Hindsight + LLM (Groq or Azure OpenAI):
- `HINDSIGHT_BASE_URL` (e.g. `https://api.hindsight.vectorize.io` or `http://localhost:8888`)
- `HINDSIGHT_API_KEY` (`hsk_...` for Hindsight Cloud)
- `LLM_BASE_URL` (`https://api.groq.com/openai/v1` or `https://<resource>.openai.azure.com/openai/deployments/<deployment>`)
- `LLM_API_KEY` (Groq or Azure OpenAI API key)
- `LLM_MODEL` (`openai/gpt-oss-120b` or Azure deployment name)
- `AZURE_OPENAI_API_VERSION` (optional, default `2024-10-21` for Azure OpenAI)

### 2. Backend (FastAPI)
```powershell
cd d:\hack\backend
.venv\Scripts\python -m app.seed --reset
.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```
API docs: http://127.0.0.1:8000/docs

### 3. Frontend (Next.js)
```powershell
cd d:\hack\frontend
npm run dev -- --port 3000
```
Dashboard: http://localhost:3000

### 4. Google Meet Chrome Extension (Optional Co-Pilot Overlay)
1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select `d:\hack\extension`.
3. Join any `https://meet.google.com/` call to see the floating **Ello · Meet Co-Pilot** overlay.

### 5. Tests
```powershell
cd d:\hack\backend
.venv\Scripts\python -m pytest -v
```

## 3-Minute Hackathon Demo Script
1. **Executive Dashboard (`/`)**: Show ₹21L+ open receivables, overdue breakdown, risk distribution, and 30-day cash-flow shortfall for *Kaveri Precision Components*.
2. **Buyer Intelligence (`/buyers`)**: Select **ABC Manufacturing Pvt Ltd** and click **Generate AI Buyer Insights** to show Hindsight recalling past delays, ignored email reminders, WhatsApp preference, and month-end payment cycles.
3. **AI Negotiation (`/negotiate`)**: Select `INV-2026-118` (ABC Manufacturing, ₹3,20,000, 35d overdue) and click **Compare With vs Without Memory** — show generic email reminder vs memory-enabled firm WhatsApp + 7-day extension.
4. **Close the Learning Loop**: Approve the draft, then record a simulated outcome (e.g. *Agreed to Extension* or *Made Partial Payment*) and click **Record Outcome & Retain Memory**.
5. **Prove Continuous Learning**: Click **Test Next Invoice for ABC Manufacturing (`INV-2026-131`)** and run **Generate Strategy** — show the newly retained outcome appearing in Hindsight Recall.
6. **Live Negotiation Coach (`/coach`)**: Open the Real-Time Coach with Ello, test a live objection chip (e.g. *"Cash is tight until month-end"*) or **Start Meet Call** tab-audio capture, and show token-by-token grounded scripts backed by Hindsight memory.
7. **Memory Inspector (`/memory`)**: Show the live Hindsight Retain / Recall / Reflect audit log with provenance tags and latencies.

## Known Limitations
- Draft approval logs messages locally (`approved_not_sent`); live email/WhatsApp delivery gateways are intentionally out of scope for the hackathon MVP.
- Authentication uses a per-business `X-PayWise-Key` header (`demo-kaveri-key` for the seeded demo) rather than user login/OAuth.
- Live Hindsight Cloud and Groq LLM calls require valid API keys in `backend/.env`; without them, the app reports the missing integration honestly and uses the deterministic rules engine for strategy generation.
