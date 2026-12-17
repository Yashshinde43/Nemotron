"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AgentTraceBar, StatusBadge, TraceStep } from "@/components/status-badges";
import { CognitiveEvidence } from "@/components/cognitive-evidence";
import { AlertTriangle, Check, Plus, Scale, Sparkles } from "lucide-react";
import { toast } from "sonner";

type DisputeRow = {
  id: number;
  invoice_id: number;
  invoice_number: string;
  buyer: string;
  description: string;
  category: string | null;
  available_evidence: string[];
  analysis: {
    category?: string;
    confidence?: string;
    summary?: string;
    recommendation?: string;
    historical_pattern?: string;
    missing_evidence?: string[];
    required_evidence?: string[];
    trace?: TraceStep[];
  };
  response_draft: string | null;
  status: string;
  resolution_outcome: string | null;
};

type InvoiceOpt = { id: number; invoice_number: string; buyer: string; outstanding: number };

const EVIDENCE_OPTIONS = [
  "purchase_order",
  "delivery_challan",
  "proof_of_delivery",
  "quality_inspection_report",
  "tax_invoice",
  "gst_return_gstr1",
];

function DisputesInner() {
  const [disputes, setDisputes] = useState<DisputeRow[]>([]);
  const [selectedId, setSelectedId] = useState<number>(0);
  const [invoices, setInvoices] = useState<InvoiceOpt[]>([]);
  const [draft, setDraft] = useState("");
  const [resolution, setResolution] = useState("Shared inspection report & credit note for verified defective units; buyer released balance.");
  const [busy, setBusy] = useState(false);

  // New dispute form
  const [showNew, setShowNew] = useState(false);
  const [newInvId, setNewInvId] = useState<number>(0);
  const [newDesc, setNewDesc] = useState("");
  const [newEv, setNewEv] = useState<string[]>(["purchase_order"]);

  const load = useCallback(async () => {
    try {
      const [dList, iList] = await Promise.all([
        api<DisputeRow[]>("/api/disputes"),
        api<InvoiceOpt[]>("/api/invoices"),
      ]);
      setDisputes(dList);
      setInvoices(iList.filter((i) => i.outstanding > 0));
      if (dList.length > 0 && !selectedId) {
        setSelectedId(dList[0].id);
        setDraft(dList[0].response_draft || "");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load disputes");
    }
  }, [selectedId]);

  useEffect(() => {
    load();
  }, [load]);

  const current = disputes.find((d) => d.id === selectedId);

  useEffect(() => {
    if (current) setDraft(current.response_draft || "");
  }, [current]);

  async function runAnalyze() {
    if (!current) return;
    setBusy(true);
    try {
      const res = await api<DisputeRow>(`/api/disputes/${current.id}/analyze`, {
        method: "POST",
        body: JSON.stringify({ use_memory: true }),
      });
      setDisputes((prev) => prev.map((d) => (d.id === res.id ? res : d)));
      setDraft(res.response_draft || "");
      toast.success(`Classified as ${(res.category || "other").replace(/_/g, " ")}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Analysis failed");
    } finally {
      setBusy(false);
    }
  }

  async function approveDraft() {
    if (!current) return;
    setBusy(true);
    try {
      const res = await api<DisputeRow>(`/api/disputes/${current.id}/approve`, {
        method: "POST",
        body: JSON.stringify({ response: draft }),
      });
      setDisputes((prev) => prev.map((d) => (d.id === res.id ? res : d)));
      toast.success("Response draft approved (not auto-sent)");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Approval failed");
    } finally {
      setBusy(false);
    }
  }

  async function resolveDispute() {
    if (!current) return;
    setBusy(true);
    try {
      await api(`/api/disputes/${current.id}/resolve`, {
        method: "POST",
        body: JSON.stringify({ resolution, outcome_status: "resolved", provenance: "simulated" }),
      });
      toast.success("Dispute resolved & experience retained in Hindsight");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Resolution failed");
    } finally {
      setBusy(false);
    }
  }

  async function createDispute(e: React.FormEvent) {
    e.preventDefault();
    if (!newInvId || !newDesc.trim()) return;
    setBusy(true);
    try {
      const res = await api<DisputeRow>("/api/disputes", {
        method: "POST",
        body: JSON.stringify({ invoice_id: newInvId, description: newDesc, available_evidence: newEv }),
      });
      toast.success("Dispute logged");
      setShowNew(false);
      setNewDesc("");
      await load();
      setSelectedId(res.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create dispute");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">Payment Dispute Resolution</h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            Classify disputes, spot missing evidence, and learn from past dispute patterns
          </p>
        </div>
        <Button variant="outline" onClick={() => setShowNew(!showNew)} className="gap-1.5">
          <Plus className="h-4 w-4" /> Log Dispute
        </Button>
      </div>

      {showNew && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Log New Payment Dispute</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={createDispute} className="space-y-3">
              <div>
                <Label>Invoice</Label>
                <Select value={String(newInvId || "")} onValueChange={(v) => setNewInvId(Number(v))}>
                  <SelectTrigger>
                    <SelectValue placeholder="Choose invoice..." />
                  </SelectTrigger>
                  <SelectContent>
                    {invoices.map((i) => (
                      <SelectItem key={i.id} value={String(i.id)}>
                        {i.invoice_number} · {i.buyer}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Buyer&apos;s Dispute Claim</Label>
                <Textarea required value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="Describe the issue raised by the buyer..." />
              </div>
              <div>
                <Label className="block mb-1.5">Available Supporting Documents</Label>
                <div className="flex flex-wrap gap-2">
                  {EVIDENCE_OPTIONS.map((ev) => {
                    const active = newEv.includes(ev);
                    return (
                      <Button
                        key={ev}
                        type="button"
                        size="sm"
                        variant={active ? "default" : "outline"}
                        onClick={() =>
                          setNewEv(active ? newEv.filter((x) => x !== ev) : [...newEv, ev])
                        }
                        className="text-xs h-7"
                      >
                        {ev.replace(/_/g, " ")}
                      </Button>
                    );
                  })}
                </div>
              </div>
              <Button type="submit" disabled={busy}>
                Save Dispute
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-4 h-fit">
          <CardHeader>
            <CardTitle className="text-base">Disputes ({disputes.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {disputes.map((d) => (
              <button
                key={d.id}
                onClick={() => setSelectedId(d.id)}
                className={`w-full text-left p-3 rounded-xl border transition ${
                  selectedId === d.id ? "border-neutral-900 bg-neutral-50 ring-1 ring-neutral-900" : "border-neutral-200 bg-white hover:bg-neutral-50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm text-neutral-900">{d.buyer}</span>
                  <StatusBadge status={d.status} />
                </div>
                <div className="text-xs text-neutral-500 font-mono mt-1">{d.invoice_number}</div>
                <p className="text-xs text-neutral-600 mt-1 line-clamp-2">{d.description}</p>
              </button>
            ))}
          </CardContent>
        </Card>

        <div className="lg:col-span-8 space-y-6">
          {current && (
            <>
              <Card>
                <CardHeader className="flex flex-row items-start justify-between gap-4">
                  <div>
                    <CardTitle className="text-lg flex items-center gap-2 text-neutral-900">
                      <Scale className="h-5 w-5 text-neutral-900" />
                      {current.buyer} · {current.invoice_number}
                    </CardTitle>
                    <CardDescription className="mt-1">{current.description}</CardDescription>
                  </div>
                  <Button onClick={runAnalyze} disabled={busy} className="bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg gap-1.5 shrink-0">
                    <Sparkles className="h-4 w-4" />
                    {busy ? "Analysing..." : "Analyse Dispute"}
                  </Button>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-wrap gap-2 items-center text-xs">
                    <span className="text-neutral-500">Category:</span>
                    <Badge variant="secondary" className="capitalize">
                      {(current.category || "Not analysed yet").replace(/_/g, " ")}
                    </Badge>
                    <span className="text-neutral-500 ml-2">Available evidence:</span>
                    {current.available_evidence.map((e) => (
                      <Badge key={e} variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">
                        {e.replace(/_/g, " ")}
                      </Badge>
                    ))}
                  </div>

                  {current.analysis?.missing_evidence && current.analysis.missing_evidence.length > 0 && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs space-y-1">
                      <div className="font-semibold text-amber-900 flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4" /> Missing Supporting Evidence
                      </div>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {current.analysis.missing_evidence.map((m) => (
                          <Badge key={m} variant="outline" className="bg-white border-amber-300 text-amber-900">
                            {m.replace(/_/g, " ")}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}

                  {current.analysis?.recommendation && (
                    <div className="p-3.5 rounded-xl bg-neutral-50 border border-neutral-200 text-sm space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-neutral-900">Recommended Resolution</div>
                        <CognitiveEvidence
                          compact
                          title={`Dispute Analysis · ${current.invoice_number}`}
                          reasoning={current.analysis.recommendation}
                          evidence={[
                            {
                              source: "Buyer Dispute Claim",
                              content: current.description,
                              provenance: "user_reported",
                            },
                            ...(current.analysis.historical_pattern
                              ? [
                                  {
                                    source: "Hindsight Dispute History",
                                    content: current.analysis.historical_pattern,
                                  },
                                ]
                              : []),
                            ...(current.analysis.missing_evidence?.length
                              ? [
                                  {
                                    source: "Evidence Gap Check",
                                    content: `Missing documents: ${current.analysis.missing_evidence.join(", ").replace(/_/g, " ")}`,
                                  },
                                ]
                              : []),
                          ]}
                        />
                      </div>
                      <p className="text-neutral-700 leading-relaxed">{current.analysis.recommendation}</p>
                      {current.analysis.historical_pattern && (
                        <p className="text-neutral-600 text-xs pt-1">
                          <strong>Buyer pattern:</strong> {current.analysis.historical_pattern}
                        </p>
                      )}
                    </div>
                  )}

                  <AgentTraceBar steps={current.analysis?.trace} />
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Professional Response Draft &amp; Resolution</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <Textarea rows={7} value={draft} onChange={(e) => setDraft(e.target.value)} className="text-sm" />
                  <div className="flex justify-end">
                    <Button variant="outline" onClick={approveDraft} disabled={busy || !draft} className="gap-1.5">
                      <Check className="h-4 w-4" /> Approve Response Draft
                    </Button>
                  </div>

                  {current.status !== "resolved" && current.status !== "rejected" && (
                    <div className="border-t pt-4 space-y-3">
                      <Label className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
                        Record Resolution &amp; Retain in Hindsight
                      </Label>
                      <Textarea rows={2} value={resolution} onChange={(e) => setResolution(e.target.value)} className="text-sm" />
                      <Button onClick={resolveDispute} disabled={busy} className="bg-emerald-600 hover:bg-emerald-700">
                        Mark Resolved &amp; Retain Memory
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function DisputesPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-neutral-500">Loading disputes...</div>}>
      <DisputesInner />
    </Suspense>
  );
}
