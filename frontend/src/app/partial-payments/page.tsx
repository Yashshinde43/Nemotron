"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, fmtDate, fmtINR } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AgentTraceBar, StatusBadge, TraceStep } from "@/components/status-badges";
import { Check, Split, Sparkles } from "lucide-react";
import { toast } from "sonner";

type InvoiceOpt = { id: number; invoice_number: string; buyer: string; outstanding: number };

type Proposal = {
  invoice_id: number;
  buyer: string;
  outstanding: number;
  schedule: { seq: number; due_date: string; amount: number }[];
  schedule_total: number;
  parameter_reasons: string[];
  narrative: { rationale: string[]; cover_message: string; risk_safeguards: string[] };
  agreement_draft: string;
  trace: TraceStep[];
};

type PlanRow = {
  id: number;
  invoice_id: number;
  invoice_number: string;
  buyer: string;
  total: number;
  status: string;
  installments: { id: number; seq: number; due_date: string; amount: number; status: string }[];
};

function PartialInner() {
  const params = useSearchParams();
  const [invoices, setInvoices] = useState<InvoiceOpt[]>([]);
  const [invoiceId, setInvoiceId] = useState<number>(Number(params.get("invoiceId") || 0));
  const [buyerReq, setBuyerReq] = useState("Buyer requested splitting the balance into monthly/bi-weekly installments.");
  const [count, setCount] = useState("3");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [schedule, setSchedule] = useState<{ seq: number; due_date: string; amount: number }[]>([]);
  const [draft, setDraft] = useState("");
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [loading, setLoading] = useState(false);

  const loadPlans = useCallback(() => {
    api<PlanRow[]>("/api/partial-payments")
      .then(setPlans)
      .catch((e) => toast.error(e.message));
  }, []);

  useEffect(() => {
    api<InvoiceOpt[]>("/api/invoices")
      .then((list) => {
        const open = list.filter((i) => i.outstanding > 0);
        setInvoices(open);
        if (!invoiceId && open.length > 0) setInvoiceId(open[0].id);
      })
      .catch((e) => toast.error(e.message));
    loadPlans();
  }, [invoiceId, loadPlans]);

  async function propose() {
    if (!invoiceId) return;
    setLoading(true);
    try {
      const res = await api<Proposal>("/api/partial-payments/propose", {
        method: "POST",
        body: JSON.stringify({
          invoice_id: invoiceId,
          buyer_request: buyerReq,
          requested_installments: Number(count) || 3,
        }),
      });
      setProposal(res);
      setSchedule(res.schedule);
      setDraft(res.agreement_draft);
      toast.success("Proposed deterministic installment schedule");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to propose schedule");
    } finally {
      setLoading(false);
    }
  }

  async function approve() {
    if (!proposal) return;
    setLoading(true);
    try {
      await api("/api/partial-payments/approve", {
        method: "POST",
        body: JSON.stringify({
          invoice_id: proposal.invoice_id,
          schedule: schedule.map((s) => ({ due_date: s.due_date, amount: Number(s.amount) })),
          agreement_draft: draft,
          rationale: proposal.parameter_reasons.join(" "),
        }),
      });
      toast.success("Installment plan approved & retained in Hindsight");
      setProposal(null);
      loadPlans();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Approval failed");
    } finally {
      setLoading(false);
    }
  }

  async function markInst(instId: number, status: "paid" | "missed") {
    try {
      await api(`/api/installments/${instId}/status`, {
        method: "POST",
        body: JSON.stringify({ status, provenance: "simulated" }),
      });
      toast.success(`Installment marked ${status} & retained in Hindsight`);
      loadPlans();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Update failed");
    }
  }

  const editedTotal = schedule.reduce((acc, s) => acc + Number(s.amount || 0), 0);
  const balanced = proposal ? Math.abs(editedTotal - proposal.outstanding) < 0.01 : true;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">Partial Payment Negotiation</h1>
        <p className="text-sm text-neutral-500 mt-0.5">
          Memory-informed installment schedules with exact rupee reconciliation
        </p>
      </div>

      <Card>
        <CardContent className="pt-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-5">
            <Label className="text-xs">Invoice</Label>
            <Select value={String(invoiceId || "")} onValueChange={(v) => setInvoiceId(Number(v))}>
              <SelectTrigger>
                <SelectValue placeholder="Select invoice..." />
              </SelectTrigger>
              <SelectContent>
                {invoices.map((i) => (
                  <SelectItem key={i.id} value={String(i.id)}>
                    {i.invoice_number} · {i.buyer} · {fmtINR(i.outstanding)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="md:col-span-2">
            <Label className="text-xs">Installments</Label>
            <Input type="number" min="1" max="12" value={count} onChange={(e) => setCount(e.target.value)} />
          </div>
          <div className="md:col-span-3">
            <Label className="text-xs">Buyer Request</Label>
            <Input value={buyerReq} onChange={(e) => setBuyerReq(e.target.value)} />
          </div>
          <div className="md:col-span-2">
            <Button onClick={propose} disabled={loading || !invoiceId} className="w-full bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg gap-1.5">
              <Sparkles className="h-4 w-4" /> Propose Plan
            </Button>
          </div>
        </CardContent>
      </Card>

      {proposal && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <Card className="lg:col-span-6">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Split className="h-4 w-4 text-neutral-900" />
                Proposed Schedule ({proposal.buyer})
              </CardTitle>
              <CardDescription>
                Outstanding: {fmtINR(proposal.outstanding)} · Schedule total:{" "}
                <strong className={balanced ? "text-emerald-700" : "text-rose-600"}>
                  {fmtINR(editedTotal)}
                </strong>
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                {proposal.parameter_reasons.map((r, i) => (
                  <div key={i} className="text-xs bg-neutral-100 text-neutral-800 rounded-lg px-3 py-2 border border-neutral-200">
                    {r}
                  </div>
                ))}
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>#</TableHead>
                    <TableHead>Due Date</TableHead>
                    <TableHead>Amount (₹)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {schedule.map((s, idx) => (
                    <TableRow key={s.seq}>
                      <TableCell className="text-xs">{s.seq}</TableCell>
                      <TableCell>
                        <Input
                          type="date"
                          value={s.due_date}
                          onChange={(e) => {
                            const next = [...schedule];
                            next[idx] = { ...s, due_date: e.target.value };
                            setSchedule(next);
                          }}
                          className="h-8 text-xs"
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          type="number"
                          step="0.01"
                          value={s.amount}
                          onChange={(e) => {
                            const next = [...schedule];
                            next[idx] = { ...s, amount: Number(e.target.value) };
                            setSchedule(next);
                          }}
                          className="h-8 text-xs font-mono"
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {!balanced && (
                <p className="text-xs text-rose-600">
                  Installment amounts must equal {fmtINR(proposal.outstanding)} before approving.
                </p>
              )}
              <AgentTraceBar steps={proposal.trace} />
            </CardContent>
          </Card>

          <Card className="lg:col-span-6">
            <CardHeader>
              <CardTitle className="text-base">Agreement Draft (Editable)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Textarea rows={12} value={draft} onChange={(e) => setDraft(e.target.value)} className="font-mono text-xs" />
              <Button onClick={approve} disabled={loading || !balanced} className="bg-emerald-600 hover:bg-emerald-700 gap-1.5">
                <Check className="h-4 w-4" /> Approve Schedule &amp; Retain in Hindsight
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Existing plans */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Active &amp; Past Installment Plans ({plans.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {plans.map((p) => (
            <div key={p.id} className="border rounded-lg p-4 space-y-3 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-sm">{p.buyer}</span>
                  <span className="font-mono text-xs text-neutral-500 ml-2">{p.invoice_number}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono tabular-nums text-sm font-semibold">{fmtINR(p.total)}</span>
                  <StatusBadge status={p.status} />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {p.installments.map((inst) => (
                  <div key={inst.id} className="p-2.5 border border-neutral-200 rounded-lg bg-neutral-50 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-medium tabular-nums">
                        #{inst.seq} · {fmtINR(inst.amount)}
                      </div>
                      <div className="text-neutral-500">Due {fmtDate(inst.due_date)}</div>
                    </div>
                    {inst.status === "pending" ? (
                      <div className="flex gap-1">
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => markInst(inst.id, "paid")}>
                          Paid
                        </Button>
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-rose-600" onClick={() => markInst(inst.id, "missed")}>
                          Missed
                        </Button>
                      </div>
                    ) : (
                      <StatusBadge status={inst.status} />
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export default function PartialPaymentsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-neutral-500">Loading partial payments...</div>}>
      <PartialInner />
    </Suspense>
  );
}
