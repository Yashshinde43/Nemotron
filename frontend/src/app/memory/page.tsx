"use client";

import React, { useCallback, useEffect, useState } from "react";
import { api, cleanMemoryText, fmtDate } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ProvenanceBadge } from "@/components/status-badges";
import { BrainCircuit, Plus, RefreshCw, Search, Sparkles } from "lucide-react";
import { toast } from "sonner";

type MemoryStatus = {
  configured: boolean;
  base_url: string | null;
  reachable: boolean;
  bank_id: string;
  error: string | null;
};

type MemEvent = {
  id: number;
  buyer_id: number | null;
  buyer: string | null;
  operation: "retain" | "recall" | "reflect";
  bank_id: string;
  event_type: string | null;
  provenance: string | null;
  query_or_content: string;
  tags: string[];
  status: string;
  error: string | null;
  result: {
    count?: number;
    memories?: { id: string; text: string; provenance?: string }[];
    text?: string;
  };
  latency_ms: number;
  created_at: string;
};

type BuyerOpt = { id: number; name: string };

const OP_LABEL: Record<string, { label: string; cls: string }> = {
  retain: { label: "Saved Memory", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  recall: { label: "Recalled", cls: "bg-neutral-100 text-neutral-900 border-neutral-300" },
  reflect: { label: "AI Insight", cls: "bg-violet-50 text-violet-700 border-violet-200" },
};

export default function MemoryInspectorPage() {
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [events, setEvents] = useState<MemEvent[]>([]);
  const [buyers, setBuyers] = useState<BuyerOpt[]>([]);
  const [opFilter, setOpFilter] = useState("all");
  const [buyerFilter, setBuyerFilter] = useState("all");

  const [qBuyerId, setQBuyerId] = useState<number>(0);
  const [query, setQuery] = useState("What payment habits, preferred channel, and past outcomes do we know?");
  const [recallOut, setRecallOut] = useState<{ memories: { id: string; text: string; provenance: string | null }[] } | null>(null);
  const [reflectOut, setReflectOut] = useState<{ text: string } | null>(null);
  const [noteText, setNoteText] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (opFilter !== "all") qs.set("operation", opFilter);
      if (buyerFilter !== "all") qs.set("buyer_id", buyerFilter);
      const [st, evs, bList] = await Promise.all([
        api<MemoryStatus>("/api/memory/status"),
        api<MemEvent[]>(`/api/memory/events?${qs.toString()}`),
        api<BuyerOpt[]>("/api/buyers"),
      ]);
      setStatus(st);
      setEvents(evs);
      setBuyers(bList);
      if (!qBuyerId && bList.length > 0) {
        const abc = bList.find((b) => b.name.includes("ABC")) || bList[0];
        setQBuyerId(abc.id);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load AI Memory");
    }
  }, [opFilter, buyerFilter, qBuyerId]);

  useEffect(() => {
    load();
  }, [load]);

  async function runRecall() {
    if (!qBuyerId) return;
    setBusy(true);
    try {
      const res = await api<{ memories: { id: string; text: string; provenance: string | null }[] }>("/api/memory/recall", {
        method: "POST",
        body: JSON.stringify({ buyer_id: qBuyerId, query }),
      });
      setRecallOut(res);
      toast.success(`Found ${res.memories.length} relevant memories`);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Recall failed");
    } finally {
      setBusy(false);
    }
  }

  async function runReflect() {
    if (!qBuyerId) return;
    setBusy(true);
    try {
      const res = await api<{ text: string }>("/api/memory/reflect", {
        method: "POST",
        body: JSON.stringify({ buyer_id: qBuyerId, query }),
      });
      setReflectOut(res);
      toast.success("Generated customer insight");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Reflect failed");
    } finally {
      setBusy(false);
    }
  }

  async function runRetainNote(e: React.FormEvent) {
    e.preventDefault();
    if (!qBuyerId || !noteText.trim()) return;
    setBusy(true);
    try {
      await api("/api/memory/retain", {
        method: "POST",
        body: JSON.stringify({
          buyer_id: qBuyerId,
          content: noteText,
          event_type: "note",
          provenance: "user_reported",
        }),
      });
      toast.success("Note saved to Hindsight Memory");
      setNoteText("");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2.5 text-neutral-900">
            <BrainCircuit className="h-6 w-6 text-neutral-900" />
            AI Memory Inspector
          </h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            See everything PayWise remembers about your customers and test live Hindsight recall.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={load} className="gap-1.5 bg-white rounded-xl h-9 px-3.5 text-sm">
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </Button>
      </div>

      {/* Connection Status */}
      {status && (
        <Alert
          variant={status.reachable ? "default" : "destructive"}
          className={`rounded-2xl ${status.reachable ? "border-emerald-200 bg-emerald-50/70" : ""}`}
        >
          <BrainCircuit className="h-4 w-4" />
          <AlertTitle className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            Hindsight Memory Bank: <code className="font-mono text-xs bg-white/80 px-2 py-0.5 rounded">{status.bank_id}</code>
            {status.reachable ? (
              <Badge className="bg-emerald-600 text-xs">Connected</Badge>
            ) : (
              <Badge variant="destructive" className="text-xs">Disconnected</Badge>
            )}
          </AlertTitle>
          <AlertDescription className="text-sm mt-1">
            {status.reachable
              ? `Connected to ${status.base_url}. Every customer interaction is saved and recalled directly from Hindsight.`
              : `Hindsight is not reachable (${status.error}). Add HINDSIGHT_BASE_URL and HINDSIGHT_API_KEY in backend/.env.`}
          </AlertDescription>
        </Alert>
      )}

      {/* Interactive Query & Save Note */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle className="text-base font-semibold">Ask Customer Memory</CardTitle>
            <CardDescription className="text-sm">
              Search what PayWise knows about a specific buyer
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label className="text-sm font-medium">Customer</Label>
              <Select value={String(qBuyerId || "")} onValueChange={(v) => setQBuyerId(Number(v))}>
                <SelectTrigger className="mt-1.5 h-10 text-sm">
                  <SelectValue placeholder="Choose customer..." />
                </SelectTrigger>
                <SelectContent>
                  {buyers.map((b) => (
                    <SelectItem key={b.id} value={String(b.id)} className="text-sm">
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-sm font-medium">Question</Label>
              <Input value={query} onChange={(e) => setQuery(e.target.value)} className="mt-1.5 h-10 text-sm" />
            </div>
            <div className="flex gap-2.5">
              <Button onClick={runRecall} disabled={busy || !qBuyerId} className="gap-1.5 bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg text-sm">
                <Search className="h-4 w-4" /> Recall Memories
              </Button>
              <Button onClick={runReflect} disabled={busy || !qBuyerId} variant="outline" className="gap-1.5 rounded-lg text-sm">
                <Sparkles className="h-4 w-4" /> Summarise Insight
              </Button>
            </div>

            {reflectOut && (
              <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 text-sm whitespace-pre-wrap leading-relaxed">
                <div className="font-semibold text-neutral-900 mb-1">AI Summary</div>
                {reflectOut.text}
              </div>
            )}
            {recallOut && (
              <div className="space-y-2.5 pt-2">
                <div className="text-sm font-semibold text-neutral-800">
                  Found {recallOut.memories.length} Memories
                </div>
                {recallOut.memories.map((m) => (
                  <div key={m.id} className="p-3.5 rounded-xl border border-neutral-200 bg-neutral-50/50 text-sm space-y-1.5">
                    <ProvenanceBadge provenance={m.provenance} />
                    <p className="text-neutral-700 leading-relaxed">{cleanMemoryText(m.text)}</p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle className="text-base font-semibold">Teach PayWise a New Note</CardTitle>
            <CardDescription className="text-sm">
              Save a payment habit or preference (e.g. &ldquo;Pays on the 28th of every month&rdquo;)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={runRetainNote} className="space-y-4">
              <Textarea
                rows={5}
                required
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="e.g. Spoke to Rajesh on phone; their finance team processes vendor payouts on the 28th of every month."
                className="text-sm leading-relaxed rounded-xl"
              />
              <Button type="submit" disabled={busy || !qBuyerId} className="gap-1.5 bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg text-sm">
                <Plus className="h-4 w-4" /> Save to AI Memory
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Friendly Memory Timeline */}
      <Card>
        <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-4">
          <div>
            <CardTitle className="text-base font-semibold">Memory Activity Log ({events.length})</CardTitle>
            <CardDescription className="text-sm">
              Clear record of every memory saved, recalled, or summarised
            </CardDescription>
          </div>
          <div className="flex gap-2.5">
            <Select value={opFilter} onValueChange={setOpFilter}>
              <SelectTrigger className="w-36 h-9 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Activity</SelectItem>
                <SelectItem value="retain">Saved</SelectItem>
                <SelectItem value="recall">Recalled</SelectItem>
                <SelectItem value="reflect">Insights</SelectItem>
              </SelectContent>
            </Select>
            <Select value={buyerFilter} onValueChange={setBuyerFilter}>
              <SelectTrigger className="w-48 h-9 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Customers</SelectItem>
                {buyers.map((b) => (
                  <SelectItem key={b.id} value={String(b.id)}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {events.length === 0 && (
            <p className="text-sm text-neutral-500 py-4 text-center">No memory activity recorded yet.</p>
          )}
          {events.map((ev) => {
            const opInfo = OP_LABEL[ev.operation] || { label: ev.operation, cls: "bg-neutral-100 text-neutral-700" };
            return (
              <div key={ev.id} className="p-4 rounded-xl border border-neutral-200 bg-neutral-50/40 text-sm space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className={`${opInfo.cls} text-xs font-semibold`}>
                      {opInfo.label}
                    </Badge>
                    {ev.buyer && <span className="font-semibold text-neutral-900">{ev.buyer}</span>}
                    <ProvenanceBadge provenance={ev.provenance} />
                    {ev.status !== "success" && (
                      <Badge variant="destructive" className="text-xs">
                        {ev.status}
                      </Badge>
                    )}
                  </div>
                  <span className="text-xs text-neutral-400 tabular-nums">
                    {ev.latency_ms}ms · {fmtDate(ev.created_at)}
                  </span>
                </div>

                <p className="text-neutral-700 leading-relaxed">{cleanMemoryText(ev.query_or_content)}</p>

                {ev.error && <p className="text-rose-600 text-xs font-mono">Error: {ev.error}</p>}

                {ev.operation === "recall" && ev.result?.count != null && (
                  <div className="text-xs font-medium text-neutral-700">
                    Retrieved {ev.result.count} matching {ev.result.count === 1 ? "memory" : "memories"}
                  </div>
                )}

                {ev.operation === "reflect" && ev.result?.text && (
                  <div className="p-3 rounded-lg bg-neutral-100/70 border border-neutral-200 text-sm text-neutral-800 leading-relaxed">
                    {ev.result.text}
                  </div>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
