(() => {
  if (document.getElementById("paywise-meet-overlay")) return;

  const API_URL = "http://127.0.0.1:8000";
  const API_KEY = "demo-kaveri-key";
  let sessionId = `meet-ext-${Date.now().toString(36)}`;
  let history = [];
  let captionObserver = null;
  let lastSentUtterance = "";
  let lastMyUtterance = "";
  let latestCandidate = "";
  let latestMyCandidate = "";
  let captionTimer = null;
  let myCaptionTimer = null;
  let inFlight = false;

  const esc = (s) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

  const el = document.createElement("div");
  el.id = "paywise-meet-overlay";
  el.innerHTML = `
    <div class="pw-header" id="pw-drag">
      <div class="pw-title"><span class="pw-core"></span> Ello · Meet Co-Pilot</div>
      <div style="display:flex;gap:4px;">
        <button id="pw-new" class="pw-btn sec mini" title="New call session">New</button>
        <button id="pw-min" class="pw-btn sec mini" title="Minimize">—</button>
      </div>
    </div>
    <div class="pw-body" id="pw-body">
      <div class="pw-row">
        <select id="pw-buyer" class="pw-select"><option value="">Auto-detect buyer...</option></select>
        <button id="pw-cap" class="pw-btn sec" title="Turn on Google Meet Captions (press c) to auto-listen">Listen CC</button>
      </div>
      <div id="pw-ctx" class="pw-ctx" style="display:none;"></div>
      <div id="pw-status" class="pw-status">Ready. Press <b>c</b> in Meet for Captions (CC) + click Listen CC, or tap a prompt below.</div>
      <div id="pw-out"></div>
      <div class="pw-chips" id="pw-chips">
        <button type="button" class="pw-chip" data-msg="Cash is tight until month-end">Cash tight</button>
        <button type="button" class="pw-chip" data-msg="Can we pay next week?">Next week</button>
        <button type="button" class="pw-chip" data-msg="There is a quality issue">Quality issue</button>
        <button type="button" class="pw-chip" data-msg="Please resend the invoice">Resend invoice</button>
      </div>
      <form id="pw-form" class="pw-row">
        <input id="pw-in" class="pw-input" placeholder="What did the buyer say?" />
        <button type="submit" class="pw-btn">Ask</button>
      </form>
    </div>
  `;
  document.body.appendChild(el);

  const buyerSel = document.getElementById("pw-buyer");
  const ctxEl = document.getElementById("pw-ctx");
  const statusEl = document.getElementById("pw-status");
  const outEl = document.getElementById("pw-out");

  function renderBuyerCtx(summary) {
    if (!summary || typeof summary.total_open !== "number") {
      ctxEl.style.display = "none";
      return;
    }
    ctxEl.style.display = "flex";
    const invPill = summary.top_invoice
      ? `<span class="pw-pill warn">${esc(summary.top_invoice.invoice_number)} · ${summary.top_invoice.days_overdue}d overdue</span>`
      : "";
    const dispPill =
      summary.open_disputes_count > 0
        ? `<span class="pw-pill warn">${summary.open_disputes_count} dispute</span>`
        : "";
    ctxEl.innerHTML = `
      <span class="pw-pill">Open: ₹${Number(summary.total_open).toLocaleString("en-IN")}</span>
      ${invPill}
      ${dispPill}
    `;
  }

  // Load buyers from PayWise backend & pre-warm cache on select
  fetch(`${API_URL}/api/buyers`, { headers: { "X-PayWise-Key": API_KEY } })
    .then((r) => r.json())
    .then((list) => {
      list.forEach((b) => {
        const opt = document.createElement("option");
        opt.value = String(b.id);
        opt.textContent = b.name;
        buyerSel.appendChild(opt);
      });
    })
    .catch(() => {
      statusEl.textContent = "Start PayWise backend on :8000 to connect.";
    });

  buyerSel.addEventListener("change", () => {
    if (buyerSel.value) {
      fetch(`${API_URL}/api/negotiations/coach/warm/${buyerSel.value}`, {
        method: "POST",
        headers: { "X-PayWise-Key": API_KEY },
      })
        .then((r) => r.json())
        .then((d) => {
          if (d?.summary) renderBuyerCtx(d.summary);
        })
        .catch(() => { });
    } else {
      ctxEl.style.display = "none";
    }
  });

  // New session & Collapse toggle
  document.getElementById("pw-new").addEventListener("click", () => {
    sessionId = `meet-ext-${Date.now().toString(36)}`;
    history = [];
    lastSentUtterance = "";
    outEl.innerHTML = "";
    statusEl.textContent = "New call session started.";
  });

  document.getElementById("pw-min").addEventListener("click", () => {
    el.classList.toggle("pw-collapsed");
  });

  // Drag overlay anywhere on Google Meet
  const drag = document.getElementById("pw-drag");
  let dx = 0, dy = 0, dragging = false;
  drag.addEventListener("mousedown", (e) => {
    if (e.target.tagName === "BUTTON") return;
    dragging = true;
    dx = e.clientX - el.getBoundingClientRect().left;
    dy = e.clientY - el.getBoundingClientRect().top;
  });
  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    el.style.left = `${e.clientX - dx}px`;
    el.style.top = `${e.clientY - dy}px`;
    el.style.right = "auto";
  });
  window.addEventListener("mouseup", () => (dragging = false));

  async function askCoach(message) {
    if (inFlight) return;
    inFlight = true;
    const buyerId = buyerSel.value;
    const cleanMsg = message.replace(/^\[Buyer on Meet\]:\s*/i, "").trim();
    statusEl.textContent = "Thinking · Checking Hindsight memory & invoices...";

    outEl.innerHTML = `
      <div class="pw-card">
        <div class="pw-lbl" style="color:#525252;">Client Said</div>
        <div style="color:#0a0a0a;">"${esc(cleanMsg)}"</div>
      </div>
      <div class="pw-card dark" style="margin-top:8px;">
        <div class="pw-card-hdr">
          <div class="pw-lbl" id="pw-buyer-lbl" style="margin:0;color:#0a0a0a;">Say This Now</div>
          <button type="button" id="pw-copy" class="pw-btn sec mini">Copy</button>
        </div>
        <div id="pw-reply-txt" style="font-weight:600;font-size:14px;color:#0a0a0a;">...</div>
      </div>
    `;

    const replyEl = document.getElementById("pw-reply-txt");
    const buyerLbl = document.getElementById("pw-buyer-lbl");
    const copyBtn = document.getElementById("pw-copy");
    let fullReply = "";

    copyBtn?.addEventListener("click", () => {
      if (!fullReply) return;
      navigator.clipboard.writeText(fullReply);
      copyBtn.textContent = "Copied";
      setTimeout(() => {
        copyBtn.textContent = "Copy";
      }, 1200);
    });

    try {
      const res = await fetch(`${API_URL}/api/negotiations/coach/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PayWise-Key": API_KEY },
        body: JSON.stringify({
          buyer_id: buyerId ? Number(buyerId) : null,
          session_id: sessionId,
          message,
          history: history.slice(-6),
          fast_mode: true,
        }),
      });
      if (!res.ok || !res.body) throw new Error("Stream failed");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const chunks = buf.split("\n\n");
        buf = chunks.pop() || "";

        for (const chunk of chunks) {
          const dataLine = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (!dataLine) continue;
          const ev = JSON.parse(dataLine.slice(6));
          if (ev.type === "meta") {
            if (ev.session_id) sessionId = ev.session_id;
            if (ev.buyer) {
              if (!buyerId) buyerSel.value = String(ev.buyer.id);
              buyerLbl.textContent = `Say This Now · ${ev.buyer.name}`;
              renderBuyerCtx(ev.buyer);
            }
            statusEl.textContent = `Grounded in ${ev.evidence?.length || 0} Hindsight/invoice sources`;
          } else if (ev.type === "token" && ev.text) {
            fullReply += ev.text;
            replyEl.textContent = fullReply;
          }
        }
      }
      if (fullReply) {
        history.push({ role: "user", content: cleanMsg }, { role: "assistant", content: fullReply });
      }
    } catch {
      statusEl.textContent = "Could not reach PayWise API on http://127.0.0.1:8000";
    } finally {
      inFlight = false;
    }
  }

  document.getElementById("pw-chips").addEventListener("click", (e) => {
    const btn = e.target.closest(".pw-chip");
    if (!btn) return;
    askCoach(btn.getAttribute("data-msg") || "");
  });

  document.getElementById("pw-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = document.getElementById("pw-in");
    if (!inp.value.trim()) return;
    const msg = inp.value.trim();
    inp.value = "";
    askCoach(msg);
  });

  // Watch Google Meet Live Captions (CC) and filter out "You" so only the buyer triggers coaching
  document.getElementById("pw-cap").addEventListener("click", () => {
    const btn = document.getElementById("pw-cap");
    if (captionObserver) {
      captionObserver.disconnect();
      captionObserver = null;
      clearTimeout(captionTimer);
      clearTimeout(myCaptionTimer);
      btn.textContent = "Listen CC";
      btn.classList.remove("live");
      btn.classList.add("sec");
      statusEl.textContent = "Paused watching Meet captions.";
      return;
    }
    btn.textContent = "Listening CC...";
    btn.classList.remove("sec");
    btn.classList.add("live");
    statusEl.textContent = "Listening to Buyer (for replies) + You (context only)...";

    const readLatestLines = () => {
      const blocks = document.querySelectorAll('[jsname="tgaKEf"], [aria-live="polite"] > div, .iOzk7 > div');
      const buyerLines = [];
      const myLines = [];
      blocks.forEach((blk) => {
        const speakerEl = blk.querySelector(".KcIKyf, .zs7s8d, [data-sender-name]");
        const speakerRaw = (speakerEl?.textContent || "").trim();
        const speaker = speakerRaw.toLowerCase();
        let txt = (blk.textContent || "").trim();
        if (speakerRaw && txt.startsWith(speakerRaw)) {
          txt = txt.slice(speakerRaw.length).trim();
        }
        if (!txt || txt.length <= 2) return;
        if (speaker === "you" || speaker.startsWith("you ")) {
          myLines.push(txt);
        } else {
          buyerLines.push(txt);
        }
      });
      return {
        buyer: buyerLines.length > 0 ? buyerLines[buyerLines.length - 1] : "",
        me: myLines.length > 0 ? myLines[myLines.length - 1] : "",
      };
    };

    captionObserver = new MutationObserver(() => {
      const { buyer, me } = readLatestLines();

      if (me && me.length >= 4 && me !== lastMyUtterance && me !== latestMyCandidate) {
        latestMyCandidate = me;
        clearTimeout(myCaptionTimer);
        myCaptionTimer = setTimeout(() => {
          if (!latestMyCandidate || latestMyCandidate === lastMyUtterance) return;
          lastMyUtterance = latestMyCandidate;
          const spoken = latestMyCandidate.slice(-240);
          history.push({ role: "assistant", content: `You: "${spoken}"` });
          statusEl.textContent = `You (context captured): "${spoken.slice(0, 55)}${spoken.length > 55 ? "..." : ""}"`;
          let meCard = document.getElementById("pw-me-ctx");
          if (!meCard) {
            meCard = document.createElement("div");
            meCard.id = "pw-me-ctx";
            meCard.className = "pw-card";
            meCard.style.cssText = "background:#f5f5f5;border-color:#d4d4d4;color:#171717;margin-bottom:8px;font-size:12px;";
            outEl.prepend(meCard);
          }
          meCard.innerHTML = `<div class="pw-lbl" style="color:#0a0a0a;">You (Context Only)</div><div>"${esc(spoken)}"</div>`;
        }, 1200);
      }

      if (!buyer || buyer.length < 4) return;
      if (buyer === lastSentUtterance || buyer === latestCandidate) return;

      latestCandidate = buyer;
      clearTimeout(captionTimer);
      captionTimer = setTimeout(() => {
        if (!latestCandidate || latestCandidate === lastSentUtterance) return;
        lastSentUtterance = latestCandidate;
        askCoach(`[Buyer on Meet]: ${latestCandidate.slice(-240)}`);
      }, 1300);
    });
    captionObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
})();
