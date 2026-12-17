"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, fmtDate, fmtINR } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RiskBadge } from "@/components/status-badges";
import { Calculator } from "lucide-react";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

type CashflowData = {
  as_of: string;
  horizon_end: string;
  total_outstanding: number;
  expected_collections: number;
  cash_requirement: number;
  shortfall: number;
  coverage_ratio: number | null;
  method: string;
  weekly_expected: { week_start: string; amount: number }[];
  invoices: {
    invoice_id: number;
    invoice_number: string;
    buyer: string;
    outstanding: number;
    expected_date: string;
    expected_date_basis: string;
    probability: number;
    expected_amount: number;
    risk_level: string;
    priority_score: number;
  }[];
};

export default function CashflowPage() {
  const [reqAmt, setReqAmt] = useState("1500000");
  const [horizon, setHorizon] = useState("30");
  const [pLow, setPLow] = useState("0.9");
  const [pMed, setPMed] = useState("0.65");
  const [pHigh, setPHigh] = useState("0.35");
  const [data, setData] = useState<CashflowData | null>(null);
  const [loading, setLoading] = useState(false);

  const run = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<CashflowData>("/api/cashflow/project", {
        method: "POST",
        body: JSON.stringify({
          cash_requirement: Number(reqAmt) || 0,
          horizon_days: Number(horizon) || 30,
          probability_low: Number(pLow),
          probability_medium: Number(pMed),
          probability_high: Number(pHigh),
        }),
      });
      setData(res);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Projection failed");
    } finally {
      setLoading(false);
    }
  }, [reqAmt, horizon, pLow, pMed, pHigh]);

  useEffect(() => {
    run();
  }, [run]);

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">Proactive Cash-Flow Protection</h1>
        <p className="text-sm text-neutral-500 mt-0.5">
          Deterministic collection projections with transparent, configurable assumptions
        </p>
      </div>

      {/* Assumptions */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Cash Requirement &amp; Collection Assumptions</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 sm:grid-cols-6 gap-3 items-end">
          <div className="col-span-2 sm:col-span-1">
            <Label className="text-xs">Cash Needed (₹)</Label>
            <Input type="number" value={reqAmt} onChange={(e) => setReqAmt(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">Horizon (days)</Label>
            <Input type="number" min="7" max="120" value={horizon} onChange={(e) => setHorizon(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">Low Risk Prob</Label>
            <Input type="number" step="0.05" min="0" max="1" value={pLow} onChange={(e) => setPLow(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">Med Risk Prob</Label>
            <Input type="number" step="0.05" min="0" max="1" value={pMed} onChange={(e) => setPMed(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">High Risk Prob</Label>
            <Input type="number" step="0.05" min="0" max="1" value={pHigh} onChange={(e) => setPHigh(e.target.value)} />
          </div>
          <Button onClick={run} disabled={loading} className="bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg gap-1.5">
            <Calculator className="h-4 w-4" /> Recalculate
          </Button>
        </CardContent>
      </Card>

      {data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Open Receivables</CardDescription>
              </CardHeader>
              <CardContent className="text-2xl font-semibold tabular-nums">{fmtINR(data.total_outstanding)}</CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Expected ({horizon}d)</CardDescription>
              </CardHeader>
              <CardContent className="text-2xl font-semibold tabular-nums text-neutral-900">
                {fmtINR(data.expected_collections)}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Cash Requirement</CardDescription>
              </CardHeader>
              <CardContent className="text-2xl font-semibold tabular-nums">{fmtINR(data.cash_requirement)}</CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Projected Shortfall</CardDescription>
              </CardHeader>
              <CardContent className={`text-2xl font-semibold tabular-nums ${data.shortfall > 0 ? "text-rose-600" : "text-emerald-600"}`}>
                {fmtINR(data.shortfall)}
              </CardContent>
            </Card>
          </div>

          {data.weekly_expected.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Expected Weekly Collections</CardTitle>
                <CardDescription>{data.method}</CardDescription>
              </CardHeader>
              <CardContent className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.weekly_expected}>
                    <XAxis dataKey="week_start" fontSize={12} />
                    <YAxis fontSize={12} tickFormatter={(v) => `₹${Math.round(v / 1000)}k`} />
                    <Tooltip formatter={(v) => fmtINR(Number(v))} />
                    <Bar dataKey="amount" fill="#171717" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Prioritised Collection Opportunities</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Invoice</TableHead>
                    <TableHead>Buyer</TableHead>
                    <TableHead className="text-right">Outstanding</TableHead>
                    <TableHead>Expected Date &amp; Basis</TableHead>
                    <TableHead>Risk</TableHead>
                    <TableHead className="text-right">Prob</TableHead>
                    <TableHead className="text-right">Expected</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.invoices.map((r) => (
                    <TableRow key={r.invoice_id}>
                      <TableCell className="font-mono text-xs">{r.invoice_number}</TableCell>
                      <TableCell className="font-medium text-sm">{r.buyer}</TableCell>
                      <TableCell className="text-right font-mono text-xs">{fmtINR(r.outstanding)}</TableCell>
                      <TableCell className="text-xs">
                        <div>{fmtDate(r.expected_date)}</div>
                        <div className="text-neutral-400">{r.expected_date_basis}</div>
                      </TableCell>
                      <TableCell>
                        <RiskBadge level={r.risk_level} />
                      </TableCell>
                      <TableCell className="text-right text-xs">
                        <Badge variant="outline">{Math.round(r.probability * 100)}%</Badge>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs font-semibold">
                        {fmtINR(r.expected_amount)}
                      </TableCell>
                      <TableCell>
                        <Button asChild size="sm" variant="outline">
                          <Link href={`/negotiate?invoiceId=${r.invoice_id}`}>Act</Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
