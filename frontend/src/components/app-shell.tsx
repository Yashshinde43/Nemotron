"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  BrainCircuit,
  ChevronDown,
  FileText,
  Handshake,
  LayoutDashboard,
  Menu,
  MessageSquareText,
  Plus,
  Scale,
  Search,
  Split,
  TrendingUp,
  Users,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";

type Health = {
  status: string;
  hindsight: { configured: boolean; reachable: boolean; base_url: string | null; error: string | null };
  llm: { configured: boolean; model: string | null };
};

const NAV_ITEMS = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/invoices", label: "Invoices", icon: FileText },
  { href: "/buyers", label: "Buyer Profiles", icon: Users },
  { href: "/negotiate", label: "AI Follow-ups", icon: Handshake },
  { href: "/coach", label: "Negotiation Coach", icon: MessageSquareText },
  { href: "/partial-payments", label: "Installment Plans", icon: Split },
  { href: "/disputes", label: "Disputes", icon: Scale },
  { href: "/cashflow", label: "Cash-Flow", icon: TrendingUp },
  { href: "/memory", label: "AI Memory", icon: BrainCircuit },
];

function SidebarContent({
  pathname,
  health,
  onNavigate,
}: {
  pathname: string;
  health: Health | null;
  onNavigate?: () => void;
}) {
  const memPct = health?.hindsight.reachable ? 82 : health?.hindsight.configured ? 40 : 25;

  return (
    <div className="flex flex-col h-full bg-[#f9f9f8] text-neutral-900 select-none">
      {/* Brand */}
      <div className="px-5 h-16 flex items-center gap-2.5">
        <div className="h-7 w-7 rounded-lg bg-neutral-900 flex items-center justify-center text-white text-xs font-bold">
          PW
        </div>
        <span className="font-semibold text-[17px] tracking-tight text-neutral-900">PayWise</span>
      </div>

      {/* Nav */}
      <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const active = pathname === item.href;
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              className={`flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-[14.5px] transition-colors ${
                active
                  ? "bg-neutral-900 text-white font-medium"
                  : "text-neutral-600 hover:bg-neutral-200/60 hover:text-neutral-900 font-normal"
              }`}
            >
              <Icon className={`h-[17px] w-[17px] shrink-0 ${active ? "text-white" : "text-neutral-500"}`} />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Bottom Status + Profile */}
      <div className="p-3.5 space-y-3">
        <div className="rounded-xl bg-white border border-neutral-200 p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-neutral-800">Hindsight Memory</span>
            <span
              className={`h-2 w-2 rounded-full ${
                health?.hindsight.reachable ? "bg-neutral-900" : health?.hindsight.configured ? "bg-neutral-400" : "bg-neutral-300"
              }`}
            />
          </div>
          <div className="text-xs text-neutral-500">
            {health?.hindsight.reachable
              ? "Cloud Sync Active"
              : health?.llm.configured
              ? `Model: ${health.llm.model?.split("/").pop()}`
              : "Rules Engine Ready"}
          </div>
          <div className="h-1 w-full rounded-full bg-neutral-200 overflow-hidden">
            <div className="h-full rounded-full bg-neutral-900 transition-all" style={{ width: `${memPct}%` }} />
          </div>
          <div className="text-xs text-neutral-500">
            {health?.hindsight.reachable ? "Connected" : "Local Demo Mode"}
          </div>
        </div>

        <div className="flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-neutral-200/50 transition-colors cursor-default">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-full bg-neutral-900 text-white text-xs font-medium flex items-center justify-center shrink-0">
              KP
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-neutral-900 truncate">Kaveri Precision</div>
              <div className="text-xs text-neutral-500">SME Admin</div>
            </div>
          </div>
          <ChevronDown className="h-4 w-4 text-neutral-400 shrink-0" />
        </div>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const searchRef = useRef<HTMLInputElement>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [intentText, setIntentText] = useState("");
  const [routing, setRouting] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    api<Health>("/api/health")
      .then(setHealth)
      .catch(() => setHealth(null));
  }, [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function routeText(text: string) {
    if (!text.trim()) return;
    setRouting(true);
    try {
      const res = await api<{
        intent: string;
        route: string;
        buyer_id: number | null;
        invoice_id: number | null;
        explanation: string;
      }>("/api/orchestrator/route", { method: "POST", body: JSON.stringify({ text }) });
      toast.success(res.explanation);
      const qs = new URLSearchParams();
      if (res.invoice_id) qs.set("invoiceId", String(res.invoice_id));
      if (res.buyer_id) qs.set("buyerId", String(res.buyer_id));
      const q = qs.toString();
      router.push(q ? `${res.route}?${q}` : res.route);
      setIntentText("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not route request");
    } finally {
      setRouting(false);
    }
  }

  return (
    <div className="min-h-screen flex bg-white text-neutral-900">
      {/* Left Sidebar */}
      <aside className="hidden lg:block w-[236px] shrink-0 border-r border-neutral-200 bg-[#f9f9f8] sticky top-0 h-screen">
        <SidebarContent pathname={pathname} health={health} />
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-16 px-4 lg:px-8 bg-white/95 backdrop-blur border-b border-neutral-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-1 max-w-md">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger asChild>
                <Button variant="outline" size="icon" className="lg:hidden shrink-0 rounded-lg" aria-label="Open menu">
                  <Menu className="h-4 w-4" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="p-0 w-[248px]">
                <SidebarContent pathname={pathname} health={health} onNavigate={() => setMobileOpen(false)} />
              </SheetContent>
            </Sheet>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                routeText(intentText);
              }}
              className="relative flex-1"
            >
              <Search className="h-4 w-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                ref={searchRef}
                value={intentText}
                onChange={(e) => setIntentText(e.target.value)}
                disabled={routing}
                placeholder="Jump to any page or buyer (e.g. Negotiate ABC)..."
                className="w-full h-10 pl-10 pr-12 rounded-lg bg-neutral-50 border border-neutral-200 text-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:bg-white focus:border-neutral-900"
              />
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium text-neutral-400 bg-white border border-neutral-200 rounded absolute right-2.5 top-1/2 -translate-y-1/2">
                ⌘K
              </kbd>
            </form>
          </div>

          <div className="flex items-center gap-2.5">
            <Button
              asChild
              className="bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg h-10 px-4 text-sm font-medium gap-1.5"
            >
              <Link href="/negotiate">
                <Plus className="h-4 w-4" /> New Follow-up
              </Link>
            </Button>

            <Tooltip>
              <TooltipTrigger asChild>
                <Link
                  href="/disputes"
                  className="hidden sm:flex relative h-9 w-9 rounded-lg bg-white border border-neutral-200 items-center justify-center text-neutral-600 hover:border-neutral-900 hover:text-neutral-900 transition-colors"
                >
                  <Bell className="h-4 w-4" />
                  <span className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-neutral-900" />
                </Link>
              </TooltipTrigger>
              <TooltipContent>Active Payment Disputes</TooltipContent>
            </Tooltip>

            <Link
              href="/buyers"
              className="flex items-center gap-1.5 pl-1 pr-1.5 py-1 rounded-lg hover:bg-neutral-100 transition-colors"
            >
              <div className="h-8 w-8 rounded-full bg-neutral-900 text-white text-xs font-medium flex items-center justify-center">
                KP
              </div>
              <ChevronDown className="h-3.5 w-3.5 text-neutral-400 hidden sm:block" />
            </Link>
          </div>
        </header>

        <main className="flex-1 p-5 lg:p-8 min-w-0">{children}</main>
      </div>
    </div>
  );
}
