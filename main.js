/* EchoFlow site — interactions. Vanilla JS, no deps. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)").matches;
  const fmt = (n, d = 2) => n.toFixed(d).replace(".", ",");
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const onView = (el, fn, opts = { threshold: 0.25 }) => {
    if (!el) return;
    if (!("IntersectionObserver" in window)) return fn();
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { fn(); io.disconnect(); } }, opts);
    io.observe(el);
  };

  /* ASCII backdrop + pointer spotlight --------------------------------- */
  (function ascii() {
    const el = $("#ascii"), lit = $("#ascii-lit");
    if (!el) return;
    const glyphs = "  ..··::--==++**//\\\\||<>[]{}01";
    const cols = 150, rows = 70;
    let out = "";
    for (let y = 0; y < rows; y++) {
      let line = "";
      for (let x = 0; x < cols; x++) {
        const wave = Math.sin(x * 0.11 + y * 0.23) + Math.cos(y * 0.09 - x * 0.05);
        line += wave > 0.6 && Math.random() > 0.35 ? glyphs[(Math.random() * glyphs.length) | 0] : Math.random() > 0.93 ? "·" : " ";
      }
      out += line + "\n";
    }
    el.textContent = out;
    if (!lit || reduced || !finePointer) return;
    lit.textContent = out;
    let raf = 0, cx = -999, cy = -999;
    addEventListener("pointermove", (e) => {
      cx = e.clientX; cy = e.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const r = lit.getBoundingClientRect();
        lit.style.setProperty("--px", `${cx - r.left}px`);
        lit.style.setProperty("--py", `${cy - r.top}px`);
        lit.classList.add("on");
      });
    }, { passive: true });
    document.addEventListener("pointerleave", () => lit.classList.remove("on"));
  })();

  /* Hero entrance ------------------------------------------------------- */
  (function heroIn() {
    const h1 = $("#hero-title");
    if (h1) {
      const words = h1.textContent.trim().split(/\s+/);
      h1.setAttribute("aria-label", h1.textContent.trim());
      h1.innerHTML = words.map((w, i) => `<span class="w" aria-hidden="true" style="--i:${i}">${w}</span>`).join(" ");
    }
    const go = () => document.documentElement.classList.add("loaded");
    const fonts = document.fonts && document.fonts.ready;
    Promise.race([fonts || Promise.resolve(), new Promise((r) => setTimeout(r, 900))]).then(() => requestAnimationFrame(go));
  })();

  /* Liquid-glass sheen following the pointer ----------------------------- */
  (function sheen() {
    if (!finePointer || reduced) return;
    const targets = $$(".problem-card, .proof-card, .engine-controls, .install-card, .replay, .faq details");
    targets.forEach((el) => {
      el.classList.add("has-sheen");
      el.addEventListener("pointermove", (e) => {
        const r = el.getBoundingClientRect();
        el.style.setProperty("--gx", `${e.clientX - r.left}px`);
        el.style.setProperty("--gy", `${e.clientY - r.top}px`);
        el.style.setProperty("--go", "1");
      });
      el.addEventListener("pointerleave", () => el.style.setProperty("--go", "0"));
    });
  })();

  /* Nav: progress, condensed, active pill, mobile menu --------------------- */
  (function nav() {
    const wrap = $(".nav-wrap"), navEl = $(".nav"), prog = $("#nav-progress");
    const links = $$(".nav-links a"), pill = $(".nav-pill"), menu = $("#nav-menu");
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const max = document.documentElement.scrollHeight - innerHeight;
        prog.style.setProperty("--p", max > 0 ? clamp(scrollY / max, 0, 1) : 0);
        wrap.classList.toggle("scrolled", scrollY > 40);
      });
    };
    addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    function movePill(a) {
      links.forEach((l) => l.classList.toggle("active", l === a));
      if (!pill) return;
      if (!a) { pill.classList.remove("show"); return; }
      const lr = a.getBoundingClientRect(), pr = a.closest(".nav-links").getBoundingClientRect();
      pill.style.width = `${lr.width}px`;
      pill.style.transform = `translateX(${lr.left - pr.left}px)`;
      pill.classList.add("show");
    }
    const sections = links.map((a) => $(a.getAttribute("href"))).filter(Boolean);
    let current = null;
    if ("IntersectionObserver" in window) {
      const vis = new Map();
      const io = new IntersectionObserver((es) => {
        es.forEach((e) => vis.set(e.target, e.isIntersecting ? e.intersectionRatio : 0));
        let best = null, bestR = 0;
        vis.forEach((r, s) => { if (r > bestR) { best = s; bestR = r; } });
        const a = best ? links.find((l) => l.getAttribute("href") === `#${best.id}`) : null;
        if (a !== current) { current = a; movePill(a); }
      }, { threshold: [0, 0.15, 0.3, 0.5], rootMargin: "-35% 0px -45% 0px" });
      sections.forEach((s) => io.observe(s));
    }
    addEventListener("resize", () => movePill(current));
    navEl.addEventListener("transitionend", (e) => { if (e.target === navEl) movePill(current); });

    function setMenu(open) {
      navEl.classList.toggle("open", open);
      menu.setAttribute("aria-expanded", open);
      menu.setAttribute("aria-label", open ? "Fechar menu" : "Abrir menu");
    }
    menu.addEventListener("click", () => setMenu(!navEl.classList.contains("open")));
    links.forEach((a) => a.addEventListener("click", () => setMenu(false)));
    document.addEventListener("click", (e) => { if (!navEl.contains(e.target)) setMenu(false); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") setMenu(false); });
  })();

  /* Buttons: ripple + magnetic primary CTAs ------------------------------ */
  (function buttons() {
    document.addEventListener("pointerdown", (e) => {
      const b = e.target.closest(".btn, .copy");
      if (!b || b.disabled || reduced) return;
      const r = b.getBoundingClientRect();
      const s = document.createElement("span");
      s.className = "ripple";
      s.style.left = `${e.clientX - r.left}px`;
      s.style.top = `${e.clientY - r.top}px`;
      b.appendChild(s);
      s.addEventListener("animationend", () => s.remove());
    });
    if (!finePointer || reduced) return;
    $$(".hero-cta .btn").forEach((b) => {
      b.addEventListener("pointermove", (e) => {
        const r = b.getBoundingClientRect();
        const dx = (e.clientX - r.left - r.width / 2) / r.width;
        const dy = (e.clientY - r.top - r.height / 2) / r.height;
        b.style.transform = `translate(${dx * 8}px, ${dy * 6}px)`;
      });
      b.addEventListener("pointerleave", () => (b.style.transform = ""));
    });
  })();

  /* Toast ---------------------------------------------------------------- */
  const toastEl = $("#toast");
  let toastT = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => toastEl.classList.remove("show"), 1900);
  }

  /* Hero demo ----------------------------------------------------------- */
  const screen = $("#screen");
  const cursor = $("#cursor");
  const marksEl = $("#marks");
  const crop = $("#crop");
  const lens = $("#desklens");
  const lensTag = $("#desklens-tag");
  const monitor = $("#demo");
  const audit = $("#audit");
  const runBtn = $("#run");
  const stopBtn = $("#stop");
  const ui = {
    step: $("#r-step"), goal: $("#r-goal"), conf: $("#m-conf"), confBar: $("#m-conf-bar"),
    gap: $("#m-gap"), gapBar: $("#m-gap-bar"), calls: $("#l-calls"), time: $("#l-time"), state: $("#l-state"),
    count: $("#a-count"), input: $("#sim-input"), text: $("#sim-text"), confirm: $("#sim-confirm"),
    status: $("#sim-status"), download: $("#sim-download"), log: $("#sim-log"), file: $("#sim-file"), hash: $("#sim-hash"),
  };

  /* Monitor: end entrance, then subtle pointer tilt */
  (function tilt() {
    const settle = () => monitor.classList.add("settled", "monitor-tilt");
    if (reduced) return settle();
    monitor.addEventListener("animationend", (e) => { if (e.animationName === "monitorIn") settle(); });
    setTimeout(() => { if (getComputedStyle(monitor).opacity === "1") settle(); }, 3500);
    if (!finePointer) return;
    monitor.addEventListener("pointermove", (e) => {
      if (!monitor.classList.contains("monitor-tilt")) return;
      // Keep the screen flat while the agent runs so marks and cursor stay pixel-aligned.
      if (run && !run.done) { monitor.classList.remove("tilting"); monitor.style.transform = ""; return; }
      const r = monitor.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      monitor.classList.add("tilting");
      monitor.style.transform = `perspective(1800px) rotateX(${(-y * 2.4).toFixed(2)}deg) rotateY(${(x * 3).toFixed(2)}deg)`;
    });
    monitor.addEventListener("pointerleave", () => { monitor.classList.remove("tilting"); monitor.style.transform = ""; });
  })();

  let run = null;
  let runSeq = 0;
  class Aborted extends Error {}

  const sleep = (ms, r) => new Promise((res, rej) => {
    const t = setTimeout(() => (r.aborted ? rej(new Aborted()) : res()), reduced ? Math.min(ms, 120) : ms);
    r.cancel = () => { clearTimeout(t); rej(new Aborted()); };
  });

  function rel(el) {
    const a = el.getBoundingClientRect(), b = screen.getBoundingClientRect();
    return { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height };
  }
  let cursorPos = { x: 0, y: 0 };
  function moveCursor(el, dx = 0.5, dy = 0.6) {
    const p = rel(el);
    cursorPos = { x: p.x + p.w * dx, y: p.y + p.h * dy };
    cursor.style.transform = `translate(${cursorPos.x}px, ${cursorPos.y}px)`;
  }
  function ring(kind) {
    const c = document.createElement("span");
    c.className = "click-ring" + (kind ? ` ${kind}` : "");
    c.style.left = `${cursorPos.x + 4}px`;
    c.style.top = `${cursorPos.y + 3}px`;
    screen.appendChild(c);
    c.addEventListener("animationend", () => c.remove());
  }
  async function press(el, r, kind) {
    cursor.classList.add("down");
    el.classList.add("pressed");
    ring(kind);
    await sleep(140, r);
    el.classList.remove("pressed");
    cursor.classList.remove("down");
  }

  function lane(name) {
    $$(".lane").forEach((l) => l.classList.toggle("active", l.dataset.lane === name));
  }
  function meters(conf, gap) {
    ui.conf.textContent = conf == null ? "–" : fmt(conf);
    ui.confBar.style.width = conf == null ? "0" : `${conf * 100}%`;
    ui.confBar.classList.toggle("low", conf != null && conf < 0.7);
    ui.gap.textContent = gap == null ? "–" : fmt(gap);
    ui.gapBar.style.width = gap == null ? "0" : `${Math.min(gap / 0.5, 1) * 100}%`;
    ui.gapBar.classList.toggle("low", gap != null && gap < 0.12);
  }
  function tickText(el, text) {
    if (el.textContent === String(text)) return;
    el.innerHTML = `<span class="tick">${text}</span>`;
  }

  function esc(s) { return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]); }
  function jsonLine(obj) {
    return "{" + Object.entries(obj).map(([k, v]) => {
      const val = typeof v === "string" ? `<span class="s">"${esc(v)}"</span>` : `<span class="n">${esc(JSON.stringify(v))}</span>`;
      return `<span class="k">"${esc(k)}"</span>:${val}`;
    }).join(",") + "}";
  }
  function log(obj, bad = false) {
    const li = document.createElement("li");
    li.className = (bad ? "bad " : "") + "fresh";
    li.innerHTML = jsonLine(obj);
    audit.appendChild(li);
    audit.scrollTo({ top: audit.scrollHeight, behavior: reduced ? "auto" : "smooth" });
    setTimeout(() => li.classList.remove("fresh"), 700);
    const n = audit.children.length;
    tickText(ui.count, `${n} linha${n === 1 ? "" : "s"}`);
  }
  function call(r) { r.calls++; tickText(ui.calls, r.calls); }
  function setState(text, cls) { ui.state.textContent = text; ui.state.className = cls || ""; }
  function setGoal(text, n) {
    ui.goal.classList.add("swap");
    setTimeout(() => { ui.goal.textContent = text; ui.goal.classList.remove("swap"); }, reduced ? 0 : 160);
    if (n != null) tickText(ui.step, `passo ${n}`);
  }

  function drawMarks() {
    marksEl.innerHTML = "";
    $$("[data-mark]", screen).forEach((el, i) => {
      const p = rel(el);
      const m = document.createElement("div");
      m.className = "mark";
      m.dataset.for = el.id || "";
      m.style.cssText = `left:${p.x - 4}px;top:${p.y - 4}px;width:${p.w + 8}px;height:${p.h + 8}px;animation-delay:${i * 70}ms`;
      m.innerHTML = `<b>${i + 1}</b>`;
      marksEl.appendChild(m);
    });
  }
  const markOf = (el) => $(`.mark[data-for="${el.id}"]`, marksEl);

  function resetScene() {
    audit.innerHTML = "";
    marksEl.innerHTML = "";
    marksEl.classList.remove("static");
    crop.classList.remove("on");
    ui.text.textContent = "";
    ui.input.classList.remove("focus");
    ui.status.textContent = "Aguardando confirmação.";
    ui.status.classList.remove("ok");
    ui.file.hidden = true;
    ui.count.textContent = "0 linhas";
    ui.calls.textContent = "0";
    ui.time.textContent = "0:00";
    ui.step.textContent = "passo 0";
    lane(null);
    meters(null, null);
    cursor.style.transform = "";
  }

  async function sha256Hex(text) {
    if (!crypto.subtle) return "indisponível neste contexto";
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function setLens(mode) {
    lens.classList.remove("on", "halt");
    monitor.classList.toggle("live", mode === "on");
    document.documentElement.classList.toggle("agent-live", mode === "on");
    if (mode === "on") { lens.classList.add("on"); lensTag.textContent = "Agente no controle, monitor 0"; }
    if (mode === "halt") { lens.classList.add("halt"); lensTag.textContent = "Parado pelo usuário"; }
  }

  async function scenario(r) {
    setGoal("Abrir a sessão e capturar o monitor 0.", 1);
    lane(null); meters(null, null);
    await sleep(500, r);
    setLens("on");
    call(r);
    log({ step: 1, action: "open", backend: "win32-user32", worker: "rust-native", monitor: 0, durationMs: 107, ok: true });
    await sleep(700, r);

    setGoal("Ler a árvore de acessibilidade da janela, sem imagem.", 2);
    lane("uia");
    call(r);
    drawMarks();
    log({ step: 2, action: "elements", includeImage: false, count: 5, durationMs: 66, ok: true });
    await sleep(1000, r);

    setGoal("Clicar no campo “Texto de confirmação”.", 3);
    meters(0.94, 0.41);
    markOf(ui.input)?.classList.add("hit");
    moveCursor(ui.input, 0.3, 0.55);
    await sleep(750, r);
    call(r);
    await press(ui.input, r);
    ui.input.classList.add("focus");
    log({ step: 3, action: "click_mark", mark: 1, route: "uia", conf: 0.94, durationMs: 71, ok: true });
    await sleep(380, r);

    setGoal("Digitar “EchoFlow OK”.", 4);
    meters(null, null);
    for (const ch of "EchoFlow OK") { ui.text.textContent += ch; await sleep(45 + Math.random() * 40, r); }
    call(r);
    log({ step: 4, action: "type", text: "EchoFlow OK", durationMs: 253, ok: true });
    await sleep(400, r);

    setGoal("Clicar em “Confirmar”.", 5);
    meters(0.97, 0.38);
    markOf(ui.confirm)?.classList.add("hit");
    moveCursor(ui.confirm);
    await sleep(750, r);
    call(r);
    await press(ui.confirm, r);
    ui.input.classList.remove("focus");
    ui.status.textContent = "Confirmado: EchoFlow OK. Baixe o arquivo.";
    ui.status.classList.add("ok");
    log({ step: 5, action: "click_mark", mark: 2, route: "uia", conf: 0.97, durationMs: 68, ok: true });
    await sleep(600, r);

    setGoal("Achar o link de download do CSV.", 6);
    meters(0.71, 0.05);
    markOf(ui.download)?.classList.add("amb");
    markOf(ui.log)?.classList.add("amb");
    await sleep(900, r);
    setGoal("Dois links “Baixar…” a 0,05 um do outro, abaixo de 0,12. Escalando para visão local.");
    lane("vision");
    const p = rel(ui.download);
    crop.style.left = `${p.x + p.w / 2 - 64}px`;
    crop.style.top = `${p.y + p.h / 2 - 64}px`;
    crop.classList.add("on");
    log({ step: 6, action: "route", route: "vision", reason: "ambiguous", gap: 0.05, model: "LFM3-VL-2B (local)", crop: "128x128" });
    await sleep(1300, r);
    meters(0.93, 0.48);
    markOf(ui.log)?.classList.remove("amb");
    const dm = markOf(ui.download);
    dm?.classList.remove("amb"); dm?.classList.add("hit");
    moveCursor(ui.download, 0.4, 0.6);
    await sleep(750, r);
    call(r);
    await press(ui.download, r, "vision");
    crop.classList.remove("on");
    ui.file.hidden = false;
    ui.hash.textContent = "sha256 calculando…";
    log({ step: 7, action: "click", route: "vision", conf: 0.93, target: "Baixar CSV de teste", durationMs: 730, ok: true });
    await sleep(600, r);

    setGoal("Conferir o arquivo fora do modelo, pelo SHA-256.", 8);
    lane("code");
    meters(null, null);
    const hash = await sha256Hex("id,status,message\n1,ok,EchoFlow OK\n");
    if (r.aborted) throw new Aborted();
    ui.hash.innerHTML = `<span class="ok-hash">sha256 ${hash.slice(0, 32)}… confere</span>`;
    log({ step: 8, action: "verify", route: "code", file: "echoflow-sample.csv", sha256: hash.slice(0, 16) + "…", match: true });
    await sleep(900, r);

    lane(null);
    setGoal("Critério de pronto cumprido. Sessão encerrada e relatório gravado.");
    log({ action: "stop", stopReason: "done", report: "report.json", success: true });
    setLens("off");
  }

  async function start() {
    if (run && !run.done) return;
    monitor.classList.remove("tilting");
    monitor.style.transform = "";
    resetScene();
    const r = { id: ++runSeq, aborted: false, calls: 0, t0: performance.now(), done: false };
    run = r;
    $$("[data-run]").forEach((b) => (b.disabled = true));
    stopBtn.disabled = false;
    setState("Executando", "run");
    r.timer = setInterval(() => {
      const s = Math.floor((performance.now() - r.t0) / 1000);
      tickText(ui.time, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
    }, 250);
    try {
      await scenario(r);
      const secs = (performance.now() - r.t0) / 1000;
      setState(`Concluído em ${fmt(secs, 1)} s`, "done");
      toast("Cenário concluído, SHA-256 confere");
    } catch (e) {
      if (!(e instanceof Aborted)) { console.error(e); setState("Erro", "halt"); }
    } finally {
      clearInterval(r.timer);
      r.done = true;
      $$("[data-run]").forEach((b) => (b.disabled = false));
      runBtn.textContent = "Executar de novo";
      stopBtn.disabled = true;
    }
  }

  function stopNow() {
    const r = run;
    if (!r || r.done || r.aborted) return;
    r.aborted = true;
    r.cancel && r.cancel();
    setLens("halt");
    setState("Parado", "halt");
    lane(null);
    crop.classList.remove("on");
    monitor.classList.remove("halted");
    void monitor.offsetWidth;
    monitor.classList.add("halted");
    setGoal("Parada imediata: teclas e botões soltos, worker encerrado.");
    log({ action: "stop", stopReason: "user", releaseOnlyMs: 15, ok: true }, true);
    log({ action: "click", ok: false, error: "session stopped: action rejected" }, true);
    toast("Sessão parada em ~15 ms");
    setTimeout(() => { if (run === r) setLens("off"); }, 1100);
  }

  $$("[data-run]").forEach((b) => b.addEventListener("click", () => {
    if (b !== runBtn) monitor.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
    start();
  }));
  stopBtn.addEventListener("click", stopNow);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") stopNow(); });
  let rz = 0;
  addEventListener("resize", () => {
    clearTimeout(rz);
    rz = setTimeout(() => {
      if (!marksEl.children.length) return;
      const st = $$(".mark", marksEl).map((m) => m.className);
      marksEl.classList.add("static");
      drawMarks();
      $$(".mark", marksEl).forEach((m, i) => (m.className = st[i] || "mark"));
    }, 120);
  });

  /* Engine playground ---------------------------------------------------- */
  (function engine() {
    const code = $("#e-code"), conf = $("#e-conf"), gap = $("#e-gap");
    const confOut = $("#e-conf-out"), gapOut = $("#e-gap-out"), verdict = $("#e-verdict");
    const flow = $(".flow"), wire = $(".flow-wire");
    if (wire && !$(".flow-pulse", wire)) wire.innerHTML = '<i class="flow-pulse"></i>';
    let last = null;
    function paint(input, ok) {
      const pct = ((+input.value - +input.min) / (+input.max - +input.min)) * 100;
      input.style.setProperty("--fill", `${pct}%`);
      input.classList.toggle("under", !ok);
    }
    function update() {
      const c = +conf.value, g = +gap.value;
      confOut.textContent = fmt(c);
      gapOut.textContent = fmt(g);
      conf.disabled = gap.disabled = code.checked;
      paint(conf, c >= 0.7);
      paint(gap, g >= 0.12);
      let out, text;
      if (code.checked) {
        out = "code";
        text = "<b>code.</b> Dá para resolver por arquivo ou HTTP. A tela nem é tocada e nenhum token de imagem é gasto.";
      } else if (c >= 0.7 && g >= 0.12) {
        out = "uia";
        text = `<b>uia.</b> Alvo claro: confiança ${fmt(c)} ≥ 0,70 e margem ${fmt(g)} ≥ 0,12. Clica pela árvore de acessibilidade, sem screenshot.`;
      } else {
        out = "vision";
        const why = c < 0.7 ? `confiança ${fmt(c)} abaixo de 0,70` : `dois candidatos a ${fmt(g)} um do outro, abaixo de 0,12`;
        text = `<b>vision.</b> Há dúvida: ${why}. Escala para o grounding visual local e, se ainda falhar, devolve ao agente via MCP.`;
      }
      verdict.innerHTML = text;
      verdict.dataset.out = out;
      $$(".flow-out").forEach((f) => f.classList.toggle("active", f.dataset.out === out));
      if (last && out !== last && !reduced) {
        flow.classList.remove("fire");
        void flow.offsetWidth;
        flow.classList.add("fire");
        const tgt = $(`.flow-out[data-out="${out}"]`);
        tgt.classList.remove("burst");
        setTimeout(() => { tgt.classList.add("burst"); setTimeout(() => tgt.classList.remove("burst"), 700); }, 380);
      }
      last = out;
    }
    [code, conf, gap].forEach((i) => i.addEventListener("input", update));
    update();
  })();

  /* Runs dot matrix + tooltip ---------------------------------------------- */
  (function runs() {
    const data = window.ECHOFLOW_RUNS || [];
    const box = $("#runs"), grid = $("#runs-grid"), readout = $("#runs-readout");
    const tip = document.createElement("div");
    tip.className = "run-tip";
    tip.setAttribute("aria-hidden", "true");
    box.appendChild(tip);
    const groups = [
      { name: "Codex", match: (h) => h.startsWith("codex") },
      { name: "Claude Code", match: (h) => h === "claude" },
      { name: "Antigravity", match: (h) => h === "agy" },
      { name: "Aceitação roteirizada", match: (h) => h === "desktop-acceptance", note: "sem modelo" },
    ];
    let k = 0;
    for (const g of groups) {
      const rows = data.filter((r) => g.match(r[1]));
      if (!rows.length) continue;
      const ok = rows.filter((r) => r[4]).length;
      const wrap = document.createElement("div");
      wrap.className = "run-group";
      wrap.innerHTML = `<h3>${g.name}<span>${ok}/${rows.length} ok${g.note ? `, ${g.note}` : ""}</span></h3><div class="dots-row" role="list"></div>`;
      const row = $(".dots-row", wrap);
      for (const r of rows) {
        const [id, , backend, os, success, steps, secs, utc] = r;
        const b = document.createElement("button");
        b.type = "button";
        b.className = "run-dot" + (success ? "" : " fail");
        b.style.setProperty("--i", k++);
        b.setAttribute("role", "listitem");
        b.setAttribute("aria-label", `${id}: ${success ? "sucesso" : "falha"}`);
        const res = success ? `<span class="good">sucesso</span>` : `<span class="bad">falha preservada</span>`;
        const show = () => {
          $$(".run-dot.sel").forEach((d) => d.classList.remove("sel"));
          b.classList.add("sel");
          readout.innerHTML = `${esc(id)}: ${res}. ${esc(backend)}, ${os === "win" ? "Windows" : "Linux"}, ${steps} passos${secs ? `, ${fmt(secs)} s` : ""}. ${esc(utc)} UTC.`;
          const br = box.getBoundingClientRect(), dr = b.getBoundingClientRect();
          tip.innerHTML = `${esc(id)}<br>${res}${secs ? `, ${fmt(secs)} s` : ""}`;
          const half = Math.min(150, br.width / 2 - 8);
          tip.style.left = `${clamp(dr.left - br.left + dr.width / 2, half, br.width - half)}px`;
          tip.style.top = `${dr.top - br.top}px`;
          tip.classList.add("show");
        };
        b.addEventListener("mouseenter", show);
        b.addEventListener("focus", show);
        b.addEventListener("click", show);
        b.addEventListener("mouseleave", () => tip.classList.remove("show"));
        b.addEventListener("blur", () => tip.classList.remove("show"));
        row.appendChild(b);
      }
      grid.appendChild(wrap);
    }
    onView(box, () => box.classList.add("in"), { threshold: 0.2 });
  })();

  /* Count-up numbers ------------------------------------------------------ */
  (function counters() {
    const els = $$(".count");
    if (!els.length || reduced) return;
    const h = els[0].closest("h2");
    els.forEach((el) => (el.textContent = "0"));
    onView(h, () => {
      const t0 = performance.now(), dur = 1300;
      const step = (t) => {
        const p = clamp((t - t0) / dur, 0, 1), e = 1 - Math.pow(1 - p, 4);
        els.forEach((el) => (el.textContent = Math.round(+el.dataset.to * e)));
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }, { threshold: 0.6 });
  })();

  /* Rust vs PowerShell bars --------------------------------------------- */
  (function bench() {
    const rows = [
      ["Parar e soltar entradas", 14.5, 364.5],
      ["Recorte 64×48", 1.4, 32.6],
      ["Abrir sessão + 1º frame", 107.3, 583.9],
      ["Screenshot PNG 1920×1080", 15.6, 83.3],
      ["Screenshot JPEG 1280", 17.7, 65.6],
      ["Elementos UIA, sem imagem", 66.3, 174.6],
    ];
    const el = $("#bench");
    const w = (v) => `${Math.max(2, (Math.log10(v) + 0.3) / 3.1 * 100)}%`;
    el.innerHTML = `<div class="bench-legend"><span><i style="background:linear-gradient(90deg,#3df5e8,#7aa7ff)"></i>Rust</span><span><i style="background:rgba(255,255,255,.22)"></i>PowerShell</span></div>` +
      rows.map(([op, rs, ps], i) => `
        <div class="bench-row">
          <span class="op">${op}</span>
          <span class="bench-bars" aria-label="${op}: Rust ${fmt(rs, 1)} ms, PowerShell ${fmt(ps, 1)} ms">
            <i class="bench-bar rs" data-w="${w(rs)}" style="transition-delay:${i * 90}ms"></i><i class="bench-bar ps" data-w="${w(ps)}" style="transition-delay:${i * 90 + 60}ms"></i>
          </span>
          <span class="x">${fmt(ps / rs, 1)}×</span>
        </div>`).join("");
    const fill = () => $$(".bench-bar", el).forEach((b) => (b.style.width = b.dataset.w));
    if (reduced) return fill();
    onView(el, fill, { threshold: 0.3 });
  })();

  /* Timeline lights up in order ------------------------------------------- */
  (function timeline() {
    const tl = $("#timeline");
    if (!tl) return;
    $$("li", tl).forEach((li, i) => li.style.setProperty("--i", i));
    onView(tl, () => tl.classList.add("in"), { threshold: 0.2 });
  })();

  /* Generic reveals (section heads + grids) -------------------------------- */
  (function reveals() {
    if (reduced) return;
    const groups = [
      ...$$(".section-head"), $(".problem .section-title"), $(".faq .section-title"),
      ...$$(".problem-grid > *"), ...$$(".engine-grid > *"), $(".replay"),
      ...$$(".proof-grid > *"), ...$$(".install-grid > *"), ...$$(".faq-list > *"),
    ].filter(Boolean);
    const io = "IntersectionObserver" in window ? new IntersectionObserver((es) => {
      es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" }) : null;
    groups.forEach((el) => {
      const sibs = [...el.parentElement.children].filter((c) => groups.includes(c));
      el.style.setProperty("--d", Math.max(0, sibs.indexOf(el)));
      el.classList.add("reveal");
      io ? io.observe(el) : el.classList.add("in");
    });
  })();

  /* Tabs with sliding indicator ------------------------------------------- */
  (function tabs() {
    const list = $$('[role="tab"]');
    const ind = $(".tabs-ind");
    function place(t) {
      if (!ind || !t) return;
      ind.style.width = `${t.offsetWidth}px`;
      ind.style.transform = `translateX(${t.offsetLeft}px)`;
    }
    function select(t, focus) {
      list.forEach((x) => {
        const on = x === t;
        x.setAttribute("aria-selected", on);
        x.tabIndex = on ? 0 : -1;
        $("#" + x.getAttribute("aria-controls")).hidden = !on;
      });
      place(t);
      if (focus) t.focus();
    }
    list.forEach((t, i) => {
      t.addEventListener("click", () => select(t));
      t.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          select(list[(i + (e.key === "ArrowRight" ? 1 : -1) + list.length) % list.length], true);
        }
      });
    });
    const initial = /linux|ubuntu/i.test(navigator.userAgent) && !/android/i.test(navigator.userAgent) ? list[1] : list[0];
    select(initial);
    const re = () => place(list.find((t) => t.getAttribute("aria-selected") === "true"));
    addEventListener("resize", re);
    document.fonts && document.fonts.ready.then(re);
  })();

  /* Copy buttons ------------------------------------------------------- */
  $$(".copy").forEach((b) => b.addEventListener("click", async () => {
    const box = b.parentElement;
    const text = box.querySelector("code").innerText;
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = Object.assign(document.createElement("textarea"), { value: text });
      document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
    }
    b.textContent = "Copiado";
    b.classList.add("done");
    box.classList.add("flash");
    toast("Comando copiado");
    setTimeout(() => { b.textContent = "Copiar"; b.classList.remove("done"); box.classList.remove("flash"); }, 1600);
  }));

  /* FAQ: smooth open/close ------------------------------------------------ */
  (function faq() {
    if (reduced || !Element.prototype.animate) return;
    $$(".faq details").forEach((d) => {
      const sum = $("summary", d);
      let anim = null;
      sum.addEventListener("click", (e) => {
        e.preventDefault();
        if (anim) anim.cancel();
        const start = d.offsetHeight;
        if (d.open) {
          const end = sum.offsetHeight;
          anim = d.animate({ height: [`${start}px`, `${end}px`] }, { duration: 320, easing: "cubic-bezier(.16,1,.3,1)" });
          anim.onfinish = () => { d.open = false; anim = null; };
        } else {
          d.open = true;
          const end = d.offsetHeight;
          anim = d.animate({ height: [`${start}px`, `${end}px`] }, { duration: 420, easing: "cubic-bezier(.16,1,.3,1)" });
          anim.onfinish = () => (anim = null);
        }
      });
    });
  })();
})();
