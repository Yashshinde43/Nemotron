"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, fmtDate, fmtINR } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { RiskBadge, StatusBadge } from "@/components/status-badges";
import { Plus, IndianRupee, Handshake, Search } from "lucide-react";
import { toast } from "sonner";

type InvoiceRow = {
  id: number;
  invoice_number: string;
  buyer_id: number;
  buyer: string;
  description: string | null;
  issue_date: string;
  due_date: string;
  amount: number;
  paid: number;
  outstanding: number;
  status: string;
  days_overdue: number;
  ageing_bucket: string;
  risk_level: string | null;
  risk_score: number | null;
};

type BuyerOption = { id: number; name: string };

export default function InvoicesPage() {
  const [rows, setRows] = useState<InvoiceRow[]>([]);
  const [buyers, setBuyers] = useState<BuyerOption[]>([]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [loading, setLoading] = useState(true);

  // Create invoice modal
  const [openCreate, setOpenCreate] = useState(false);
  const [invNum, setInvNum] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [amount, setAmount] = useState("");
  const [issueDate, setIssueDate] = useState(new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState(new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10));
  const [desc, setDesc] = useState("");
  const [saving, setSaving] = useState(false);

  // Record payment modal
  const [payInv, setPayInv] = useState<InvoiceRow | null>(null);
  const [payAmt, setPayAmt] = useState("");
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payRef, setPayRef] = useState("");
  const [payProv, setPayProv] = useState("user_reported");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set("q", q.trim());
      if (status !== "all") qs.set("status", status);
      if (overdueOnly) qs.set("overdue_only", "true");
      const [invData, buyerData] = await Promise.all([
        api<InvoiceRow[]>(`/api/invoices?${qs.toString()}`),
        api<BuyerOption[]>("/api/buyers"),
      ]);
      setRows(invData);
      setBuyers(buyerData);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load invoices");
    } finally {
      setLoading(false);
    }
  }, [q, status, overdueOnly]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api<{ invoice_number: string; buyer: string; buyer_created: boolean }>("/api/invoices", {
        method: "POST",
        body: JSON.stringify({
          invoice_number: invNum,
          buyer_name: buyerName,
          amount: Number(amount),
          issue_date: issueDate,
          due_date: dueDate,
          description: desc || null,
        }),
      });
      toast.success(
        `Created ${res.invoice_number} for ${res.buyer}${res.buyer_created ? " (new buyer)" : " (matched existing buyer)"}`
      );
      setOpenCreate(false);
      setInvNum("");
      setBuyerName("");
      setAmount("");
      setDesc("");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create invoice");
    } finally {
      setSaving(false);
    }
  }

  async function handlePayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payInv) return;
    setSaving(true);
    try {
      const res = await api<{ memory: { retained: boolean } }>(`/api/invoices/${payInv.id}/payments`, {
        method: "POST",
        body: JSON.stringify({
          amount: Number(payAmt),
          paid_on: payDate,
          reference: payRef,
          provenance: payProv,
        }),
      });
      toast.success(
        `Payment recorded${res.memory?.retained ? " & retained in Hindsight" : ""}`
      );
      setPayInv(null);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Payment failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">Invoice Management</h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            Track ageing, record payments with provenance, and launch AI negotiations
          </p>
        </div>

        <Dialog open={openCreate} onOpenChange={setOpenCreate}>
          <DialogTrigger asChild>
            <Button className="bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg gap-1.5">
              <Plus className="h-4 w-4" /> New Invoice
            </Button>
          </DialogTrigger>
          <DialogContent>
            <form onSubmit={handleCreate}>
              <DialogHeader>
                <DialogTitle>Create Invoice</DialogTitle>
                <DialogDescription>
                  Enter an existing buyer name (e.g. ABC Manufacturing) to link automatically, or a new one.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3 py-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Invoice Number</Label>
                    <Input required value={invNum} onChange={(e) => setInvNum(e.target.value)} placeholder="INV-2026-140" />
                  </div>
                  <div>
                    <Label>Amount (₹)</Label>
                    <Input required type="number" step="0.01" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="250000" />
                  </div>
                </div>
                <div>
                  <Label>Buyer Name</Label>
                  <Input
                    required
                    list="buyer-suggestions"
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                    placeholder="ABC Manufacturing Pvt Ltd"
                  />
                  <datalist id="buyer-suggestions">
                    {buyers.map((b) => (
                      <option key={b.id} value={b.name} />
                    ))}
                  </datalist>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Issue Date</Label>
                    <Input required type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
                  </div>
                  <div>
                    <Label>Due Date</Label>
                    <Input required type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                  </div>
                </div>
                <div>
                  <Label>Description</Label>
                  <Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Goods / PO reference" />
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpenCreate(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? "Saving..." : "Create Invoice"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="pt-5 flex flex-wrap items-center gap-4">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search invoice number, buyer or description..."
              className="pl-9"
            />
          </div>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="w-44">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="partially_paid">Partially Paid</SelectItem>
              <SelectItem value="disputed">Disputed</SelectItem>
              <SelectItem value="paid">Paid</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex items-center gap-2">
            <Switch checked={overdueOnly} onCheckedChange={setOverdueOnly} id="overdue-only" />
            <Label htmlFor="overdue-only" className="text-sm cursor-pointer">
              Overdue only
            </Label>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invoices ({rows.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Invoice</TableHead>
                <TableHead>Buyer</TableHead>
                <TableHead>Due Date</TableHead>
                <TableHead>Ageing</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">Outstanding</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Risk</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!loading && rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-8 text-neutral-500">
                    No invoices match your filters.
                  </TableCell>
                </TableRow>
              )}
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs font-medium">{r.invoice_number}</TableCell>
                  <TableCell>
                    <Link href={`/buyers?buyerId=${r.buyer_id}`} className="font-medium hover:underline text-neutral-900">
                      {r.buyer}
                    </Link>
                    {r.description && <div className="text-xs text-neutral-500 truncate max-w-[200px]">{r.description}</div>}
                  </TableCell>
                  <TableCell className="text-xs">{fmtDate(r.due_date)}</TableCell>
                  <TableCell>
                    {r.days_overdue > 0 ? (
                      <Badge variant="outline" className="text-rose-700 border-rose-200 bg-rose-50 text-xs">
                        {r.days_overdue}d ({r.ageing_bucket})
                      </Badge>
                    ) : (
                      <span className="text-xs text-neutral-500">{r.ageing_bucket}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs">{fmtINR(r.amount)}</TableCell>
                  <TableCell className="text-right font-mono text-xs font-semibold">{fmtINR(r.outstanding)}</TableCell>
                  <TableCell>
                    <StatusBadge status={r.status} />
                  </TableCell>
                  <TableCell>
                    <RiskBadge level={r.risk_level} score={r.risk_score} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1.5">
                      {r.outstanding > 0 && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setPayInv(r);
                              setPayAmt(String(r.outstanding));
                              setPayRef(`UTR-${r.invoice_number}-${Date.now().toString().slice(-4)}`);
                            }}
                          >
                            <IndianRupee className="h-3.5 w-3.5 mr-1" /> Pay
                          </Button>
                          <Button asChild size="sm" className="bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg">
                            <Link href={`/negotiate?invoiceId=${r.id}`}>
                              <Handshake className="h-3.5 w-3.5 mr-1" /> Negotiate
                            </Link>
                          </Button>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Record Payment Modal */}
      <Dialog open={!!payInv} onOpenChange={(o) => !o && setPayInv(null)}>
        <DialogContent>
          <form onSubmit={handlePayment}>
            <DialogHeader>
              <DialogTitle>Record Payment – {payInv?.invoice_number}</DialogTitle>
              <DialogDescription>
                Outstanding: {fmtINR(payInv?.outstanding)}. Payment is retained in Hindsight as an experience.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3 py-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Amount (₹)</Label>
                  <Input required type="number" step="0.01" min="1" max={payInv?.outstanding} value={payAmt} onChange={(e) => setPayAmt(e.target.value)} />
                </div>
                <div>
                  <Label>Paid On</Label>
                  <Input required type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
                </div>
              </div>
              <div>
                <Label>Unique Reference (UTR / Cheque No.)</Label>
                <Input required value={payRef} onChange={(e) => setPayRef(e.target.value)} />
              </div>
              <div>
                <Label>Event Provenance</Label>
                <Select value={payProv} onValueChange={setPayProv}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="verified">Verified (bank statement)</SelectItem>
                    <SelectItem value="user_reported">User-reported</SelectItem>
                    <SelectItem value="simulated">Simulated demo event</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPayInv(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Recording..." : "Record Payment"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
