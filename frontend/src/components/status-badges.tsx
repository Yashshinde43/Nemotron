"use client";

import { Badge } from "@/components/ui/badge";
import { CheckCircle2, AlertTriangle, Clock } from "lucide-react";

export function RiskBadge({ level, score }: { level: string | null | undefined; score?: number | null }) {
  if (!level) return <Badge variant="secondary">N/A</Badge>;
  const cls =
    level === "high"
      ? "bg-rose-100 text-rose-800 border-rose-200"
      : level === "medium"
      ? "bg-amber-100 text-amber-800 border-amber-200"
      : "bg-emerald-100 text-emerald-800 border-emerald-200";
  return (
    <Badge variant="outline" className={`${cls} capitalize font-medium`}>
      {level}
      {score != null ? ` (${score})` : ""}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    paid: "bg-emerald-100 text-emerald-800 border-emerald-200",
    completed: "bg-emerald-100 text-emerald-800 border-emerald-200",
    resolved: "bg-emerald-100 text-emerald-800 border-emerald-200",
    partially_paid: "bg-blue-100 text-blue-800 border-blue-200",
    approved: "bg-neutral-900 text-white border-neutral-900",
    disputed: "bg-rose-100 text-rose-800 border-rose-200",
    defaulted: "bg-rose-100 text-rose-800 border-rose-200",
    missed: "bg-rose-100 text-rose-800 border-rose-200",
    open: "bg-neutral-100 text-neutral-800 border-neutral-200",
    pending: "bg-neutral-100 text-neutral-800 border-neutral-200",
    analyzed: "bg-amber-100 text-amber-800 border-amber-200",
  };
  return (
    <Badge variant="outline" className={`${map[status] || "bg-neutral-100 text-neutral-800 border-neutral-200"} capitalize`}>
      {status.replace(/_/g, " ")}
    </Badge>
  );
}

export function ProvenanceBadge({ provenance }: { provenance: string | null | undefined }) {
  if (!provenance) return null;
  const map: Record<string, { label: string; cls: string }> = {
    verified: { label: "Verified", cls: "bg-emerald-50 text-emerald-700 border-emerald-300" },
    user_reported: { label: "User-Reported", cls: "bg-blue-50 text-blue-700 border-blue-300" },
    simulated: { label: "Simulated Demo", cls: "bg-amber-50 text-amber-700 border-amber-300" },
    ai_prediction: { label: "AI Prediction", cls: "bg-purple-50 text-purple-700 border-purple-300" },
  };
  const info = map[provenance] || { label: provenance, cls: "bg-neutral-50 text-neutral-700 border-neutral-300" };
  return (
    <Badge variant="outline" className={`${info.cls} text-[11px] font-normal`}>
      {info.label}
    </Badge>
  );
}

export type TraceStep = { agent: string; action: string; status: string; summary: string; ms: number };

export function AgentTraceBar({ steps }: { steps?: TraceStep[] }) {
  if (!steps || steps.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {steps.map((s, i) => (
        <div key={i} className="flex items-start gap-2.5 text-xs bg-neutral-50 border border-neutral-200 rounded-lg px-3 py-2">
          {s.status === "ok" ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-neutral-800">
                {s.agent} <span className="text-neutral-400 font-normal">· {s.action}</span>
              </span>
              <span className="text-neutral-400 flex items-center gap-1 shrink-0 tabular-nums">
                <Clock className="h-3 w-3" /> {s.ms}ms
              </span>
            </div>
            <p className="text-neutral-600 mt-0.5">{s.summary}</p>
          </div>
        </div>
      ))}
    </div>
  );
}
