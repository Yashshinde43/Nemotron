"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { api, fmtDate, fmtINR } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AgentTraceBar, ProvenanceBadge, StatusBadge, TraceStep } from "@/components/status-badges";
import { CognitiveEvidence } from "@/components/cognitive-evidence";
import { BrainCircuit, Building2, Mail, MessageSquare, Phone, Sparkles } from "lucide-react";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

type BuyerSummary = {
  id: number;
  name: string;
  contact_name: string | null;
  industry: string | null;
  preferred_channel: string;
  stats: {
    total_invoices: number;
    paid_invoices: number;
    total_outstanding: number;
    overdue: number;
    avg_delay_days: number | null;
  };
};

type BuyerDetail = BuyerSummary & {
  email: string | null;
  phone: string | null;
  payment_terms_days: number;
  invoices: { id: number; invoice_number: string; due_date: string; outstanding: number; status: string; days_overdue: number }[];
  payment_timeline: { invoice_number: string; due_date: string; paid_on: string; delay_days: number; amount: number }[];
  negotiations: { id: number; invoice_id: number; channel: string; outcome: string | null; outcome_notes: string | null; outcome_provenance: string | null; strategy: { strategy_name?: string }; created_at: string }[];
  disputes: { id: number; description: string; category: string | null; status: string; resolution_outcome: string | null }[];
  communications: { id: number; channel: string; direction: string; status: string; content: string; created_at: string }[];
  retained_memories: number;
};

type InsightResult = {
  status: string;
  error: string | null;
  recall: { memories: { id: string; text: string; provenance: string | null; occurred_start: string | null }[] } | null;
  reflection: { text: string } | null;
  signals: { key: string; label: string; effect: string; evidence: string }[];
  trace: TraceStep[];
};

function BuyerIntelligenceInner() {
  const params = useSearchParams();
  const initialId = Number(params.get("buyerId") || 0);
  const [buyers, setBuyers] = useState<BuyerSummary[]>([]);
  const [selectedId, setSelectedId] = useState<number>(initialId);
  const [detail, setDetail] = useState<BuyerDetail | null>(null);
  const [insights, setInsights] = useState<InsightResult | null>(null);
  const [loadingInsights, setLoadingInsights] = useState(false);

  useEffect(() => {
    api<BuyerSummary[]>("/api/buyers")
      .then((list) => {
        setBuyers(list);
        if (!selectedId && list.length > 0) {
          const abc = list.find((b) => b.name.includes("ABC")) || list[0];
          setSelectedId(abc.id);
        }
      })
      .catch((e) => toast.error(e.message));
  }, [selectedId]);

  const loadDetail = useCallback(async (id: number) => {
    if (!id) return;
    setInsights(null);
    try {
      setDetail(await api<BuyerDetail>(`/api/buyers/${id}`));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load buyer");
    }
  }, []);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  async function runInsights() {
    if (!selectedId) return;
    setLoadingInsights(true);
    try {
      const res = await api<InsightResult>(`/api/buyers/${selectedId}/insights`, { method: "POST" });
      setInsights(res);
      if (res.status === "failed") {
        toast.warning("Hindsight unavailable: " + (res.error || "check configuration"));
      } else {
        toast.success(`Recalled ${res.recall?.memories.length || 0} memories & synthesised profile`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to run buyer intelligence");
    } finally {
      setLoadingInsights(false);
    }
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">Buyer Intelligence</h1>
        <p className="text-sm text-neutral-500 mt-0.5">
          Payment behaviour profiles, delay trends, and persistent Hindsight buyer memory.
        </p>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Buyer list */}
      <Card className="lg:col-span-4 h-fit border-neutral-200">
        <CardHeader>
          <CardTitle className="text-base">SME Buyers ({buyers.length})</CardTitle>
          <CardDescription>Select a buyer to inspect payment history &amp; Hindsight memory</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {buyers.map((b) => (
            <button
              key={b.id}
              onClick={() => setSelectedId(b.id)}
              className={`w-full text-left p-3 rounded-xl border transition ${
                selectedId === b.id
                  ? "border-neutral-900 bg-neutral-50 ring-1 ring-neutral-900"
                  : "border-neutral-200 bg-white hover:bg-neutral-50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-sm text-neutral-900">{b.name}</span>
                <Badge variant="secondary" className="text-[11px] capitalize bg-neutral-100 text-neutral-700">
                  {b.preferred_channel}
                </Badge>
              </div>
              <div className="flex items-center justify-between text-xs text-neutral-500 mt-1.5">
                <span>
                  Avg delay:{" "}
                  <strong className="text-neutral-800 tabular-nums">
                    {b.stats.avg_delay_days != null ? `${b.stats.avg_delay_days}d` : "n/a"}
                  </strong>
                </span>
                <span className="font-mono tabular-nums text-neutral-900 font-medium">{fmtINR(b.stats.total_outstanding)}</span>
              </div>
            </button>
          ))}
        </CardContent>
      </Card>

      {/* Detail pane */}
      <div className="lg:col-span-8 space-y-6">
        {detail && (
          <>
            <Card>
              <CardHeader className="flex flex-wrap flex-row items-start justify-between gap-4">
                <div>
                  <CardTitle className="text-xl flex items-center gap-2 text-neutral-900">
                    <Building2 className="h-5 w-5 text-neutral-900" />
                    {detail.name}
                  </CardTitle>
                  <CardDescription className="mt-1 flex flex-wrap items-center gap-4 text-xs">
                    <span>Contact: {detail.contact_name || "—"}</span>
                    {detail.email && (
                      <span className="flex items-center gap-1">
                        <Mail className="h-3.5 w-3.5" /> {detail.email}
                      </span>
                    )}
                    {detail.phone && (
                      <span className="flex items-center gap-1">
                        <Phone className="h-3.5 w-3.5" /> {detail.phone}
                      </span>
                    )}
                    <span>Terms: Net {detail.payment_terms_days}d</span>
                  </CardDescription>
                </div>
                <Button onClick={runInsights} disabled={loadingInsights} className="bg-neutral-900 hover:bg-neutral-800 text-white gap-1.5 rounded-lg">
                  <Sparkles className="h-4 w-4" />
                  {loadingInsights ? "Querying Hindsight..." : "Generate AI Buyer Insights"}
                </Button>
              </CardHeader>
              <CardContent className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-200">
                  <div className="text-xs text-neutral-500">Outstanding</div>
                  <div className="text-lg font-semibold tabular-nums mt-0.5 text-neutral-900">{fmtINR(detail.stats.total_outstanding)}</div>
                </div>
                <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-200">
                  <div className="text-xs text-neutral-500">Avg Payment Delay</div>
                  <div className="text-lg font-semibold tabular-nums mt-0.5 text-neutral-900">
                    {detail.stats.avg_delay_days != null ? `${detail.stats.avg_delay_days} days` : "—"}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-200">
                  <div className="text-xs text-neutral-500">Paid / Total Inv</div>
                  <div className="text-lg font-semibold tabular-nums mt-0.5 text-neutral-900">
                    {detail.stats.paid_invoices} / {detail.stats.total_invoices}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-200">
                  <div className="text-xs text-neutral-500">Retained Memories</div>
                  <div className="text-lg font-semibold tabular-nums mt-0.5 flex items-center gap-1.5 text-neutral-900">
                    <BrainCircuit className="h-4 w-4 text-neutral-900" />
                    {detail.retained_memories}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Hindsight Insights Result */}
            {insights && (
              <Card className="border-neutral-300 bg-neutral-50/70">
                <CardHeader className="flex flex-row items-center justify-between gap-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <BrainCircuit className="h-4 w-4 text-neutral-900" />
                    Hindsight Buyer Intelligence
                  </CardTitle>
                  <CognitiveEvidence
                    compact
                    title={`Buyer Insights · ${detail.name}`}
                    reasoning={insights.reflection?.text || "Synthesised behavioural insights from Hindsight memories."}
                    evidence={(insights.recall?.memories || []).map((m) => ({
                      source: "Hindsight Memory",
                      content: m.text,
                      provenance: m.provenance,
                      meta: fmtDate(m.occurred_start),
                    }))}
                  />
                </CardHeader>
                <CardContent className="space-y-4">
                  {insights.status === "failed" && (
                    <Alert variant="destructive">
                      <AlertTitle>Hindsight Unavailable</AlertTitle>
                      <AlertDescription>{insights.error}</AlertDescription>
                    </Alert>
                  )}
                  {insights.reflection?.text && (
                    <div className="p-3.5 rounded-xl bg-white border border-neutral-200 text-sm whitespace-pre-wrap">
                      <div className="text-xs font-semibold uppercase tracking-wider text-neutral-600 mb-1">
                        Hindsight Reflect Synthesis
                      </div>
                      {insights.reflection.text}
                    </div>
                  )}
                  {insights.signals.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {insights.signals.map((s) => (
                        <div key={s.key} className="p-3 rounded-xl bg-white border border-neutral-200 text-xs">
                          <div className="font-semibold text-neutral-900">{s.label}</div>
                          <div className="text-neutral-700 font-medium mt-0.5">{s.effect}</div>
                          <div className="text-neutral-500 mt-1 line-clamp-2">&ldquo;{s.evidence}&rdquo;</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {insights.recall && insights.recall.memories.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-neutral-600 uppercase tracking-wider">
                        Recalled Experiences ({insights.recall.memories.length})
                      </div>
                      {insights.recall.memories.map((m) => (
                        <div key={m.id} className="p-2.5 rounded-lg bg-white border border-neutral-200 text-xs space-y-1">
                          <div className="flex items-center justify-between">
                            <ProvenanceBadge provenance={m.provenance} />
                            <span className="text-neutral-400">{fmtDate(m.occurred_start)}</span>
                          </div>
                          <p className="text-neutral-700">{m.text}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  <AgentTraceBar steps={insights.trace} />
                </CardContent>
              </Card>
            )}

            {/* Payment delay chart */}
            {detail.payment_timeline.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Historical Payment Delay (Days Past Due)</CardTitle>
                </CardHeader>
                <CardContent className="h-48">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={detail.payment_timeline}>
                      <XAxis dataKey="invoice_number" fontSize={12} />
                      <YAxis fontSize={12} unit="d" />
                      <Tooltip />
                      <Bar dataKey="delay_days" fill="#171717" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>
            )}

            {/* Tabs */}
            <Card>
              <CardContent className="pt-5">
                <Tabs defaultValue="invoices">
                  <TabsList>
                    <TabsTrigger value="invoices">Invoices ({detail.invoices.length})</TabsTrigger>
                    <TabsTrigger value="negotiations">Negotiations ({detail.negotiations.length})</TabsTrigger>
                    <TabsTrigger value="disputes">Disputes ({detail.disputes.length})</TabsTrigger>
                    <TabsTrigger value="comms">Communications ({detail.communications.length})</TabsTrigger>
                  </TabsList>

                  <TabsContent value="invoices" className="space-y-2 mt-4">
                    {detail.invoices.map((inv) => (
                      <div key={inv.id} className="flex items-center justify-between p-3 border rounded-lg text-sm">
                        <div>
                          <span className="font-mono font-medium">{inv.invoice_number}</span>
                          <span className="text-xs text-slate-500 ml-3">Due {fmtDate(inv.due_date)}</span>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono">{fmtINR(inv.outstanding)}</span>
                          <StatusBadge status={inv.status} />
                          {inv.outstanding > 0 && (
                            <Button asChild size="sm" variant="outline">
                              <Link href={`/negotiate?invoiceId=${inv.id}`}>Negotiate</Link>
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </TabsContent>

                  <TabsContent value="negotiations" className="space-y-2 mt-4">
                    {detail.negotiations.length === 0 ? (
                      <p className="text-sm text-slate-500">No negotiations recorded yet.</p>
                    ) : (
                      detail.negotiations.map((n) => (
                        <div key={n.id} className="p-3 border rounded-lg text-sm space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="font-medium">{n.strategy?.strategy_name || "Negotiation"}</span>
                            <div className="flex items-center gap-2">
                              <ProvenanceBadge provenance={n.outcome_provenance} />
                              <Badge variant="outline" className="capitalize">
                                {n.outcome ? n.outcome.replace(/_/g, " ") : "pending"}
                              </Badge>
                            </div>
                          </div>
                          {n.outcome_notes && <p className="text-xs text-slate-600">{n.outcome_notes}</p>}
                        </div>
                      ))
                    )}
                  </TabsContent>

                  <TabsContent value="disputes" className="space-y-2 mt-4">
                    {detail.disputes.length === 0 ? (
                      <p className="text-sm text-slate-500">No disputes on record.</p>
                    ) : (
                      detail.disputes.map((d) => (
                        <div key={d.id} className="p-3 border rounded-lg text-sm space-y-1">
                          <div className="flex items-center justify-between">
                            <Badge variant="outline">{d.category || "unclassified"}</Badge>
                            <StatusBadge status={d.status} />
                          </div>
                          <p className="text-xs text-slate-700">{d.description}</p>
                        </div>
                      ))
                    )}
                  </TabsContent>

                  <TabsContent value="comms" className="space-y-2 mt-4">
                    {detail.communications.length === 0 ? (
                      <p className="text-sm text-slate-500">No communication logs.</p>
                    ) : (
                      detail.communications.map((c) => (
                        <div key={c.id} className="p-3 border rounded-lg text-xs space-y-1">
                          <div className="flex items-center justify-between text-slate-500">
                            <span className="flex items-center gap-1.5 font-medium text-slate-700">
                              <MessageSquare className="h-3.5 w-3.5" />
                              {c.channel.toUpperCase()} · {c.direction} · {c.status.replace(/_/g, " ")}
                            </span>
                            <span>{fmtDate(c.created_at)}</span>
                          </div>
                          <p className="text-slate-700 whitespace-pre-wrap">{c.content}</p>
                        </div>
                      ))
                    )}
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </div>
    </div>
  );
}

export default function BuyersPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-neutral-500">Loading buyer intelligence...</div>}>
      <BuyerIntelligenceInner />
    </Suspense>
  );
}
