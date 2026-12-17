"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { API_URL, api, cleanMemoryText, fmtDate, getApiKey } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CognitiveEvidence, EvidenceItem } from "@/components/cognitive-evidence";
import {
  BrainCircuit,
  Check,
  Copy,
  ExternalLink,
  History,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  Play,
  Send,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";

type BuyerOpt = { id: number; name: string; preferred_channel: string };

type CoachMsg = {
  role: "user" | "assistant";
  speaker?: "client" | "me";
  content: string;
  buyerName?: string;
  reasoning?: string;
  evidence?: EvidenceItem[];
  streaming?: boolean;
};

type SavedSession = {
  id: number;
  buyer_id: number | null;
  buyer: string | null;
  content: string;
  status: string;
  created_at: string;
};

type BuyerSummary = {
  id: number;
  name: string;
  contact_name: string | null;
  preferred_channel: string;
  total_open: number;
  open_count: number;
  top_invoice: { invoice_number: string; outstanding: number; days_overdue: number } | null;
  open_disputes_count: number;
  avg_delay_days: number | null;
};

const STARTERS = [
  "ABC Manufacturing says cash is tight until month-end",
  "Delta Auto is withholding payment over a quality claim",
  "Horizon Logistics wants to split their balance",
];

const QUICK_CHIPS = [
  "Cash is tight until month-end",
  "Can we pay next week?",
  "There's a quality issue",
  "Please resend the invoice",
  "We already transferred it",
];

export default function NegotiationCoachPage() {
  const [buyers, setBuyers] = useState<BuyerOpt[]>([]);
  const [buyerId, setBuyerId] = useState<string>("auto");
  const [sessionId, setSessionId] = useState<string>(() => `meet-${Date.now().toString(36)}`);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [sessions, setSessions] = useState<SavedSession[]>([]);

  // Live Google Meet Tab Audio Capture (Client Voice -> Coach) + Mic Capture (Your Voice -> Context Only)
  const [capturingMeet, setCapturingMeet] = useState(false);
  const [pausedMeet, setPausedMeet] = useState(false);
  const [micContextActive, setMicContextActive] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micStatus, setMicStatus] = useState("");
  const [audioLevel, setAudioLevel] = useState(0);
  const [audioStatus, setAudioStatus] = useState("");
  const [callSeconds, setCallSeconds] = useState(0);
  const [buyerSummary, setBuyerSummary] = useState<BuyerSummary | null>(null);
  // Interactive Ello Mascot state (cursor tracking, blinking, click/poke reaction)
  const [eyeOffset, setEyeOffset] = useState({ x: 0, y: 0 });
  const [blinking, setBlinking] = useState(false);
  const [elloMood, setElloMood] = useState<"idle" | "happy" | "wink">("idle");
  const [elloNote, setElloNote] = useState<string>("");
  const mascotRef = useRef<HTMLDivElement>(null);
  const meetStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const micRecorderRef = useRef<MediaRecorder | null>(null);
  const capturingRef = useRef(false);
  const pausedRef = useRef(false);
  const micActiveRef = useRef(false);
  const inFlightRef = useRef(false);
  const buyerIdRef = useRef(buyerId);
  const sessionIdRef = useRef(sessionId);
  const messagesRef = useRef<CoachMsg[]>([]);
  const audioStatusRef = useRef("");
  const endRef = useRef<HTMLDivElement>(null);

  const [messages, setMessages] = useState<CoachMsg[]>([
    {
      role: "assistant",
      content:
        "Click **Start Meet Call** and select your Google Meet tab (with **Share tab audio** checked). I will listen to the **client's speaker audio** to stream what you should say next, and silently listen to **your mic as context** (never recommending on your own voice).",
    },
  ]);

  useEffect(() => {
    buyerIdRef.current = buyerId;
  }, [buyerId]);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    audioStatusRef.current = audioStatus;
  }, [audioStatus]);

  const loadSessions = useCallback(() => {
    api<SavedSession[]>("/api/negotiations/coach/sessions")
      .then(setSessions)
      .catch(() => { });
  }, []);

  useEffect(() => {
    api<BuyerOpt[]>("/api/buyers")
      .then(setBuyers)
      .catch((e) => toast.error(e.message));
    loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (buyerId !== "auto") {
      api<{ summary?: BuyerSummary }>(`/api/negotiations/coach/warm/${buyerId}`, { method: "POST" })
        .then((res) => {
          if (res?.summary) setBuyerSummary(res.summary);
        })
        .catch(() => { });
    } else {
      setBuyerSummary(null);
    }
  }, [buyerId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  useEffect(() => {
    if (!capturingMeet) return;
    const t = setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [capturingMeet]);

  // Natural blinking loop for Ello
  useEffect(() => {
    const t = setInterval(() => {
      setBlinking(true);
      setTimeout(() => setBlinking(false), 150);
    }, 3400);
    return () => clearInterval(t);
  }, []);

  // Cursor-tracking eyes for Ello
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const box = mascotRef.current?.getBoundingClientRect();
      if (!box) return;
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      const dx = Math.max(-5, Math.min(5, (e.clientX - cx) / 45));
      const dy = Math.max(-4, Math.min(4, (e.clientY - cy) / 45));
      setEyeOffset({ x: dx, y: dy });
    };
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, []);

  function pokeEllo() {
    const notes = [
      "Ready for your call!",
      "I'm listening closely.",
      "Got your back!",
      "Click Start Meet Call anytime.",
    ];
    setElloMood((m) => (m === "happy" ? "wink" : "happy"));
    setElloNote(notes[Math.floor(Math.random() * notes.length)]);
    setTimeout(() => setElloMood("idle"), 1100);
    setTimeout(() => setElloNote(""), 2200);
  }

  const consumeSse = useCallback(
    async (res: Response, userLabel?: string) => {
      if (!res.ok || !res.body) {
        const errTxt = await res.text();
        throw new Error(errTxt || `Stream failed (${res.status})`);
      }

      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const json = await res.json();
        if (json.skipped) return;
      }

      if (userLabel) {
        setMessages((prev) => [...prev, { role: "user", content: userLabel }]);
      }

      // Append an empty streaming assistant message that fills token-by-token
      setMessages((prev) => [...prev, { role: "assistant", content: "", streaming: true }]);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n\n");
        buf = lines.pop() || "";

        for (const chunk of lines) {
          const dataLine = chunk
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!dataLine) continue;
          const ev = JSON.parse(dataLine.slice(6));

          if (ev.type === "transcript" && ev.text) {
            setMessages((prev) => {
              const next = [...prev];
              const lastIdx = next.length - 1;
              next.splice(lastIdx, 0, { role: "user", content: `Client: "${ev.text}"` });
              return next;
            });
          } else if (ev.type === "meta") {
            if (ev.session_id) setSessionId(ev.session_id);
            if (ev.buyer && buyerIdRef.current === "auto") setBuyerId(String(ev.buyer.id));
            if (ev.buyer && typeof ev.buyer.total_open === "number") {
              setBuyerSummary(ev.buyer as BuyerSummary);
            }
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last) {
                next[next.length - 1] = {
                  ...last,
                  buyerName: ev.buyer?.name,
                  evidence: ev.evidence,
                  reasoning: ev.reasoning,
                };
              }
              return next;
            });
          } else if (ev.type === "token" && ev.text) {
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last) {
                next[next.length - 1] = { ...last, content: last.content + ev.text };
              }
              return next;
            });
          } else if (ev.type === "done") {
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last) next[next.length - 1] = { ...last, streaming: false };
              return next;
            });
          }
        }
      }
      loadSessions();
    },
    [loadSessions]
  );

  const sendStream = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean || sending) return;
      const history = messages
        .filter((m) => m.speaker !== "me" || m.content.startsWith("You:"))
        .slice(-6)
        .map((m) => ({
          role: m.speaker === "me" ? ("assistant" as const) : m.role,
          content: m.content,
        }));
      setInput("");
      setSending(true);
      try {
        const res = await fetch(`${API_URL}/api/negotiations/coach/stream`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-PayWise-Key": getApiKey(),
          },
          body: JSON.stringify({
            buyer_id: buyerId !== "auto" ? Number(buyerId) : null,
            session_id: sessionId,
            message: clean,
            history,
            fast_mode: true,
          }),
        });
        await consumeSse(res, clean);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Streaming coach failed");
      } finally {
        setSending(false);
      }
    },
    [buyerId, sessionId, messages, sending, consumeSse]
  );

  function togglePauseMeet() {
    const next = !pausedRef.current;
    pausedRef.current = next;
    setPausedMeet(next);
    setAudioStatus(
      next
        ? "Paused · Client audio muted for coach (Meet tab still connected)"
        : "Listening ONLY to Google Meet speaker audio (mic ignored)..."
    );
  }

  function startVadLoop(
    stream: MediaStream,
    opts: {
      threshold: number;
      recRef: React.MutableRefObject<MediaRecorder | null>;
      isEnabled: () => boolean;
      onLevel?: (lvl: number) => void;
      onSpeechStart?: () => void;
      onUtterance: (blob: Blob) => Promise<void>;
    }
  ) {
    const audioCtx = new AudioContext();
    const src = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    const dataArr = new Uint8Array(analyser.frequencyBinCount);

    let speechDetected = false;
    let speechStartedAt = 0;
    let lastSpeechAt = 0;
    let chunkStartedAt = Date.now();
    let discardCurrent = false;

    const meter = setInterval(() => {
      if (!capturingRef.current) {
        clearInterval(meter);
        audioCtx.close().catch(() => { });
        return;
      }
      analyser.getByteFrequencyData(dataArr);
      const avg = dataArr.reduce((a, b) => a + b, 0) / dataArr.length;
      opts.onLevel?.(opts.isEnabled() ? Math.min(100, Math.round(avg * 2.2)) : 0);

      if (!opts.isEnabled()) return;

      const now = Date.now();
      const rec = opts.recRef.current;
      if (!rec || rec.state !== "recording") return;

      if (avg > opts.threshold) {
        if (!speechDetected) {
          speechDetected = true;
          speechStartedAt = now;
          opts.onSpeechStart?.();
        }
        lastSpeechAt = now;
      }

      const silenceAfterSpeech = speechDetected && now - lastSpeechAt >= 950;
      const maxUtterance = speechDetected && now - speechStartedAt >= 12000;
      const idleRollover = !speechDetected && now - chunkStartedAt >= 4500;

      if (silenceAfterSpeech || maxUtterance) {
        discardCurrent = false;
        rec.stop();
      } else if (idleRollover) {
        discardCurrent = true;
        rec.stop();
      }
    }, 100);

    const startChunk = () => {
      if (!capturingRef.current) return;
      const rec = new MediaRecorder(stream, { mimeType: "audio/webm" });
      opts.recRef.current = rec;
      const chunks: BlobPart[] = [];
      speechDetected = false;
      speechStartedAt = 0;
      lastSpeechAt = 0;
      chunkStartedAt = Date.now();
      discardCurrent = false;

      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = async () => {
        const shouldSend = !discardCurrent && opts.isEnabled() && chunks.length > 0 && capturingRef.current;
        if (capturingRef.current) startChunk();
        if (!shouldSend) return;
        await opts.onUtterance(new Blob(chunks, { type: "audio/webm" }));
      };
      rec.start();
    };

    startChunk();
  }

  async function toggleMeetAudioCapture() {
    if (capturingMeet) {
      capturingRef.current = false;
      pausedRef.current = false;
      micActiveRef.current = false;
      setCapturingMeet(false);
      setPausedMeet(false);
      setMicContextActive(false);
      setMicLevel(0);
      setMicStatus("");
      setAudioLevel(0);
      setAudioStatus("");
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      if (micRecorderRef.current && micRecorderRef.current.state !== "inactive") {
        micRecorderRef.current.stop();
      }
      meetStreamRef.current?.getTracks().forEach((t) => t.stop());
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      meetStreamRef.current = null;
      micStreamRef.current = null;
      toast.info("Stopped capturing Google Meet audio");
      return;
    }

    try {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      // Drop video track immediately — we only want the remote Google Meet tab audio!
      display.getVideoTracks().forEach((t) => t.stop());
      const audioTracks = display.getAudioTracks();
      if (audioTracks.length === 0) {
        display.getTracks().forEach((t) => t.stop());
        toast.error('No tab audio detected. Re-try and check "Also share tab audio" for the Google Meet tab.');
        return;
      }

      const audioOnly = new MediaStream(audioTracks);
      meetStreamRef.current = audioOnly;
      capturingRef.current = true;
      pausedRef.current = false;
      setCapturingMeet(true);
      setPausedMeet(false);
      setCallSeconds(0);

      // Also capture user's mic silently as context-only (never triggers recommendations)
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        micStreamRef.current = micStream;
        micActiveRef.current = true;
        setMicContextActive(true);
        setMicStatus("Mic listening (context only)");
        startVadLoop(micStream, {
          threshold: 10,
          recRef: micRecorderRef,
          isEnabled: () => !pausedRef.current && micActiveRef.current,
          onLevel: (lvl) => setMicLevel(lvl),
          onSpeechStart: () => setMicStatus("You speaking · capturing context..."),
          onUtterance: async (blob) => {
            setMicStatus("Transcribing your voice...");
            const form = new FormData();
            form.append("audio", blob, "me.webm");
            form.append("speaker", "me");
            try {
              const res = await fetch(`${API_URL}/api/negotiations/coach/listen`, {
                method: "POST",
                headers: { "X-PayWise-Key": getApiKey() },
                body: form,
              });
              if (!res.ok) return;
              const data = await res.json();
              if (data?.context_only && data?.transcript) {
                setMessages((prev) => [
                  ...prev,
                  { role: "user", speaker: "me", content: `"${data.transcript}"` },
                ]);
                setMicStatus("Your voice saved to context ✓");
                setTimeout(() => {
                  if (capturingRef.current && micActiveRef.current) {
                    setMicStatus("Mic listening (context only)");
                  }
                }, 1800);
                return;
              }
            } catch {
              // ignore mic context errors silently
            }
            if (capturingRef.current && micActiveRef.current) {
              setMicStatus("Mic listening (context only)");
            }
          },
        });
        setAudioStatus("Listening to client (for replies) + your mic (context only)...");
      } catch {
        setMicContextActive(false);
        setAudioStatus("Listening to Google Meet client audio (mic context unavailable)...");
      }

      startVadLoop(audioOnly, {
        threshold: 7,
        recRef: recorderRef,
        isEnabled: () => !pausedRef.current,
        onLevel: (lvl) => setAudioLevel(lvl),
        onSpeechStart: () => {
          if (!inFlightRef.current) setAudioStatus("Client speaking · capturing full sentence...");
        },
        onUtterance: async (blob) => {
          while (inFlightRef.current && capturingRef.current) {
            await new Promise((r) => setTimeout(r, 150));
          }
          if (!capturingRef.current) return;

          inFlightRef.current = true;
          setAudioStatus("Client finished · streaming your reply...");
          const form = new FormData();
          form.append("audio", blob, "meet.webm");
          form.append("speaker", "client");
          if (buyerIdRef.current !== "auto") form.append("buyer_id", buyerIdRef.current);
          form.append("session_id", sessionIdRef.current);
          form.append(
            "history_json",
            JSON.stringify(
              messagesRef.current.slice(-6).map((m) => ({
                role: m.speaker === "me" ? "assistant" : m.role,
                content: m.content,
              }))
            )
          );
          try {
            const res = await fetch(`${API_URL}/api/negotiations/coach/listen`, {
              method: "POST",
              headers: { "X-PayWise-Key": getApiKey() },
              body: form,
            });
            await consumeSse(res);
          } catch {
            // keep listening seamlessly
          } finally {
            inFlightRef.current = false;
            if (capturingRef.current && !pausedRef.current) {
              setAudioStatus(
                micActiveRef.current
                  ? "Listening to client (for replies) + your mic (context only)..."
                  : "Listening to Google Meet client audio..."
              );
            }
          }
        },
      });

      audioTracks[0].onended = () => {
        if (capturingRef.current) toggleMeetAudioCapture();
      };
      toast.success("Live Meet Coach active!");
    } catch {
      toast.error("Screen/Tab audio permission cancelled.");
    }
  }

  function popOutCopilot() {
    const pip = (window as unknown as {
      documentPictureInPicture?: {
        requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
      };
    }).documentPictureInPicture;
    if (!pip) {
      window.open("/coach", "paywise_meet_copilot", "width=440,height=720");
      return;
    }
    pip.requestWindow({ width: 440, height: 530 }).then((pipWin) => {
      const doc = pipWin.document;
      doc.head.innerHTML = `<title>Ello · Live Meet Co-Pilot</title><style>
        *{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;}
        body{margin:0;padding:16px;background:#fafafa;color:#0a0a0a;font-size:14px;line-height:1.5;display:flex;flex-direction:column;gap:10px;min-height:100vh;}
        .hdr{display:flex;justify-content:space-between;align-items:center;padding-bottom:8px;border-bottom:1px solid #e5e5e5;font-weight:700;font-size:13px;color:#0a0a0a;}
        .ello-dot{display:inline-block;width:10px;height:10px;border-radius:999px;background:#0a0a0a;margin-right:6px;}
        .badge{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#0a0a0a;color:#fff;}
        .badge.paused{background:#e5e5e5;color:#525252;}
        .client{background:#ffffff;border:1px solid #e5e5e5;border-radius:18px;padding:10px 13px;font-size:12.5px;color:#404040;}
        .me{background:#f5f5f5;border:1px solid #d4d4d4;border-radius:18px;padding:10px 13px;font-size:12.5px;color:#171717;}
        .say{border:2px solid #0a0a0a;border-radius:22px;padding:15px;background:#ffffff;box-shadow:0 10px 24px rgba(0,0,0,.08);font-size:15.5px;font-weight:600;color:#0a0a0a;}
        .lbl{font-size:10px;text-transform:uppercase;color:#737373;margin-bottom:4px;font-weight:700;letter-spacing:.06em;}
        .actions{display:flex;gap:8px;margin-top:auto;}
        button{cursor:pointer;border-radius:999px;border:1px solid #d4d4d4;background:#fff;color:#0a0a0a;padding:8px 14px;font-size:12px;font-weight:600;}
        button.pri{background:#0a0a0a;color:#fff;border-color:#0a0a0a;}
      </style>`;
      const root = doc.createElement("div");
      doc.body.appendChild(root);
      let lastRendered = "";
      const sync = setInterval(() => {
        const msgs = messagesRef.current;
        const latest = [...msgs].reverse().find((m) => m.role === "assistant");
        const latestClient = [...msgs].reverse().find((m) => m.role === "user" && m.speaker !== "me");
        const latestMe = [...msgs].reverse().find((m) => m.role === "user" && m.speaker === "me");
        const stateLabel = !capturingRef.current ? "Ready" : pausedRef.current ? "Paused" : "Live";
        const key = `${stateLabel}|${latest?.content || ""}|${latestClient?.content || ""}|${latestMe?.content || ""}|${latest?.buyerName || ""}|${micActiveRef.current}`;
        if (key === lastRendered) return;
        lastRendered = key;

        const esc = (s: string) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
        root.innerHTML = `
          <div class="hdr">
            <span><span class="ello-dot"></span>Ello · ${esc(latest?.buyerName || "Meet Co-Pilot")}</span>
            <span class="badge ${pausedRef.current ? "paused" : ""}">${stateLabel}${micActiveRef.current ? " · Mic On" : ""}</span>
          </div>
          ${latestMe ? `<div class="me"><div class="lbl">You (Context)</div>${esc(latestMe.content)}</div>` : ""}
          ${latestClient ? `<div class="client"><div class="lbl">Client Just Said</div>${esc(latestClient.content.replace(/^Client:\s*/, ""))}</div>` : ""}
          <div class="say">
            <div class="lbl" style="color:#0a0a0a;">Say This Now</div>
            ${esc((latest?.content || "Listening for your call...").replace(/\*\*/g, ""))}
          </div>
          <div class="actions">
            <button id="pip-copy" class="pri">Copy Reply</button>
            ${capturingRef.current ? `<button id="pip-pause">${pausedRef.current ? "Resume" : "Pause"}</button>` : ""}
          </div>
        `;
        doc.getElementById("pip-copy")?.addEventListener("click", () => {
          if (latest?.content) navigator.clipboard.writeText(latest.content.replace(/\*\*/g, ""));
        });
        doc.getElementById("pip-pause")?.addEventListener("click", () => {
          togglePauseMeet();
        });
      }, 200);
      pipWin.addEventListener("pagehide", () => clearInterval(sync));
    });
  }

  async function endCallAndSave() {
    if (capturingMeet) await toggleMeetAudioCapture();
    if (buyerId === "auto") return;
    await api("/api/memory/retain", {
      method: "POST",
      body: JSON.stringify({
        buyer_id: Number(buyerId),
        content: `Completed Google Meet call (${Math.floor(callSeconds / 60)}m ${callSeconds % 60}s, session ${sessionId}).`,
        event_type: "negotiation_outcome",
        provenance: "user_reported",
      }),
    }).catch(() => { });
    toast.success("Call saved to Hindsight!");
    loadSessions();
  }

  function copyScript(text: string, idx: number) {
    navigator.clipboard.writeText(text);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1200);
  }

  const fmtTimer = `${String(Math.floor(callSeconds / 60)).padStart(2, "0")}:${String(callSeconds % 60).padStart(2, "0")}`;

  const isSpeakingNow = capturingMeet && !pausedMeet && (audioLevel > 12 || micLevel > 12);

  return (
    <div className="max-w-6xl mx-auto rounded-[32px] p-5 flex flex-col lg:flex-row gap-5 h-[calc(100vh-6.2rem)] border border-neutral-200 bg-neutral-50 shadow-[0_20px_60px_rgba(0,0,0,0.06)] overflow-hidden">
      <style>{`
        @keyframes elloFloat {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-7px); }
        }
        @keyframes elloPulseRing {
          0% { transform: scale(0.95); opacity: 0.65; }
          100% { transform: scale(1.38); opacity: 0; }
        }
        .ello-float { animation: elloFloat 3.4s ease-in-out infinite; }
        .ello-ring { animation: elloPulseRing 1.8s ease-out infinite; }
      `}</style>

      {/* Left Desktop Companion Panel (Interactive Animated B&W Ello + Audio Controls + Buyer Card) */}
      <aside className="w-full lg:w-80 shrink-0 flex flex-col gap-4 rounded-[28px] bg-white border border-neutral-200 p-5 shadow-sm overflow-y-auto">
        {/* Interactive Animated Ello Character */}
        <div className="flex flex-col items-center text-center pt-1 relative">
          {elloNote && (
            <div className="mb-1 px-3 py-1 rounded-full bg-neutral-900 text-white text-[11px] font-medium shadow-md animate-bounce">
              {elloNote}
            </div>
          )}

          <div
            ref={mascotRef}
            onClick={pokeEllo}
            title="Click Ello!"
            className="relative flex items-center justify-center w-28 h-28 cursor-pointer select-none group"
          >
            {/* Expanding sound wave rings when live or speaking */}
            {capturingMeet && !pausedMeet && (
              <>
                <span className="absolute inset-2 rounded-full border border-neutral-900/25 ello-ring" />
                <span
                  className="absolute inset-2 rounded-full border border-neutral-900/15 ello-ring"
                  style={{ animationDelay: "0.9s" }}
                />
              </>
            )}

            {/* Floating 3D-style Monochrome Orb Body */}
            <div
              className={`ello-float relative w-22 h-22 rounded-full bg-neutral-950 flex flex-col items-center justify-center shadow-[0_16px_32px_rgba(0,0,0,0.22)] border-2 border-neutral-800 transition-transform duration-200 group-hover:scale-105 group-active:scale-95 ${
                elloMood !== "idle" ? "scale-110 -rotate-3" : ""
              }`}
              style={{ width: "88px", height: "88px" }}
            >
              {/* Glossy top highlight */}
              <div className="absolute top-2 left-3.5 w-8 h-3 rounded-full bg-white/20 rotate-[-18deg] blur-[0.5px]" />

              {/* Cute Animated Visor Screen */}
              <div className="w-15 h-10 px-3 rounded-2xl bg-black border border-neutral-700 flex flex-col items-center justify-center gap-1.5 shadow-inner overflow-hidden">
                {/* Eyes row (tracks cursor, blinks, reacts to click & speech) */}
                <div
                  className="flex items-center justify-center gap-3 transition-transform duration-100"
                  style={{ transform: `translate(${eyeOffset.x}px, ${eyeOffset.y}px)` }}
                >
                  {elloMood === "happy" ? (
                    <>
                      <span className="text-white text-xs font-bold leading-none">^</span>
                      <span className="text-white text-xs font-bold leading-none">^</span>
                    </>
                  ) : elloMood === "wink" ? (
                    <>
                      <span className="w-2.5 h-3 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]" />
                      <span className="w-2.5 h-0.5 rounded-full bg-white" />
                    </>
                  ) : (
                    <>
                      <span
                        className="w-2.5 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.75)] transition-all duration-100"
                        style={{ height: blinking ? "2px" : isSpeakingNow ? "14px" : "11px" }}
                      />
                      <span
                        className="w-2.5 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.75)] transition-all duration-100"
                        style={{ height: blinking ? "2px" : isSpeakingNow ? "14px" : "11px" }}
                      />
                    </>
                  )}
                </div>

                {/* Voice-reactive mouth bar */}
                <div
                  className="rounded-full bg-white/85 transition-all duration-100"
                  style={{
                    width: isSpeakingNow ? "16px" : sending ? "8px" : "10px",
                    height: isSpeakingNow ? `${Math.min(7, Math.max(3, Math.round((audioLevel + micLevel) / 14)))}px` : "2px",
                  }}
                />
              </div>
            </div>
          </div>

          <div className="mt-1">
            <h1 className="text-lg font-bold tracking-tight text-neutral-950 flex items-center justify-center gap-2">
              Ello Co-Pilot
              <span className="text-[10px] font-semibold px-2.5 py-0.5 rounded-full bg-neutral-950 text-white">
                {capturingMeet ? (pausedMeet ? "Paused" : `Live · ${fmtTimer}`) : "Ready"}
              </span>
            </h1>
            <p className="text-xs text-neutral-500 mt-0.5 leading-snug">
              {audioStatus || "Click Ello or start your Google Meet call"}
            </p>
          </div>
        </div>

        {/* Target Buyer Picker */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400 px-1">
            Who are you calling?
          </label>
          <Select value={buyerId} onValueChange={setBuyerId}>
            <SelectTrigger className="w-full h-10 rounded-2xl bg-neutral-50 border-neutral-200 text-neutral-900 text-xs font-medium">
              <SelectValue placeholder="Auto-detect buyer" />
            </SelectTrigger>
            <SelectContent className="rounded-2xl border-neutral-200">
              <SelectItem value="auto">Auto-detect buyer</SelectItem>
              {buyers.map((b) => (
                <SelectItem key={b.id} value={String(b.id)}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Dual Audio Meters (Client + Your Mic Context) */}
        {capturingMeet && !pausedMeet && (
          <div className="rounded-2xl bg-neutral-50 border border-neutral-200 p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium text-neutral-900">
              <span className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-neutral-950 animate-pulse" />
                Client Voice
              </span>
              <span className="inline-flex items-end gap-0.5 h-3.5">
                {[18, 35, 55, 75, 90].map((t, i) => (
                  <span
                    key={i}
                    className={`w-1.5 rounded-full transition-all duration-100 ${
                      audioLevel >= t ? "bg-neutral-950 h-3.5" : "bg-neutral-200 h-1.5"
                    }`}
                  />
                ))}
              </span>
            </div>

            {micContextActive && (
              <div className="flex items-center justify-between text-[11px] font-medium text-neutral-700">
                <span className="flex items-center gap-1.5 truncate max-w-[165px]">
                  <span className="w-2 h-2 rounded-full bg-neutral-500 animate-pulse shrink-0" />
                  <span className="truncate">{micStatus || "Your Mic (Context)"}</span>
                </span>
                <span className="inline-flex items-end gap-0.5 h-3.5 shrink-0">
                  {[18, 40, 65, 85].map((t, i) => (
                    <span
                      key={i}
                      className={`w-1.5 rounded-full transition-all duration-100 ${
                        micLevel >= t ? "bg-neutral-800 h-3.5" : "bg-neutral-200 h-1.5"
                      }`}
                    />
                  ))}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Primary Action Buttons */}
        <div className="space-y-2">
          <Button
            type="button"
            onClick={toggleMeetAudioCapture}
            className={`w-full h-11 rounded-full gap-2 text-xs font-semibold shadow-sm transition-all ${
              capturingMeet
                ? "bg-white hover:bg-neutral-100 text-neutral-950 border-2 border-neutral-950"
                : "bg-neutral-950 hover:bg-neutral-800 text-white"
            }`}
          >
            {capturingMeet ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            {capturingMeet ? "Stop Meet Call" : "Start Meet Call"}
          </Button>

          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={popOutCopilot}
              className="h-9 rounded-full gap-1.5 text-xs bg-white border-neutral-200 text-neutral-900 hover:bg-neutral-100"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Float Mini
            </Button>

            {capturingMeet ? (
              <Button
                type="button"
                variant="outline"
                onClick={togglePauseMeet}
                className="h-9 rounded-full gap-1.5 text-xs bg-white border-neutral-200 text-neutral-900 hover:bg-neutral-100"
              >
                {pausedMeet ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                {pausedMeet ? "Resume" : "Pause"}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSessionId(`meet-${Date.now().toString(36)}`);
                  setMessages([
                    { role: "assistant", content: "Fresh call started. I'm ready whenever you are." },
                  ]);
                }}
                className="h-9 rounded-full gap-1.5 text-xs bg-white border-neutral-200 text-neutral-900 hover:bg-neutral-100"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" /> New Call
              </Button>
            )}
          </div>

          {capturingMeet && (
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const next = !micActiveRef.current;
                  micActiveRef.current = next;
                  setMicContextActive(next);
                }}
                className="h-8 rounded-full gap-1 text-[11px] bg-white border-neutral-200 text-neutral-800"
              >
                {micContextActive ? <Mic className="h-3 w-3" /> : <MicOff className="h-3 w-3 text-neutral-400" />}
                {micContextActive ? "Mic Ctx On" : "Mic Ctx Off"}
              </Button>

              {messages.length > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={endCallAndSave}
                  className="h-8 rounded-full gap-1 text-[11px] bg-white border-neutral-200 text-neutral-800"
                >
                  <PhoneOff className="h-3 w-3" /> End &amp; Save
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Target Buyer Card */}
        {buyerSummary && (
          <div className="rounded-2xl bg-neutral-50 border border-neutral-200 p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-neutral-950 truncate">{buyerSummary.name}</span>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-neutral-950 text-white">
                {buyerSummary.preferred_channel.toUpperCase()}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span className="px-2.5 py-0.5 rounded-full bg-white border border-neutral-200 text-neutral-900 font-semibold">
                Open ₹{buyerSummary.total_open.toLocaleString("en-IN")}
              </span>
              {buyerSummary.top_invoice && (
                <span className="px-2.5 py-0.5 rounded-full bg-neutral-200 text-neutral-900 font-medium">
                  {buyerSummary.top_invoice.invoice_number} · {buyerSummary.top_invoice.days_overdue}d
                </span>
              )}
              {buyerSummary.open_disputes_count > 0 && (
                <span className="px-2.5 py-0.5 rounded-full bg-neutral-900 text-white font-medium">
                  {buyerSummary.open_disputes_count} dispute
                </span>
              )}
            </div>
          </div>
        )}

        {/* Saved Sessions Drawer Trigger */}
        <div className="mt-auto pt-2">
          <Sheet>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="w-full h-9 rounded-full gap-1.5 text-xs text-neutral-500 hover:text-neutral-950 hover:bg-neutral-100"
              >
                <History className="h-3.5 w-3.5" />
                Past Call Memories ({sessions.length})
              </Button>
            </SheetTrigger>
            <SheetContent className="w-[380px] sm:w-[440px] bg-white border-neutral-200 overflow-y-auto">
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2 text-base text-neutral-950">
                  <BrainCircuit className="h-4 w-4" />
                  Saved Call Memories
                </SheetTitle>
              </SheetHeader>
              <div className="mt-4 space-y-3">
                {sessions.map((s) => (
                  <div key={s.id} className="p-3.5 rounded-2xl border border-neutral-200 bg-neutral-50 space-y-1 text-sm">
                    <div className="flex items-center justify-between text-xs text-neutral-500">
                      <span className="font-semibold text-neutral-950">{s.buyer || "Buyer"}</span>
                      <span>{fmtDate(s.created_at)}</span>
                    </div>
                    <p className="text-neutral-700 text-xs leading-relaxed">{cleanMemoryText(s.content)}</p>
                  </div>
                ))}
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </aside>

      {/* Right Desktop Conversation Workspace */}
      <main className="flex-1 flex flex-col rounded-[28px] bg-white border border-neutral-200 p-5 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
          <div className="flex items-center gap-2">
            <MessageSquareText className="h-4 w-4 text-neutral-950" />
            <span className="text-sm font-bold text-neutral-950">Live Conversation &amp; Suggested Replies</span>
          </div>
          <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-neutral-100 text-neutral-600 border border-neutral-200">
            Grounded in Hindsight Memory
          </span>
        </div>

        {/* Feed */}
        <div className="flex-1 overflow-y-auto py-4 space-y-3.5 pr-1">
          {messages.map((m, idx) =>
            m.role === "user" ? (
              m.speaker === "me" ? (
                <div key={idx} className="flex justify-end">
                  <div className="max-w-[76%] rounded-2xl rounded-br-sm border border-neutral-300 bg-neutral-100 text-neutral-800 px-4 py-2 text-xs leading-relaxed">
                    <span className="inline-flex items-center gap-1 font-semibold text-neutral-950 mr-1.5">
                      <Mic className="h-3 w-3" /> You (Context):
                    </span>
                    {m.content}
                  </div>
                </div>
              ) : (
                <div key={idx} className="flex justify-end">
                  <div className="max-w-[78%] rounded-2xl rounded-br-sm bg-neutral-950 text-white px-4 py-2.5 text-sm leading-relaxed shadow-sm">
                    {m.content}
                  </div>
                </div>
              )
            ) : (
              <div key={idx} className="flex justify-start">
                <div className="max-w-[90%] rounded-[24px] rounded-tl-sm border-2 border-neutral-950 bg-white p-4 space-y-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.05)]">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="w-6 h-6 rounded-full bg-neutral-950 flex items-center justify-center text-white">
                        <Sparkles className="h-3 w-3" />
                      </span>
                      <span className="text-xs font-bold uppercase tracking-wider text-neutral-950">
                        Say This Now{m.buyerName ? ` · ${m.buyerName}` : ""}
                      </span>
                      {m.streaming && <Loader2 className="h-3.5 w-3.5 animate-spin text-neutral-500" />}
                    </div>
                    {m.content && !m.streaming && (
                      <button
                        type="button"
                        onClick={() => {
                          copyScript(m.content, idx);
                          setElloMood("happy");
                          setTimeout(() => setElloMood("idle"), 900);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full bg-neutral-100 text-neutral-900 hover:bg-neutral-950 hover:text-white transition-colors"
                      >
                        {copiedIdx === idx ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedIdx === idx ? "Copied!" : "Copy"}
                      </button>
                    )}
                  </div>

                  <p className="text-[15.5px] font-medium text-neutral-950 leading-relaxed">
                    {m.content.replace(/\*\*/g, "") || (m.streaming ? "Thinking..." : "")}
                  </p>

                  {m.reasoning && !m.streaming && (
                    <div className="pt-2 border-t border-neutral-100">
                      <CognitiveEvidence
                        inlineNote
                        title={m.buyerName ? `Ello Memory · ${m.buyerName}` : "Reasoning"}
                        reasoning={m.reasoning}
                        evidence={m.evidence || []}
                      />
                    </div>
                  )}
                </div>
              </div>
            )
          )}
          <div ref={endRef} />
        </div>

        {/* Prompt Chips & Pill Input */}
        <div className="pt-3 border-t border-neutral-100 space-y-2.5">
          <div className="flex flex-wrap gap-1.5">
            {(messages.length <= 2 ? STARTERS : QUICK_CHIPS).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => sendStream(s)}
                disabled={sending}
                className="text-xs px-3.5 py-1.5 rounded-full border border-neutral-200 bg-neutral-50 hover:bg-neutral-950 hover:text-white hover:border-neutral-950 text-neutral-800 font-medium transition-all disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendStream(input);
            }}
            className="flex items-center gap-2.5"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask Ello or type what the client just said..."
              className="flex-1 h-12 px-5 rounded-full bg-neutral-50 border border-neutral-200 text-sm text-neutral-950 placeholder:text-neutral-400 focus:outline-none focus:bg-white focus:border-neutral-950"
            />
            <Button
              type="submit"
              disabled={sending || !input.trim()}
              className="h-12 px-5 rounded-full bg-neutral-950 hover:bg-neutral-800 text-white font-semibold gap-1.5"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Send
            </Button>
          </form>
        </div>
      </main>
    </div>
  );
}
