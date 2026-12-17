"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, cleanMemoryText, fmtDate, fmtINR } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AgentTraceBar, ProvenanceBadge, RiskBadge, TraceStep } from "@/components/status-badges";
import { CognitiveEvidence, EvidenceItem } from "@/components/cognitive-evidence";
import { BrainCircuit, Check, CheckCircle2, Columns2, Handshake, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";

type InvoiceOpt = {
  id: number;
  invoice_number: string;
  buyer_id: number;
  buyer: string;
  outstanding: number;
  days_overdue: number;
  status: string;
};

type NegRun = {
  id: number;
  invoice_id: number;
  buyer_id: number;
  memory_enabled: boolean;
  generator: string;
  risk: {
    score: number;
    level: string;
    days_overdue: number;
    outstanding: number;
    factors: { factor: string; points: number; evidence: string; source: string }[];
  };
  strategy: {
    strategy_name: string;
    tone: string;
    channel: "email" | "whatsapp" | "phone";
    rationale: string[];
    memory_influence: { insight: string; effect: string; memory_ids: string[] }[];
    offer: { type: string; extension_days?: number; partial_percent?: number };
    follow_up_in_days: number;
    email_subject: string;
    email_body: string;
    whatsapp_message: string;
    confidence: string;
    caveats: string[];
  };
  memory_context: {
    status: string;
    error: string | null;
    recall: { memories: { id: string; text: string; provenance: string | null; occurred_start: string | null }[] } | null;
    reflection: { text: string } | null;
    signals: { key: string; label: string; effect: string; evidence: string }[];
    trace?: TraceStep[];
    llm_error?: string | null;
  };
  channel: "email" | "whatsapp" | "phone";
  recommended_message: string;
  final_message: string | null;
  status: string;
  outcome: string | null;
};

function NegotiateInner() {
  const params = useSearchParams();
  const [invoices, setInvoices] = useState<InvoiceOpt[]>([]);
  const [invoiceId, setInvoiceId] = useState<number>(Number(params.get("invoiceId") || 0));
  const [useMemory, setUseMemory] = useState(true);
  const [running, setRunning] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [neg, setNeg] = useState<NegRun | null>(null);
  const [noMemNeg, setNoMemNeg] = useState<NegRun | null>(null);

  const [channel, setChannel] = useState<"email" | "whatsapp" | "phone">("whatsapp");
  const [draft, setDraft] = useState("");
  const [approving, setApproving] = useState(false);

  const [outcome, setOutcome] = useState("extension_agreed");
  const [provenance, setProvenance] = useState("simulated");
  const [notes, setNotes] = useState(
    "Customer replied on WhatsApp: agreed to pay in full within 7 days on their month-end payment run."
  );
  const [payAmt, setPayAmt] = useState("");
  const [payRef, setPayRef] = useState("");
  const [promisedDate, setPromisedDate] = useState(
    new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10)
  );
  const [recording, setRecording] = useState(false);
  const [retainedSummary, setRetainedSummary] = useState<string | null>(null);

  useEffect(() => {
    api<InvoiceOpt[]>("/api/invoices?sort=days_overdue")
      .then((list) => {
        const open = list.filter((i) => i.outstanding > 0);
        setInvoices(open);
        if (!invoiceId && open.length > 0) {
          const abc = open.find((i) => i.invoice_number === "INV-2026-118") || open[0];
          setInvoiceId(abc.id);
        }
      })
      .catch((e) => toast.error(e.message));
  }, [invoiceId]);

  const currentInv = invoices.find((i) => i.id === invoiceId);

  const runAgent = useCallback(
    async (memFlag: boolean) => {
      if (!invoiceId) return;
      setRunning(true);
      setNoMemNeg(null);
      setRetainedSummary(null);
      try {
        const res = await api<NegRun>("/api/negotiations/run", {
          method: "POST",
          body: JSON.stringify({ invoice_id: invoiceId, use_memory: memFlag, reflect: memFlag }),
        });
        setNeg(res);
        setChannel(res.channel);
        setDraft(res.recommended_message);
        if (res.memory_context.status === "failed") {
          toast.warning("AI Memory is offline — using invoice history only");
        } else {
          toast.success(`Prepared follow-up: ${res.strategy.strategy_name}`);
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Failed to generate follow-up");
      } finally {
        setRunning(false);
      }
    },
    [invoiceId]
  );

  async function runCompare() {
    if (!invoiceId) return;
    setComparing(true);
    setRetainedSummary(null);
    try {
      const [withMem, withoutMem] = await Promise.all([
        api<NegRun>("/api/negotiations/run", {
          method: "POST",
          body: JSON.stringify({ invoice_id: invoiceId, use_memory: true, reflect: true }),
        }),
        api<NegRun>("/api/negotiations/run", {
          method: "POST",
          body: JSON.stringify({ invoice_id: invoiceId, use_memory: false, reflect: false }),
        }),
      ]);
      setNeg(withMem);
      setNoMemNeg(withoutMem);
      setChannel(withMem.channel);
      setDraft(withMem.recommended_message);
      toast.success("Ready! Compare generic vs memory-powered message below.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Comparison failed");
    } finally {
      setComparing(false);
    }
  }

  async function handleApprove() {
    if (!neg) return;
    setApproving(true);
    try {
      const res = await api<{ negotiation: NegRun }>(
        `/api/negotiations/${neg.id}/approve`,
        { method: "POST", body: JSON.stringify({ final_message: draft, channel }) }
      );
      setNeg(res.negotiation);
      toast.success("Message approved and saved to log");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Approval failed");
    } finally {
      setApproving(false);
    }
  }

  async function handleOutcome(e: React.FormEvent) {
    e.preventDefault();
    if (!neg) return;
    setRecording(true);
    try {
      const res = await api<{
        negotiation: NegRun;
        memory: { retained: boolean; error: string | null };
        retained_content: string;
      }>(`/api/negotiations/${neg.id}/outcome`, {
        method: "POST",
        body: JSON.stringify({
          outcome,
          notes,
          provenance,
          payment_amount: payAmt ? Number(payAmt) : null,
          payment_reference: payRef || null,
          promised_date: promisedDate || null,
        }),
      });
      setNeg(res.negotiation);
      setRetainedSummary(res.retained_content);
      if (res.memory.retained) {
        toast.success("Customer response saved & learned in Hindsight!");
      } else {
        toast.warning(`Saved in database, but Hindsight memory failed: ${res.memory.error}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save response");
    } finally {
      setRecording(false);
    }
  }

  const nextSameBuyerInv = invoices.find(
    (i) => currentInv && i.buyer_id === currentInv.buyer_id && i.id !== currentInv.id && i.outstanding > 0
  );

  const stepDone1 = Boolean(neg);
  const stepDone2 = Boolean(neg && (neg.status === "approved" || neg.status === "outcome_recorded"));
  const stepDone3 = Boolean(neg && neg.status === "outcome_recorded");

  const recalledMemories = neg?.memory_context.recall?.memories || [];
  const strategyEvidence: EvidenceItem[] = [
    ...recalledMemories.map((m) => ({
      source: "Hindsight Memory",
      content: m.text,
      provenance: m.provenance,
      meta: fmtDate(m.occurred_start),
    })),
    ...(neg?.risk.factors || []).map((f) => ({
      source: f.source === "db_history" ? "Structured Payment History" : f.source === "hindsight" ? "Hindsight Signal" : "Invoice Ledger",
      content: `${f.factor} (${f.points >= 0 ? `+${f.points}` : f.points} pts): ${f.evidence}`,
      provenance: f.source === "invoice" ? "verified" : null,
    })),
  ];

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">Payment Follow-up Assistant</h1>
        <p className="text-sm text-neutral-500 mt-1">
          Every AI decision is backed by verifiable data — click &ldquo;Why this decision?&rdquo; on any recommendation to inspect its sources.
        </p>
      </div>

      {/* 3-Step Progress */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        {[
          { n: 1, title: "1. Choose Invoice", desc: "Pick an unpaid invoice & generate", done: stepDone1 },
          { n: 2, title: "2. Review & Approve", desc: "Inspect reasoning & edit draft", done: stepDone2 },
          { n: 3, title: "3. Record Reply", desc: "Save outcome so AI learns", done: stepDone3 },
        ].map((st) => (
          <div
            key={st.n}
            className={`flex items-center gap-3 p-4 rounded-xl border ${
              st.done ? "border-neutral-900 bg-neutral-50" : "border-neutral-200 bg-white"
            }`}
          >
            <div
              className={`h-8 w-8 rounded-full flex items-center justify-center text-sm font-semibold shrink-0 ${
                st.done ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-800"
              }`}
            >
              {st.done ? <CheckCircle2 className="h-4 w-4" /> : st.n}
            </div>
            <div>
              <div className="text-sm font-semibold text-neutral-900">{st.title}</div>
              <div className="text-xs text-neutral-500">{st.desc}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Controls */}
      <Card>
        <CardContent className="pt-5 flex flex-wrap items-end gap-4">
          <div className="flex-1 min-w-[260px]">
            <Label className="text-sm font-medium text-neutral-800">Select an Unpaid Invoice</Label>
            <Select value={String(invoiceId || "")} onValueChange={(v) => setInvoiceId(Number(v))}>
              <SelectTrigger className="mt-1.5 h-10 bg-white text-sm">
                <SelectValue placeholder="Choose an invoice..." />
              </SelectTrigger>
              <SelectContent>
                {invoices.map((i) => (
                  <SelectItem key={i.id} value={String(i.id)} className="text-sm">
                    {i.invoice_number} · {i.buyer} · {fmtINR(i.outstanding)} ({i.days_overdue}d overdue)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2.5 pb-2">
            <Switch checked={useMemory} onCheckedChange={setUseMemory} id="use-mem" />
            <Label htmlFor="use-mem" className="text-sm font-medium cursor-pointer">
              Use Customer Memory
            </Label>
          </div>

          <Button
            onClick={() => runAgent(useMemory)}
            disabled={running || !invoiceId}
            className="bg-neutral-900 hover:bg-neutral-800 text-white h-10 px-4 text-sm font-medium gap-1.5 rounded-lg"
          >
            <Sparkles className="h-4 w-4" />
            {running ? "Analysing..." : "Draft Follow-up"}
          </Button>
          <Button
            variant="outline"
            onClick={runCompare}
            disabled={comparing || !invoiceId}
            className="h-10 px-4 text-sm font-medium gap-1.5 rounded-lg bg-white"
          >
            <Columns2 className="h-4 w-4" />
            {comparing ? "Comparing..." : "Compare With vs Without Memory"}
          </Button>
        </CardContent>
      </Card>

      {/* Side-by-side Memory Comparison */}
      {noMemNeg && neg && (
        <Card className="border-neutral-900">
          <CardHeader>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Columns2 className="h-4 w-4" />
              Before vs After Customer Memory
            </CardTitle>
            <CardDescription className="text-sm">
              Same invoice — compare a generic reminder against one grounded in Hindsight memory
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 space-y-2.5">
              <Badge variant="outline" className="text-xs bg-white">Without Memory (Generic)</Badge>
              <div className="font-semibold text-[15px]">{noMemNeg.strategy.strategy_name}</div>
              <div className="text-sm text-neutral-600">
                Channel: <strong className="uppercase">{noMemNeg.channel}</strong> · Tone:{" "}
                <strong className="capitalize">{noMemNeg.strategy.tone}</strong>
              </div>
              <p className="text-sm text-neutral-700 whitespace-pre-wrap border-t border-neutral-200 pt-3 leading-relaxed">
                {noMemNeg.recommended_message}
              </p>
            </div>
            <div className="p-4 rounded-xl bg-white border-2 border-neutral-900 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <Badge className="bg-neutral-900 text-white text-xs">With Hindsight Memory</Badge>
                <CognitiveEvidence
                  compact
                  title="Memory-Driven Strategy"
                  reasoning={neg.strategy.rationale.join(" ")}
                  evidence={strategyEvidence}
                />
              </div>
              <div className="font-semibold text-[15px]">{neg.strategy.strategy_name}</div>
              <div className="text-sm text-neutral-600">
                Channel: <strong className="uppercase">{neg.channel}</strong> · Tone:{" "}
                <strong className="capitalize">{neg.strategy.tone}</strong>
              </div>
              <p className="text-sm text-neutral-800 whitespace-pre-wrap border-t border-neutral-200 pt-3 leading-relaxed">
                {neg.recommended_message}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {neg && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT: Step 2 & Step 3 */}
          <div className="lg:col-span-7 space-y-6">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle className="text-base font-semibold flex items-center gap-2">
                      <Handshake className="h-4 w-4 text-neutral-900" />
                      Step 2: {neg.strategy.strategy_name}
                    </CardTitle>
                    <CardDescription className="text-sm mt-0.5">
                      Tone: <span className="capitalize font-medium text-neutral-800">{neg.strategy.tone}</span> · Follow up in{" "}
                      {neg.strategy.follow_up_in_days} days
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2">
                    <CognitiveEvidence
                      title={neg.strategy.strategy_name}
                      reasoning={neg.strategy.rationale.join(" ")}
                      evidence={strategyEvidence}
                    />
                    <Badge variant="outline" className="uppercase text-xs">
                      {neg.status.replace(/_/g, " ")}
                    </Badge>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {neg.strategy.caveats?.length > 0 && (
                  <Alert>
                    <AlertDescription className="text-sm space-y-1">
                      {neg.strategy.caveats.map((c, i) => (
                        <div key={i}>• {c}</div>
                      ))}
                    </AlertDescription>
                  </Alert>
                )}

                {neg.strategy.memory_influence.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
                      Cognitive Signals Backing This Strategy
                    </div>
                    {neg.strategy.memory_influence.map((mi, i) => {
                      const matchedMems = recalledMemories.filter((m) => mi.memory_ids.includes(m.id));
                      return (
                        <div key={i} className="flex items-start justify-between gap-3 text-sm p-3 rounded-xl bg-neutral-50 border border-neutral-200">
                          <div>
                            <span className="font-semibold text-neutral-900">{mi.insight}:</span>{" "}
                            <span className="text-neutral-700">{mi.effect}</span>
                          </div>
                          <CognitiveEvidence
                            compact
                            title={mi.insight}
                            reasoning={mi.effect}
                            evidence={
                              matchedMems.length > 0
                                ? matchedMems.map((m) => ({
                                    source: "Hindsight Memory",
                                    content: m.text,
                                    provenance: m.provenance,
                                    meta: fmtDate(m.occurred_start),
                                  }))
                                : strategyEvidence.slice(0, 3)
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label className="text-sm font-semibold text-neutral-800">
                      Message Draft (Edit Before Sending)
                    </Label>
                    <div className="flex gap-1.5">
                      {(["whatsapp", "email", "phone"] as const).map((ch) => (
                        <Button
                          key={ch}
                          type="button"
                          size="sm"
                          variant={channel === ch ? "default" : "outline"}
                          onClick={() => {
                            setChannel(ch);
                            setDraft(
                              ch === "whatsapp" ? neg.strategy.whatsapp_message : neg.strategy.email_body
                            );
                          }}
                          className={`h-8 text-xs font-medium capitalize rounded-lg ${
                            channel === ch ? "bg-neutral-900 text-white" : ""
                          }`}
                        >
                          {ch}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <Textarea
                    rows={7}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    className="text-[15px] leading-relaxed rounded-xl"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <span className="text-xs text-neutral-500">
                      PayWise never sends messages automatically — approve to log &amp; copy.
                    </span>
                    <Button
                      onClick={handleApprove}
                      disabled={approving || neg.status !== "draft"}
                      className="gap-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white"
                    >
                      <Check className="h-4 w-4" />
                      {neg.status === "draft" ? (approving ? "Approving..." : "Approve Draft") : "Approved"}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Step 3: Record Outcome */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base font-semibold">Step 3: Record Customer Reply</CardTitle>
                <CardDescription className="text-sm">
                  Save the outcome so PayWise remembers and adapts on future invoices
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleOutcome} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <Label className="text-sm font-medium">Customer Response</Label>
                      <Select value={outcome} onValueChange={setOutcome}>
                        <SelectTrigger className="mt-1.5 h-10 text-sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="extension_agreed">Agreed to Extension</SelectItem>
                          <SelectItem value="promised_payment">Promised a Payment Date</SelectItem>
                          <SelectItem value="partial_payment">Made a Partial Payment</SelectItem>
                          <SelectItem value="paid_in_full">Paid in Full</SelectItem>
                          <SelectItem value="ignored">Ignored Reminder</SelectItem>
                          <SelectItem value="refused">Refused / Pushed Back</SelectItem>
                          <SelectItem value="disputed">Raised a Dispute</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-sm font-medium">Source of Update</Label>
                      <Select value={provenance} onValueChange={setProvenance}>
                        <SelectTrigger className="mt-1.5 h-10 text-sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="simulated">Demo Simulation</SelectItem>
                          <SelectItem value="user_reported">Reported by You</SelectItem>
                          <SelectItem value="verified">Confirmed Bank Payment</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {(outcome === "partial_payment" || outcome === "paid_in_full") && (
                    <div className="grid grid-cols-2 gap-3.5">
                      <div>
                        <Label className="text-sm font-medium">Amount Received (₹)</Label>
                        <Input
                          type="number"
                          step="0.01"
                          required={outcome === "partial_payment"}
                          value={payAmt}
                          onChange={(e) => setPayAmt(e.target.value)}
                          placeholder={String(neg.risk.outstanding)}
                          className="mt-1.5 h-10 text-sm"
                        />
                      </div>
                      <div>
                        <Label className="text-sm font-medium">Bank Reference / UTR</Label>
                        <Input
                          value={payRef}
                          onChange={(e) => setPayRef(e.target.value)}
                          placeholder="UTR-DEMO-001"
                          className="mt-1.5 h-10 text-sm"
                        />
                      </div>
                    </div>
                  )}

                  {(outcome === "extension_agreed" || outcome === "promised_payment") && (
                    <div>
                      <Label className="text-sm font-medium">Promised Payment Date</Label>
                      <Input
                        type="date"
                        value={promisedDate}
                        onChange={(e) => setPromisedDate(e.target.value)}
                        className="mt-1.5 h-10 text-sm"
                      />
                    </div>
                  )}

                  <div>
                    <Label className="text-sm font-medium">Notes / What They Said</Label>
                    <Textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      className="mt-1.5 text-sm"
                    />
                  </div>

                  <Button
                    type="submit"
                    disabled={recording || neg.status === "outcome_recorded"}
                    className="bg-neutral-900 hover:bg-neutral-800 text-white gap-1.5 h-10 px-4 rounded-lg text-sm font-medium"
                  >
                    <Send className="h-4 w-4" />
                    {neg.status === "outcome_recorded"
                      ? "Response Recorded"
                      : recording
                      ? "Saving..."
                      : "Save Outcome to AI Memory"}
                  </Button>
                </form>

                {retainedSummary && (
                  <div className="mt-4 p-4 rounded-xl bg-neutral-50 border border-neutral-300 space-y-2.5 text-sm">
                    <div className="font-semibold text-neutral-900">Saved to Hindsight Memory</div>
                    <p className="text-neutral-700 leading-relaxed">{cleanMemoryText(retainedSummary)}</p>
                    {nextSameBuyerInv && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="bg-white border-neutral-400 text-neutral-900"
                        onClick={() => {
                          setInvoiceId(nextSameBuyerInv.id);
                          setNeg(null);
                          setRetainedSummary(null);
                        }}
                      >
                        Try Next Invoice for {nextSameBuyerInv.buyer} ({nextSameBuyerInv.invoice_number}) →
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* RIGHT: Risk Score + Memory */}
          <div className="lg:col-span-5 space-y-6">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base font-semibold">Risk Assessment</CardTitle>
                  <div className="flex items-center gap-2">
                    <CognitiveEvidence
                      compact
                      title={`Risk Score ${neg.risk.score}/100`}
                      reasoning={`Transparent points model: ${neg.risk.level} risk (${neg.risk.score}/100) computed from ${neg.risk.factors.length} verifiable factors.`}
                      evidence={neg.risk.factors.map((f) => ({
                        source: f.source === "hindsight" ? "Hindsight Signal" : f.source === "db_history" ? "Payment History" : "Invoice Ledger",
                        content: `${f.factor} (${f.points >= 0 ? `+${f.points}` : f.points} pts): ${f.evidence}`,
                        provenance: f.source === "invoice" ? "verified" : null,
                      }))}
                    />
                    <RiskBadge level={neg.risk.level} score={neg.risk.score} />
                  </div>
                </div>
                <CardDescription className="text-sm tabular-nums">
                  Unpaid: {fmtINR(neg.risk.outstanding)} · {neg.risk.days_overdue} days overdue
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {neg.risk.factors.map((f, i) => (
                  <div key={i} className="flex items-start justify-between gap-3 text-sm border-b border-neutral-100 last:border-0 pb-2.5 last:pb-0">
                    <div>
                      <span className="font-semibold text-neutral-800">{f.factor}</span>
                      <p className="text-xs text-neutral-500 mt-0.5">{f.evidence}</p>
                    </div>
                    <Badge variant="outline" className="shrink-0 font-mono tabular-nums text-xs">
                      {f.points >= 0 ? `+${f.points}` : f.points}
                    </Badge>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base font-semibold flex items-center gap-2">
                    <BrainCircuit className="h-4 w-4 text-neutral-900" />
                    Backing Hindsight Memories
                  </CardTitle>
                  {recalledMemories.length > 0 && (
                    <CognitiveEvidence
                      compact
                      title="Hindsight Recall & Reflect"
                      reasoning={neg.memory_context.reflection?.text || "Retrieved top relevant buyer experiences from Hindsight."}
                      evidence={recalledMemories.map((m) => ({
                        source: "Hindsight Memory",
                        content: m.text,
                        provenance: m.provenance,
                        meta: fmtDate(m.occurred_start),
                      }))}
                    />
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {!neg.memory_enabled && (
                  <p className="text-sm text-neutral-500">Customer memory was turned off for this draft.</p>
                )}
                {neg.memory_context.status === "failed" && (
                  <Alert variant="destructive">
                    <AlertTitle>AI Memory Offline</AlertTitle>
                    <AlertDescription className="text-sm">{neg.memory_context.error}</AlertDescription>
                  </Alert>
                )}
                {neg.memory_context.reflection?.text && (
                  <div className="p-3.5 rounded-xl bg-neutral-50 border border-neutral-200 text-sm">
                    <div className="font-semibold text-neutral-900 mb-1">Behaviour Summary</div>
                    <p className="text-neutral-700 whitespace-pre-wrap leading-relaxed">
                      {neg.memory_context.reflection.text}
                    </p>
                  </div>
                )}
                {recalledMemories.map((m) => (
                  <div key={m.id} className="p-3.5 rounded-xl border border-neutral-200 bg-white text-sm space-y-1.5">
                    <div className="flex items-center justify-between">
                      <ProvenanceBadge provenance={m.provenance} />
                      <span className="text-xs text-neutral-400">{fmtDate(m.occurred_start)}</span>
                    </div>
                    <p className="text-neutral-700 leading-relaxed">{cleanMemoryText(m.text)}</p>
                  </div>
                ))}
                <AgentTraceBar steps={neg.memory_context.trace} />
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

export default function NegotiatePage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-neutral-500">Loading follow-up assistant...</div>}>
      <NegotiateInner />
    </Suspense>
  );
}
