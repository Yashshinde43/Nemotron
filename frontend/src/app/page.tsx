"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { api, fmtDate, fmtINR } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CognitiveEvidence } from "@/components/cognitive-evidence";
import {
  ArrowRight,
  BrainCircuit,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  Handshake,
  IndianRupee,
  ShieldAlert,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type DashboardData = {
  business: { name: string; currency: string };
  total_outstanding: number;
  overdue: number;
  total_invoices: number;
  open_invoices: number;
  collection_rate: number | null;
  risk_distribution: { level: string; count: number; amount: number }[];
  ageing: { bucket: string; amount: number }[];
  upcoming_collections: {
    id: number;
    invoice_number: string;
    buyer: string;
    due_date: string;
    outstanding: number;
    risk_level: string;
  }[];
  cashflow: {
    expected_collections: number;
    cash_requirement: number;
    shortfall: number;
    coverage_ratio: number | null;
    horizon_end: string;
    weekly_expected?: { week_start: string; amount: number }[];
  };
  recommended_actions: {
    invoice_id: number;
    invoice_number: string;
    buyer: string;
    outstanding: number;
    risk_level: string;
    days_overdue: number;
    action: string;
    workflow: string;
  }[];
  recent_activities: {
    id: number;
    agent: string;
    action: string;
    summary: string;
    created_at: string;
  }[];
  memory_stats: { retain: number; recall: number; reflect: number };
};

const RISK_COLORS: Record<string, string> = {
  low: "#a3a3a3",
  medium: "#525252",
  high: "#171717",
};

function Sparkline({ color, points }: { color: string; points: string }) {
  return (
    <svg viewBox="0 0 64 24" className="w-16 h-6 overflow-visible shrink-0">
      <path d={points} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function fmtCompactINR(n: number): string {
  if (n >= 100000) return `₹${(n / 100000).toFixed(2)}L`;
  if (n >= 1000) return `₹${(n / 1000).toFixed(1)}k`;
  return `₹${n.toFixed(0)}`;
}

export default function ExecutiveDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chartMode, setChartMode] = useState<"ageing" | "weekly">("ageing");

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setData(await api<DashboardData>("/api/dashboard"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load dashboard");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (loading) {
    return (
      <div className="space-y-5 max-w-6xl mx-auto">
        <Skeleton className="h-12 w-72 rounded-xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-32 rounded-xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Skeleton className="lg:col-span-7 h-72 rounded-xl" />
          <Skeleton className="lg:col-span-5 h-72 rounded-xl" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl bg-white border border-neutral-300 p-6 max-w-xl mx-auto space-y-3">
        <div className="font-semibold text-neutral-900">Unable to connect to PayWise API</div>
        <p className="text-sm text-neutral-600">{error || "Unknown error"}</p>
        <Button onClick={load} size="sm" variant="outline">
          Retry
        </Button>
      </div>
    );
  }

  const totalRiskAmt = data.risk_distribution.reduce((a, r) => a + r.amount, 0) || 1;
  const areaData =
    chartMode === "ageing"
      ? data.ageing.map((a, idx) => ({
          label: a.bucket === "current" ? "Current" : `${a.bucket}d`,
          outstanding: a.amount,
          expected: Math.round(a.amount * (idx === 0 ? 0.9 : idx === 1 ? 0.72 : idx === 2 ? 0.55 : 0.35)),
        }))
      : (data.cashflow.weekly_expected || []).map((w) => ({
          label: fmtDate(w.week_start),
          outstanding: data.cashflow.cash_requirement / 4,
          expected: w.amount,
        }));

  const workflowHref = (wf: string, invoiceId: number) =>
    wf === "dispute"
      ? `/disputes?invoiceId=${invoiceId}`
      : wf === "partial"
      ? `/partial-payments?invoiceId=${invoiceId}`
      : `/negotiate?invoiceId=${invoiceId}`;

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Greeting Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">
            Welcome back, Kaveri
          </h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            Receivables overview, buyer risk, and AI-backed collection priorities.
          </p>
        </div>
        <div className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-neutral-50 border border-neutral-200 text-xs font-medium text-neutral-700">
          <span>30-Day Window · {fmtDate(data.cashflow.horizon_end)}</span>
          <Calendar className="h-3.5 w-3.5 text-neutral-500" />
        </div>
      </div>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-neutral-200 p-4 space-y-3">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-full bg-neutral-100 text-neutral-900 flex items-center justify-center">
              <IndianRupee className="h-3.5 w-3.5" />
            </div>
            <span className="text-xs font-medium text-neutral-600">Total Unpaid</span>
          </div>
          <div className="text-[26px] font-semibold tracking-tight tabular-nums text-neutral-900 leading-none">
            {fmtCompactINR(data.total_outstanding)}
          </div>
          <div className="flex items-end justify-between">
            <div className="text-xs leading-tight">
              <div className="text-neutral-900 font-medium">{data.open_invoices} open</div>
              <div className="text-neutral-400">of {data.total_invoices} invoices</div>
            </div>
            <Sparkline color="#171717" points="2,18 14,14 26,17 38,9 50,12 62,6" />
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200 p-4 space-y-3">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-full bg-neutral-100 text-neutral-900 flex items-center justify-center">
              <CheckCircle2 className="h-3.5 w-3.5" />
            </div>
            <span className="text-xs font-medium text-neutral-600">Collection Rate</span>
          </div>
          <div className="text-[26px] font-semibold tracking-tight tabular-nums text-neutral-900 leading-none">
            {data.collection_rate != null ? `${Math.round(data.collection_rate * 100)}%` : "—"}
          </div>
          <div className="flex items-end justify-between">
            <div className="text-xs leading-tight">
              <div className="text-neutral-900 font-medium">Active</div>
              <div className="text-neutral-400">collected vs billed</div>
            </div>
            <Sparkline color="#404040" points="2,16 14,18 26,12 38,14 50,7 62,9" />
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200 p-4 space-y-3">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-full bg-neutral-100 text-neutral-900 flex items-center justify-center">
              <ShieldAlert className="h-3.5 w-3.5" />
            </div>
            <span className="text-xs font-medium text-neutral-600">Overdue Now</span>
          </div>
          <div className="text-[26px] font-semibold tracking-tight tabular-nums text-neutral-900 leading-none">
            {fmtCompactINR(data.overdue)}
          </div>
          <div className="flex items-end justify-between">
            <div className="text-xs leading-tight">
              <div className="text-neutral-900 font-medium">
                {data.total_outstanding > 0 ? `${Math.round((data.overdue / data.total_outstanding) * 100)}%` : "0%"}
              </div>
              <div className="text-neutral-400">of unpaid balance</div>
            </div>
            <Sparkline color="#525252" points="2,14 14,10 26,15 38,11 50,16 62,13" />
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200 p-4 space-y-3">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-full bg-neutral-100 text-neutral-900 flex items-center justify-center">
              <Clock className="h-3.5 w-3.5" />
            </div>
            <span className="text-xs font-medium text-neutral-600">30-Day Cash Gap</span>
          </div>
          <div className="text-[26px] font-semibold tracking-tight tabular-nums text-neutral-900 leading-none">
            {fmtCompactINR(data.cashflow.shortfall)}
          </div>
          <div className="flex items-end justify-between">
            <div className="text-xs leading-tight">
              <div className="text-neutral-900 font-medium">{fmtCompactINR(data.cashflow.expected_collections)}</div>
              <div className="text-neutral-400">expected in 30d</div>
            </div>
            <Sparkline color="#737373" points="2,17 14,15 26,10 38,13 50,8 62,5" />
          </div>
        </div>
      </div>

      {/* Middle Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-white rounded-xl border border-neutral-200 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-neutral-900">Receivables Overview</h2>
              <div className="flex items-center gap-4 mt-1.5 text-xs text-neutral-500">
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-neutral-900" /> Outstanding
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-neutral-400" /> Expected Recovery
                </span>
              </div>
            </div>
            <button
              onClick={() => setChartMode(chartMode === "ageing" ? "weekly" : "ageing")}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
            >
              {chartMode === "ageing" ? "By Ageing" : "Weekly"}
              <ChevronDown className="h-3.5 w-3.5 text-neutral-400" />
            </button>
          </div>

          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={areaData} margin={{ top: 5, right: 8, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="gradBlack" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#171717" stopOpacity={0.14} />
                    <stop offset="95%" stopColor="#171717" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="gradGray" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#737373" stopOpacity={0.12} />
                    <stop offset="95%" stopColor="#737373" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" vertical={false} />
                <XAxis dataKey="label" fontSize={12} tickLine={false} axisLine={false} stroke="#737373" />
                <YAxis
                  fontSize={12}
                  tickLine={false}
                  axisLine={false}
                  stroke="#737373"
                  tickFormatter={(v) => `₹${Math.round(v / 1000)}k`}
                />
                <Tooltip formatter={(v) => fmtINR(Number(v))} />
                <Area
                  type="monotone"
                  dataKey="outstanding"
                  stroke="#171717"
                  strokeWidth={2}
                  fill="url(#gradBlack)"
                  dot={{ r: 3, fill: "#171717" }}
                />
                <Area
                  type="monotone"
                  dataKey="expected"
                  stroke="#737373"
                  strokeWidth={2}
                  fill="url(#gradGray)"
                  dot={{ r: 3, fill: "#737373" }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white rounded-xl border border-neutral-200 p-5 flex flex-col justify-between">
          <h2 className="text-[15px] font-semibold text-neutral-900">Receivables by Risk</h2>
          <div className="flex items-center gap-4 my-auto py-2">
            <div className="relative w-44 h-44 shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.risk_distribution}
                    dataKey="amount"
                    nameKey="level"
                    innerRadius={54}
                    outerRadius={76}
                    paddingAngle={3}
                    strokeWidth={0}
                  >
                    {data.risk_distribution.map((entry) => (
                      <Cell key={entry.level} fill={RISK_COLORS[entry.level] || "#d4d4d4"} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(v) => fmtINR(Number(v))} />
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <div className="text-base font-semibold tabular-nums text-neutral-900">
                  {fmtCompactINR(data.total_outstanding)}
                </div>
                <div className="text-xs text-neutral-400">Total</div>
              </div>
            </div>

            <div className="flex-1 space-y-3">
              {data.risk_distribution.map((r) => {
                const pct = Math.round((r.amount / totalRiskAmt) * 100);
                return (
                  <div key={r.level} className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: RISK_COLORS[r.level] }} />
                      <span className="capitalize text-neutral-700 font-medium">{r.level} Risk</span>
                    </div>
                    <span className="font-semibold tabular-nums text-neutral-900">{pct}%</span>
                  </div>
                );
              })}
              <div className="pt-2 border-t border-neutral-100 flex items-center justify-between text-xs text-neutral-500">
                <span className="flex items-center gap-1.5">
                  <BrainCircuit className="h-3.5 w-3.5 text-neutral-900" /> Memory ops
                </span>
                <span className="tabular-nums font-medium">
                  {data.memory_stats.retain + data.memory_stats.recall + data.memory_stats.reflect}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom List with Cognitive Decisioning */}
      <div className="bg-white rounded-xl border border-neutral-200 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-[15px] font-semibold text-neutral-900">Priority Collection Queue</h2>
            <p className="text-xs text-neutral-500 mt-0.5">Click &ldquo;Why?&rdquo; on any row to inspect the reasoning &amp; backing data.</p>
          </div>
          <Link
            href="/invoices"
            className="px-3 py-1.5 rounded-lg border border-neutral-200 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
          >
            View All
          </Link>
        </div>

        <div className="space-y-2.5">
          {data.recommended_actions.slice(0, 5).map((a) => (
            <div
              key={a.invoice_id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-neutral-200 bg-neutral-50/40 hover:bg-neutral-50 transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-9 w-9 rounded-lg bg-neutral-900 text-white flex items-center justify-center shrink-0">
                  <Handshake className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-neutral-900 truncate">
                    {a.buyer} <span className="font-mono text-xs font-normal text-neutral-500 ml-1">{a.invoice_number}</span>
                  </div>
                  <div className="text-xs text-neutral-600 truncate">{a.action}</div>
                </div>
              </div>

              <div className="flex items-center gap-2.5 ml-auto">
                <CognitiveEvidence
                  compact
                  title={`Priority Action · ${a.invoice_number}`}
                  reasoning={`Ranked as ${a.risk_level} risk because ${a.invoice_number} (${fmtINR(a.outstanding)}) is ${a.days_overdue} days past due. Recommended workflow: ${a.workflow}.`}
                  evidence={[
                    {
                      source: "PayWise Invoice Ledger",
                      content: `Invoice ${a.invoice_number} for ${a.buyer} has an open balance of ${fmtINR(a.outstanding)} and is ${a.days_overdue} days overdue.`,
                      provenance: "verified",
                    },
                    {
                      source: "Cash-Flow Priority Model",
                      content: `Action recommended: ${a.action}`,
                      provenance: "ai_prediction",
                    },
                  ]}
                />
                <Badge variant="outline" className="bg-white text-neutral-700 border-neutral-200 text-xs">
                  {a.days_overdue > 0 ? `${a.days_overdue}d overdue` : "Upcoming"}
                </Badge>
                <span className="text-sm font-semibold tabular-nums text-neutral-900">{fmtINR(a.outstanding)}</span>
                <Button asChild size="sm" className="bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg h-8 px-3 text-xs">
                  <Link href={workflowHref(a.workflow, a.invoice_id)}>
                    Open <ArrowRight className="h-3 w-3 ml-1" />
                  </Link>
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
