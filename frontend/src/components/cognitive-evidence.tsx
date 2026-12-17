"use client";

import React, { useState } from "react";
import { Info, Database, Sparkles, FileText } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { ProvenanceBadge } from "@/components/status-badges";
import { cleanMemoryText } from "@/lib/api";

export type EvidenceItem = {
  source: string;
  content: string;
  provenance?: string | null;
  meta?: string | null;
};

export function CognitiveEvidence({
  title,
  reasoning,
  evidence,
  compact = false,
  inlineNote = false,
}: {
  title: string;
  reasoning: string;
  evidence: EvidenceItem[];
  compact?: boolean;
  inlineNote?: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {inlineNote ? (
          <button
            type="button"
            title="Inspect full reasoning & backing sources"
            className="inline-flex items-start gap-1.5 text-left text-xs text-neutral-500 hover:text-neutral-900 transition-colors cursor-pointer group"
          >
            <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-neutral-400 group-hover:text-neutral-900" />
            <span className="line-clamp-1">{reasoning}</span>
          </button>
        ) : (
          <button
            type="button"
            title={reasoning}
            aria-label="Inspect AI reasoning and backing data"
            className={`inline-flex items-center justify-center rounded-md text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer ${
              compact ? "h-6 w-6" : "h-7 w-7"
            }`}
          >
            <Info className="h-3.5 w-3.5 shrink-0" />
          </button>
        )}
      </DialogTrigger>
      <DialogContent className="max-w-xl bg-white border-neutral-200">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-neutral-900">
            <Sparkles className="h-4 w-4 text-neutral-900" />
            Cognitive Decisioning · {title}
          </DialogTitle>
          <DialogDescription className="text-sm text-neutral-500">
            Transparent reasoning and the exact underlying data backing this AI output.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-2 max-h-[70vh] overflow-y-auto pr-1">
          {/* Reasoning */}
          <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-4 space-y-1.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
              AI Reasoning
            </div>
            <p className="text-sm text-neutral-900 leading-relaxed">{reasoning}</p>
          </div>

          {/* Backing Sources */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-neutral-500 flex items-center gap-1.5">
              <Database className="h-3.5 w-3.5" />
              Backing Data Sources ({evidence.length})
            </div>

            {evidence.length === 0 ? (
              <div className="rounded-xl border border-dashed border-neutral-200 p-4 text-sm text-neutral-500">
                No external historical memories were used; decision is based on current invoice rules only.
              </div>
            ) : (
              evidence.map((item, idx) => (
                <div key={idx} className="rounded-xl border border-neutral-200 bg-white p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="bg-neutral-100 text-neutral-800 border-neutral-200 text-xs font-medium">
                        <FileText className="h-3 w-3 mr-1" />
                        {item.source}
                      </Badge>
                      <ProvenanceBadge provenance={item.provenance} />
                    </div>
                    {item.meta && <span className="text-xs text-neutral-400">{item.meta}</span>}
                  </div>
                  <p className="text-sm text-neutral-700 leading-relaxed">
                    {cleanMemoryText(item.content)}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
