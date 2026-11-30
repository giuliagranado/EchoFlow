/* EchoFlow site: real-run replay, route map, router junction, timetable, bench, tabs. Vanilla JS. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const nf = {};
  const fmt = (n, d = 2) => (nf[d] ||= new Intl.NumberFormat("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d })).format(n);
  const df = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  const fmtUtc = (s) => {
    const t = Date.parse(`${String(s).split(" ").join("T")}Z`);
    return Number.isNaN(t) ? s : `${df.format(t)} UTC`;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const NS = "http://www.w3.org/2000/svg";
  const svgEl = (tag, attrs = {}, parent) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (parent) parent.appendChild(el);
    return el;
  };
  // Motion is optional: without this API (or pseudoElement support) the page works the same, just still.
  const animate = (el, frames, options) => {
    if (reduced || !el.animate) return null;
    try {
      const a = el.animate(frames, options);
      if (!options.pseudoElement || a.effect?.pseudoElement === options.pseudoElement) return a;
      a.cancel();
    } catch { /* unsupported options */ }
    return null;
  };
  const OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
  const IN_OUT = "cubic-bezier(0.77, 0, 0.175, 1)";
  // Numbers that travel to their next value. Returns a cancel function.
  const tween = (from, to, ms, paint) => {
    if (reduced || !ms) { paint(to); return () => {}; }
    const t0 = performance.now();
    let raf = requestAnimationFrame(function frame(t) {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      if (k < 1) raf = requestAnimationFrame(frame);
      paint(k < 1 ? from + (to - from) * (1 - Math.pow(1 - k, 3)) : to);
    });
    return () => cancelAnimationFrame(raf);
  };
  // One underline that glides between the items of a list (section nav and install tabs).
  const glider = (box) => {
    const line = document.createElement(box.matches("ul") ? "li" : "i");
    line.className = "glide";
    line.setAttribute("aria-hidden", "true");
    box.classList.add("has-glide");
    box.appendChild(line);
    let at = null;
    const move = (el) => {
      const was = at;
      at = el;
      if (!el || !el.offsetWidth) { line.style.opacity = 0; return; }
      const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(el).paddingLeft);
      // Coming from nowhere, it appears in place instead of flying across the page.
      if (!was) line.style.transition = "opacity 160ms ease";
      line.style.transform = `translateX(${a.left - b.left + pad}px) scaleX(${a.width - pad * 2})`;
      if (!was) { line.getBoundingClientRect(); line.style.transition = ""; }
      line.style.opacity = 1;
    };
    const again = () => { const el = at; at = null; move(el); };
    addEventListener("resize", again);
    document.fonts?.ready.then(again);
    return move;
  };
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  /* ------------------------------------------------------------------ */
  /* Replay of a real run (data: run-multiapp.js, frames: assets/run/)  */
  /* ------------------------------------------------------------------ */
  (function replay() {
    const data = window.ECHOFLOW_REPLAY;
    const root = $("#replay");
    if (!data || !root) return;
    // `at` is the logged click converted to a percentage of the cropped frame.
    const MOMENTS = [
      { step: 2, img: "02-download", at: [22.8, 52], title: "Baixa o CSV no navegador", alt: "Página com o botão Baixar vendas.csv e o aviso de download iniciado" },
      { step: 10, img: "09-open-calc", at: [57.1, 66.4], title: "Abre o LibreOffice Calc", alt: "Busca do Windows com o LibreOffice Calc e o botão Abrir" },
      { step: 26, img: "25-import", at: [61.4, 95.2], title: "Importa as 200 linhas", note: "Antes, muda o idioma para ler os decimais", alt: "Janela de importação do CSV com o idioma Inglês (EUA)" },
      { step: 30, img: "30-new-sheet", title: "Cria uma nova aba", alt: "Planilha com os dados importados e a janela para criar uma aba" },
      { step: 33, img: "34-wrong", slip: true, title: "Preenche a tabela", note: "Erro: tudo caiu na coluna A", dwell: 3400, alt: "Planilha com regiões e fórmulas juntas, como texto, na coluna A" },
      { step: 36, img: "36-redo", at: [9.9, 39], title: "Refaz, uma coluna por vez", alt: "Planilha com a coluna A corrigida, só com as regiões" },
      { step: 38, img: "39-totals", at: [20.6, 39], title: "Calcula os cinco totais", alt: "Planilha com as cinco regiões e seus totais" },
      { step: 46, img: "47-saved", title: "Salva a planilha", alt: "Planilha salva como vendas-resumo.ods" },
      { report: true, title: "O resultado é conferido", note: "Por um programa, fora do modelo" },
    ];
    const stage = $("#stage"), cursor = $("#stage-cursor"), click = $("#stage-click"), report = $("#stage-report");
    const list = $("#moments"), logLine = $("#stage-log"), ticks = $("#ticks");
    const playBtn = $("#replay-play"), playLabel = $("#replay-play-label");
    const outAction = $("#rp-action"), outTime = $("#rp-time");
    const total = data.actions[data.actions.length - 1][0];
    const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

    MOMENTS.forEach((m) => {
      m.idx = m.report ? data.actions.length - 1 : data.actions.findIndex((a) => a[1] === m.step);
      m.t = data.actions[m.idx][0];
    });

    const fallback = $("#stage-fallback");
    const frames = MOMENTS.map((m) => {
      if (m.report) return null;
      if (m.img === "39-totals") return fallback;
      const img = new Image();
      img.alt = m.alt;
      img.src = `./assets/run/${m.img}.webp`;
      stage.insertBefore(img, cursor);
      return img;
    });

    const rows = data.totals.map(([region, sheet, csv]) =>
      `<tr><th scope="row">${esc(region)}</th><td>${fmt(sheet)}</td><td>${fmt(csv)}</td><td class="ok">${Math.abs(sheet - csv) <= 0.02 ? "confere" : "difere"}</td></tr>`).join("");
    report.innerHTML = `<h3>Os cinco totais batem com o CSV</h3>
      <table><thead><tr><th scope="col">Região</th><th scope="col">Planilha</th><th scope="col">CSV</th><th scope="col">Resultado</th></tr></thead><tbody>${rows}</tbody></table>
      <p>O verificador leu a aba Resumo no arquivo salvo e recalculou os totais a partir do <code>vendas.csv</code>.</p>`;

    const items = MOMENTS.map((m, i) => {
      const li = document.createElement("li");
      if (m.slip) li.classList.add("is-slip");
      li.innerHTML = `<button type="button"><span>${esc(m.title)}${m.note ? `<small>${esc(m.note)}</small>` : ""}</span>${m.report ? "" : `<time>${clock(m.t)}</time>`}</button>`;
      $("button", li).addEventListener("click", () => goTo(i));
      list.appendChild(li);
      return li;
    });

    ticks.innerHTML = data.actions.map((a) =>
      `<i${a[1] === 33 ? ' class="is-slip"' : ""} style="--at:${((a[0] / total) * 100).toFixed(2)}%"></i>`).join("") + "<b></b>";

    let now = -1, timer = 0, auto = !reduced, fresh = true, pulse = null, press = null, leg = null;
    let shown = { n: 0, t: 0 }, stopCount = () => {};
    function show(i) {
      const m = MOMENTS[i];
      now = i;
      frames.forEach((img, k) => img && img.classList.toggle("is-on", k === i));
      report.hidden = !m.report;
      cursor.classList.toggle("is-on", !!m.at);
      if (m.at) {
        cursor.style.setProperty("--x", `${m.at[0]}%`);
        cursor.style.setProperty("--y", `${m.at[1]}%`);
        click.style.setProperty("--x", `${m.at[0]}%`);
        click.style.setProperty("--y", `${m.at[1]}%`);
      }
      // Ring where the log has a click, once the cursor gets there.
      pulse?.cancel();
      press?.cancel();
      pulse = press = null;
      if (!fresh && m.at && data.actions[m.idx][2] === "click") {
        pulse = animate(click, [{ opacity: 1, transform: "scale(0.4)" }, { opacity: 0, transform: "scale(1)" }],
          { duration: 520, delay: 600, easing: OUT });
        press = animate(cursor, [{ transform: "scale(1)" }, { transform: "scale(0.78)", offset: 0.4 }, { transform: "scale(1)" }],
          { duration: 300, delay: 520, easing: OUT });
      }
      items.forEach((li, k) => {
        li.classList.toggle("is-done", k < i);
        li.classList.toggle("is-now", k === i);
        if (k === i) $("button", li).setAttribute("aria-current", "step");
        else $("button", li).removeAttribute("aria-current");
      });
      const a = data.actions[m.idx];
      logLine.textContent = m.report
        ? `report.json  {"pass":true,"sheetName":"Resumo"}  sha256 do CSV ${data.sha256.slice(0, 12)}…`
        : `desktop.jsonl  ${JSON.stringify({ step: a[1], action: a[2], durationMs: a[3], ok: !!a[4] })}`;
      stopCount();
      const from = shown, to = { n: m.idx + 1, t: m.t };
      stopCount = tween(0, 1, fresh ? 0 : 620, (k) => {
        shown = { n: from.n + (to.n - from.n) * k, t: from.t + (to.t - from.t) * k };
        outAction.textContent = Math.round(shown.n);
        outTime.textContent = clock(shown.t);
      });
      if (!fresh) animate(logLine, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: OUT });
      ticks.style.setProperty("--p", (m.t / total).toFixed(4));
    }
    function pause(ended) {
      clearTimeout(timer);
      leg?.cancel();
      root.classList.remove("is-playing");
      playLabel.textContent = ended === true ? "Rever" : "Assistir";
    }
    function next() {
      if (now >= MOMENTS.length - 1) { pause(true); return; }
      show(now + 1);
      if (now === MOMENTS.length - 1) { pause(true); return; }
      const dwell = MOMENTS[now].dwell || 2300;
      timer = setTimeout(next, dwell);
      leg?.cancel();
      leg = animate(items[now], [{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }],
        { duration: dwell, easing: "linear", fill: "forwards", pseudoElement: "::after" });
    }
    function play() {
      clearTimeout(timer);
      root.classList.add("is-playing");
      playLabel.textContent = "Pausar";
      if (fresh || now >= MOMENTS.length - 1) now = -1;
      fresh = false;
      next();
    }
    function goTo(i) {
      auto = fresh = false;
      pause(i === MOMENTS.length - 1);
      if (i !== now) show(i);
    }
    const toggle = () => {
      auto = false;
      if (root.classList.contains("is-playing")) pause(); else play();
    };
    playBtn.addEventListener("click", toggle);

    // Pointer shortcuts for controls that already exist as buttons: click the capture, drag the timeline.
    const flash = $("#stage-flash");
    stage.addEventListener("click", (e) => {
      if (e.target.closest(".stage-report")) return;
      toggle();
      flash.classList.toggle("is-pause", !root.classList.contains("is-playing"));
      animate(flash, [{ opacity: 1, transform: "scale(0.7)" }, { opacity: 0, transform: "scale(1.25)" }], { duration: 560, easing: OUT });
    });
    const seek = (e) => {
      const r = ticks.getBoundingClientRect();
      const t = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * total;
      let best = 0;
      MOMENTS.forEach((m, i) => { if (Math.abs(m.t - t) < Math.abs(MOMENTS[best].t - t)) best = i; });
      goTo(best);
    };
    ticks.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      try { ticks.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      ticks.classList.add("is-drag");
      seek(e);
    });
    ticks.addEventListener("pointermove", (e) => { if (ticks.classList.contains("is-drag")) seek(e); });
    ["pointerup", "pointercancel", "lostpointercapture"].forEach((n) => ticks.addEventListener(n, () => ticks.classList.remove("is-drag")));

    // Plays once on its own when visible; reduced motion opens on the finished sheet instead.
    show(reduced ? 6 : 0);
    if (auto && "IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        setTimeout(() => { if (auto) play(); }, 1400);
      }, { threshold: 0.4 });
      io.observe(stage);
    }
  })();

  /* ------------------------------------------------------------------ */
  /* The session: stations on three tracks (code, uia, vision)          */
  /* ------------------------------------------------------------------ */
  const LANES = ["code", "uia", "vision"];
  const STATIONS = [
    { lane: 1, action: "open", target: "monitor 0", terminal: true,
      say: "Sessão aberta no monitor 0. Worker nativo em Rust, primeiro frame em 107 ms.",
      log: { step: 1, action: "open", backend: "win32-user32", durationMs: 107 }, calls: 1, dwell: 500 },
    { lane: 1, action: "elements", target: "5 alvos",
      say: "Árvore de acessibilidade lida sem imagem: 5 alvos encontrados.",
      log: { step: 2, action: "elements", includeImage: false, count: 5, durationMs: 66 }, calls: 1, dwell: 600 },
    { lane: 1, action: "click_mark", target: "campo",
      say: "Alvo claro, confiança 0,94 e margem 0,41. O clique vai pela UIA, sem screenshot.",
      log: { step: 3, action: "click_mark", mark: 1, route: "uia", conf: 0.94 }, calls: 1, dwell: 700 },
    { lane: 1, action: "type", target: "EchoFlow OK",
      say: "Digita “EchoFlow OK” no campo focado.",
      log: { step: 4, action: "type", text: "EchoFlow OK", durationMs: 253 }, calls: 1, dwell: 600 },
    { lane: 1, action: "click_mark", target: "Confirmar",
      say: "Confirmar, confiança 0,97. Continua na linha uia.",
      log: { step: 5, action: "click_mark", mark: 2, route: "uia", conf: 0.97 }, calls: 1, dwell: 700 },
    { lane: 2, action: "click", target: "Baixar CSV",
      say: "Dois links “Baixar…” a 0,05 um do outro, abaixo de 0,12. A rota desce para visão: LFM3-VL-2B local num recorte de 128×128 px acha o certo com 0,93.",
      log: { step: 6, action: "click", route: "vision", reason: "ambiguous", gap: 0.05, conf: 0.93 }, calls: 1, dwell: 1500 },
    { lane: 0, action: "verify", target: "SHA-256",
      say: "O arquivo baixado é conferido fora do modelo. O SHA-256 confere.",
      log: { step: 7, action: "verify", route: "code", file: "echoflow-sample.csv", match: true }, calls: 0, dwell: 900 },
    { lane: 0, action: "report", target: "report.json", terminal: true,
      say: "Critério de pronto cumprido. Sessão encerrada e report.json gravado.",
      log: { action: "stop", stopReason: "done", report: "report.json", success: true }, calls: 0, dwell: 0 },
  ];

  const map = {
    svg: $("#map-svg"),
    orientation: null,
    points: [],
    lengths: [],
    route: null,
    total: 0,
    train: null,
    stations: [],
    pts: [],
  };

  // Drawn at the SVG's real pixel width, so type and strokes keep their true size.
  // Track changes get gaps equal to the lane distance (45-degree diagonals); straight gaps share the rest.
  function layout(width, vertical) {
    const laneGap = vertical ? 54 : 54;
    const diag = STATIONS.map((s, i) => (i ? Math.abs(s.lane - STATIONS[i - 1].lane) * laneGap : 0));
    const along = [0];
    if (vertical) {
      for (let i = 1; i < STATIONS.length; i++) along.push(along[i - 1] + (diag[i] ? diag[i] + 18 : 58));
      const x0 = 34, y0 = 52;
      const W = width, H = y0 + along[along.length - 1] + 40;
      const laneX = (l) => x0 + l * laneGap;
      return { W, H, vertical, pt: (i) => [laneX(STATIONS[i].lane), y0 + along[i]], lanePos: laneX, start: y0 - 22, end: H - 18, labelX: x0 + 2 * laneGap + 30 };
    }
    const x0 = 84, x1 = width - 56, y0 = 84;
    const diagSum = diag.reduce((a, b) => a + (b ? b + 14 : 0), 0);
    const flat = diag.slice(1).filter((d) => !d).length;
    const flatGap = Math.max(46, (x1 - x0 - diagSum) / flat);
    for (let i = 1; i < STATIONS.length; i++) along.push(along[i - 1] + (diag[i] ? diag[i] + 14 : flatGap));
    const W = width, H = y0 + 2 * laneGap + 80;
    const laneY = (l) => y0 + l * laneGap;
    return { W, H, vertical, pt: (i) => [x0 + along[i], laneY(STATIONS[i].lane)], lanePos: laneY, start: x0 - 26, end: W - 22 };
  }

  function routeD(L, upTo = STATIONS.length - 1) {
    let d = "";
    for (let i = 0; i <= upTo; i++) {
      const [x, y] = L.pt(i);
      if (i === 0) { d += `M${x} ${y}`; continue; }
      const [px, py] = L.pt(i - 1);
      if (L.vertical) {
        const dx = Math.abs(x - px);
        if (dx) d += ` L${px} ${y - dx} L${x} ${y}`; else d += ` L${x} ${y}`;
      } else {
        const dy = Math.abs(y - py);
        if (dy) d += ` L${x - dy} ${py} L${x} ${y}`; else d += ` L${x} ${y}`;
      }
    }
    return d;
  }

  function buildMap() {
    const width = Math.round(map.svg.parentElement.getBoundingClientRect().width) - 2;
    if (map.route && Math.abs(width - (map.width || 0)) < 4) return;
    if (map.route && session && !session.done) return; // never re-route a moving train
    map.width = width;
    const vertical = width < 520;
    map.orientation = vertical;
    const L = layout(width, vertical);
    const svg = map.svg;
    svg.innerHTML = "";
    svg.setAttribute("viewBox", `0 0 ${L.W} ${L.H}`);

    // Idle tracks with their labels.
    const tracks = svgEl("g", { class: "tracks" }, svg);
    LANES.forEach((name, l) => {
      const p = L.lanePos(l);
      const d = vertical ? `M${p} ${L.start} V${L.end}` : `M${L.start} ${p} H${L.end}`;
      svgEl("path", { class: "track", d }, tracks);
      const t = svgEl("text", vertical
        ? { class: "track-label", x: p, y: L.start - 12, "text-anchor": "middle" }
        : { class: "track-label", x: L.start - 10, y: p + 4, "text-anchor": "end" }, tracks);
      t.textContent = name;
    });

    const d = routeD(L);
    svgEl("path", { class: "route-ghost", d }, svg);
    map.route = svgEl("path", { class: "route", d }, svg);
    map.total = map.route.getTotalLength();
    map.route.style.strokeDasharray = `${map.total} ${map.total}`;
    map.route.style.strokeDashoffset = `${map.total}`;

    // Cumulative length at each station.
    const probe = svgEl("path", {}, svg);
    map.lengths = STATIONS.map((_, i) => { probe.setAttribute("d", routeD(L, i)); return i ? probe.getTotalLength() : 0; });
    probe.remove();

    // Stations with labels.
    map.stations = STATIONS.map((s, i) => {
      const [x, y] = L.pt(i);
      const g = svgEl("g", { class: s.terminal ? "terminal" : "station" }, svg);
      svgEl("rect", { class: "st-hit", x: x - 20, y: y - 20, width: 40, height: 40 }, g);
      // With no run in progress, pointing at a station tells what happens there.
      g.addEventListener("pointerenter", (e) => {
        if (e.pointerType === "mouse" && (!session || session.done)) readout.textContent = s.say;
      });
      g.addEventListener("pointerleave", () => { readout.textContent = said; });
      if (s.terminal) svgEl("rect", { x: x - 8, y: y - 8, width: 16, height: 16, rx: 3 }, g);
      else svgEl("circle", { cx: x, cy: y, r: 7 }, g);
      let ax, ay, tx, ty, anchor;
      if (vertical) {
        anchor = "start"; ax = tx = L.labelX; ay = y - 2; ty = y + 13;
      } else {
        anchor = "middle"; ax = tx = x;
        const above = s.lane === 0 ? !s.terminal : s.lane === 1 ? i % 2 === 0 : false;
        if (above) { ay = y - 32; ty = y - 17; } else { ay = y + 27; ty = y + 42; }
      }
      const a = svgEl("text", { class: "st-action", x: ax, y: ay, "text-anchor": anchor }, g);
      a.textContent = s.action;
      const t = svgEl("text", { class: "st-target", x: tx, y: ty, "text-anchor": anchor }, g);
      t.textContent = s.target;
      if (vertical) svgEl("path", { d: `M${x + 10} ${y} H${L.labelX - 8}`, stroke: "var(--line)", "stroke-width": 1, "stroke-dasharray": "2 4" }, g);
      return g;
    });

    map.pts = STATIONS.map((_, i) => L.pt(i));
    const [sx, sy] = L.pt(0);
    map.train = svgEl("circle", { class: "train", cx: sx, cy: sy, r: 6, opacity: 0 }, svg);
    restorePaint();
  }

  /* ------------------------------------------------------------------ */
  /* Running the session                                                */
  /* ------------------------------------------------------------------ */
  const runBtn = $("#run"), runLabel = $("#run-label"), stopBtn = $("#stop");
  const readout = $("#readout"), logEl = $("#log");
  const meters = { calls: $("#m-calls"), time: $("#m-time"), step: $("#m-step") };
  const lens = $("#lens");
  let session = null; // { aborted, reached, progressLen, t0, timer, calls }
  let seq = 0, haltTimer = 0;
  const clearHalt = () => {
    clearTimeout(haltTimer);
    lens.classList.remove("is-halt");
    $("#lens-tag").textContent = "Agente no controle, monitor 0";
  };
  let said = readout.textContent;
  const say = (text) => {
    said = readout.textContent = text;
    animate(readout, [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: OUT });
  };
  // A ring that leaves a station, like the one around the agent's clicks.
  function ping(i, bad = false, delay = 0) {
    if (reduced || !map.pts[i]) return;
    const [cx, cy] = map.pts[i];
    const ring = svgEl("circle", { class: `ping${bad ? " is-bad" : ""}`, cx, cy, r: 26 }, map.svg);
    const a = animate(ring, [{ opacity: 1, transform: "scale(0.3)" }, { opacity: 0, transform: "scale(1)" }], { duration: 640, delay, easing: OUT });
    if (a) a.onfinish = a.oncancel = () => ring.remove(); else ring.remove();
  }
  const bump = (el, value) => {
    if (el.textContent === String(value)) return;
    el.textContent = value;
    animate(el, [{ opacity: 0.2, transform: "translateY(7px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: OUT });
  };

  class Aborted extends Error {}
  const wait = (ms, s) => new Promise((res, rej) => {
    const t = setTimeout(() => (s.aborted ? rej(new Aborted()) : res()), reduced ? Math.min(ms, 150) : ms);
    s.cancel = () => { clearTimeout(t); rej(new Aborted()); };
  });

  function setProgress(len) {
    if (!map.route) return;
    map.route.style.strokeDashoffset = `${Math.max(0, map.total - len)}`;
    const p = map.route.getPointAtLength(Math.min(len, map.total));
    map.train.setAttribute("cx", p.x);
    map.train.setAttribute("cy", p.y);
  }

  function travel(fromLen, toLen, s) {
    const dist = toLen - fromLen;
    const dur = reduced ? 0 : Math.min(1100, 320 + dist * 4.2);
    return new Promise((res, rej) => {
      if (!dur) { setProgress(toLen); s.progressLen = toLen; return res(); }
      const t0 = performance.now();
      let raf = 0;
      const frame = (t) => {
        if (s.aborted) { cancelAnimationFrame(raf); return rej(new Aborted()); }
        const k = Math.min(1, (t - t0) / dur);
        s.progressLen = fromLen + dist * easeInOut(k);
        setProgress(s.progressLen);
        if (k < 1) raf = requestAnimationFrame(frame); else res();
      };
      raf = requestAnimationFrame(frame);
      s.cancel = () => { cancelAnimationFrame(raf); rej(new Aborted()); };
    });
  }

  function log(obj, bad = false) {
    const li = document.createElement("li");
    li.textContent = JSON.stringify(obj);
    if (bad) li.className = "is-bad";
    logEl.appendChild(li);
    animate(li, [{ opacity: 0, transform: "translateX(-14px)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: OUT });
    while (logEl.children.length > 4) logEl.firstElementChild.remove();
  }

  function paintStations(reached, current, halt) {
    map.stations.forEach((g, i) => {
      g.classList.toggle("is-visited", i <= reached && i !== current);
      g.classList.toggle("is-current", i === current && !halt);
      g.classList.toggle("is-halt", i === current && !!halt);
    });
  }
  function restorePaint() {
    if (!session) return;
    setProgress(session.progressLen || 0);
    map.train.setAttribute("opacity", 1);
    if (session.halted) map.train.classList.add("is-halt");
    paintStations(session.reached, session.halted ? session.reached + 1 : -1, session.halted);
  }

  async function sha256Ok() {
    try {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("id,status,message\n1,ok,EchoFlow OK\n"));
      return [...new Uint8Array(buf)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch { return null; }
  }

  async function run() {
    if (session && !session.done) return;
    buildMap();
    const s = { id: ++seq, aborted: false, done: false, reached: -1, progressLen: 0, calls: 0, t0: performance.now() };
    session = s;
    logEl.innerHTML = "";
    map.train.classList.remove("is-halt");
    map.train.setAttribute("opacity", 1);
    paintStations(-1, -1);
    setProgress(0);
    meters.calls.textContent = "0"; meters.step.textContent = "0"; meters.time.textContent = "0:00";
    runBtn.disabled = true; stopBtn.disabled = false;
    clearHalt();
    lens.classList.add("is-on");
    s.timer = setInterval(() => {
      const sec = Math.floor((performance.now() - s.t0) / 1000);
      meters.time.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    }, 250);
    try {
      for (let i = 0; i < STATIONS.length; i++) {
        const st = STATIONS[i];
        if (i > 0) await travel(map.lengths[i - 1], map.lengths[i], s);
        s.reached = i;
        paintStations(i, -1);
        s.calls += st.calls;
        ping(i);
        bump(meters.calls, s.calls);
        bump(meters.step, i + 1);
        let text = st.say;
        if (st.action === "verify") {
          const h = await sha256Ok();
          if (s.aborted) throw new Aborted();
          if (h) text = `O arquivo baixado é conferido fora do modelo. SHA-256 ${h}… confere.`;
        }
        say(text);
        log(st.log);
        if (st.dwell) await wait(st.dwell, s);
      }
      s.done = true;
      lens.classList.remove("is-on");
      runLabel.textContent = "De novo";
      STATIONS.forEach((_, i) => ping(i, false, 160 + i * 70));
    } catch (e) {
      if (!(e instanceof Aborted)) throw e;
    } finally {
      clearInterval(s.timer);
      s.done = true;
      runBtn.disabled = false;
      stopBtn.disabled = true;
    }
  }

  function stop() {
    const s = session;
    if (!s || s.done || s.aborted) return;
    s.aborted = true;
    s.halted = true;
    if (s.cancel) s.cancel();
    map.train.classList.add("is-halt");
    paintStations(s.reached, s.reached + 1 < STATIONS.length ? s.reached + 1 : s.reached, true);
    say("Parado. Teclas e botões soltos em cerca de 15 ms, e a próxima ação foi rejeitada.");
    // The train brakes hard: a short jolt, and the edge of the screen tightens.
    ping(Math.min(s.reached + 1, STATIONS.length - 1), true);
    animate(map.svg, [{ transform: "none" }, { transform: "translateX(6px)" }, { transform: "translateX(-4px)" }, { transform: "translateX(2px)" }, { transform: "none" }], { duration: 320, easing: OUT });
    animate(lens, [{ borderWidth: "14px" }, { borderWidth: "2px" }], { duration: 420, easing: OUT });
    log({ action: "stop", stopReason: "user", releaseOnlyMs: 15 }, true);
    log({ action: "click", ok: false, error: "session stopped" }, true);
    lens.classList.remove("is-on"); lens.classList.add("is-halt");
    $("#lens-tag").textContent = "Parado pelo usuário";
    runLabel.textContent = "De novo";
    clearTimeout(haltTimer);
    haltTimer = setTimeout(clearHalt, 900);
  }

  runBtn.addEventListener("click", () => {
    const fig = $(".map");
    const r = fig.getBoundingClientRect();
    if (r.top < 64 || r.bottom > innerHeight) fig.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
    run();
  });
  stopBtn.addEventListener("click", stop);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") stop(); });

  buildMap();
  if (!reduced && map.route) {
    // One-time track draw, held until the map is on screen.
    const draws = $$(".map-svg .track, .map-svg .route-ghost").map((p, i) => {
      const len = p.getTotalLength();
      return animate(p, [{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }],
        { duration: 1100, delay: 120 + i * 110, easing: OUT, fill: "backwards" });
    }).concat(map.stations.map((g, i) => animate(g, [{ opacity: 0, transform: "scale(0.5)" }, { opacity: 1, transform: "scale(1)" }],
      { duration: 460, delay: 420 + i * 80, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)", fill: "backwards" }))).filter(Boolean);
    addEventListener("beforeprint", () => draws.forEach((a) => a.finish()));
    if (draws.length && "IntersectionObserver" in window) {
      draws.forEach((a) => a.pause());
      const io = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        draws.forEach((a) => a.play());
      }, { threshold: 0.3 });
      io.observe($(".map"));
    }
  }
  let rz = 0;
  addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(buildMap, 120); });

  /* ------------------------------------------------------------------ */
  /* Router junction                                                    */
  /* ------------------------------------------------------------------ */
  (function router() {
    const code = $("#r-code"), conf = $("#r-conf"), gap = $("#r-gap");
    const confOut = $("#r-conf-out"), gapOut = $("#r-gap-out"), verdict = $("#junction-caption");
    const form = $("#router-form"), cases = $$("#cases button");
    const live = $("#j-live"), train = $("#j-train"), ring = $("#j-ring");
    const CASES = { code: [true, 0.86, 0.31], uia: [false, 0.86, 0.31], vision: [false, 0.86, 0.05] };
    const PATHS = {
      code: [[44, 125], [150, 125], [205, 70], [330, 70]],
      uia: [[44, 125], [150, 125], [330, 125]],
      vision: [[44, 125], [150, 125], [205, 180], [330, 180]],
    };
    let shownLine = "", runs = [], stopTween = () => {};
    // The step leaves as a train and paints the line the router picked.
    function depart(line) {
      const pts = PATHS[line];
      const legs = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
      const total = legs.reduce((a, b) => a + b, 0);
      const len = total - legs[0], end = pts[pts.length - 1];
      runs.forEach((a) => a?.cancel());
      live.setAttribute("d", `M${pts.slice(1).map((p) => p.join(" ")).join(" L")}`);
      let sum = 0;
      const stops = pts.map((p, i) => {
        if (i) sum += legs[i - 1];
        return { transform: `translate(${p[0]}px, ${p[1]}px)`, opacity: 1, offset: i === pts.length - 1 ? 1 : sum / total };
      });
      const time = { duration: 900, easing: IN_OUT, fill: "backwards" };
      runs = [
        animate(train, stops, time),
        animate(live, [
          { strokeDasharray: `${len} ${len + 12}`, strokeDashoffset: len + 6 },
          { strokeDasharray: `${len} ${len + 12}`, strokeDashoffset: len + 6, offset: legs[0] / total },
          { strokeDasharray: `${len} ${len + 12}`, strokeDashoffset: 0 }], time),
        animate(ring, [
          { opacity: 1, transform: `translate(${end[0]}px, ${end[1]}px) scale(0.3)` },
          { opacity: 0, transform: `translate(${end[0]}px, ${end[1]}px) scale(1)` }], { duration: 600, delay: 820, easing: OUT }),
      ];
    }
    const setOut = (out, value, ok) => {
      out.textContent = fmt(value);
      if (out.dataset.ok && out.dataset.ok !== String(ok)) {
        animate(out, [{ transform: "scale(1.35)" }, { transform: "scale(1)" }], { duration: 320, easing: OUT });
      }
      out.dataset.ok = ok;
    };
    const paint = (input, ok) => {
      const pct = ((+input.value - +input.min) / (+input.max - +input.min)) * 100;
      input.style.setProperty("--fill", `${pct}%`);
      input.style.setProperty("--fill-color", ok ? "var(--blue)" : "var(--text-3)");
    };
    function paintInputs() {
      const c = +conf.value, g = +gap.value;
      setOut(confOut, c, c >= 0.7);
      setOut(gapOut, g, g >= 0.12);
      conf.disabled = gap.disabled = code.checked;
      paint(conf, c >= 0.7);
      paint(gap, g >= 0.12);
    }
    function decide(isCode, c, g) {
      let line, html;
      if (isCode) {
        line = "code";
        html = "<strong>Linha code.</strong> O passo se resolve por arquivo ou HTTP. A tela não é tocada e nenhum token de imagem é gasto.";
      } else if (c >= 0.7 && g >= 0.12) {
        line = "uia";
        html = `<strong>Linha uia.</strong> Confiança ${fmt(c)} acima de 0,70 e margem ${fmt(g)} acima de 0,12. O clique vai pela árvore de acessibilidade, sem screenshot.`;
      } else {
        line = "vision";
        const why = c < 0.7 ? `a confiança ${fmt(c)} está abaixo de 0,70` : `dois candidatos estão a ${fmt(g)} um do outro, abaixo de 0,12`;
        html = `<strong>Linha vision.</strong> Há dúvida: ${why}. Um VLM local olha um recorte da tela e, se ainda falhar, a decisão volta ao agente via MCP.`;
      }
      $$(".j-ends > g").forEach((g2) => g2.classList.toggle("is-on", g2.dataset.end === line));
      verdict.innerHTML = html;
      if (line === shownLine) return;
      if (shownLine) {
        animate(verdict, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 360, easing: OUT });
      }
      shownLine = line;
      depart(line);
    }
    const mark = (name) => cases.forEach((b) => b.setAttribute("aria-pressed", b.dataset.case === name));
    function showCase(name) {
      const [isCode, c, g] = CASES[name];
      const c0 = +conf.value, g0 = +gap.value;
      stopTween();
      mark(name);
      code.checked = isCode;
      decide(isCode, c, g);
      stopTween = tween(0, 1, 500, (k) => {
        conf.value = c0 + (c - c0) * k;
        gap.value = g0 + (g - g0) * k;
        paintInputs();
      });
    }
    // Changes made by scrolling (motion.js) are not announced, and a person's own change always wins.
    const byHand = () => { form.dataset.user = "1"; verdict.setAttribute("aria-live", "polite"); };
    [code, conf, gap].forEach((i) => i.addEventListener("input", () => {
      byHand();
      stopTween();
      mark("");
      paintInputs();
      decide(code.checked, +conf.value, +gap.value);
    }));
    cases.forEach((b) => b.addEventListener("click", () => {
      byHand();
      const again = b.dataset.case === shownLine;
      showCase(b.dataset.case);
      if (again) depart(shownLine);
    }));
    form.addEventListener("echoflow:case", (e) => {
      verdict.setAttribute("aria-live", "off");
      showCase(e.detail);
    });
    form.addEventListener("echoflow:depart", () => depart(shownLine));
    paintInputs();
    decide(code.checked, +conf.value, +gap.value);
  })();

  /* ------------------------------------------------------------------ */
  /* Timetable: 69 versioned runs                                       */
  /* ------------------------------------------------------------------ */
  (function timetable() {
    const data = window.ECHOFLOW_RUNS || [];
    const rows = $("#tt-rows"), out = $("#tt-readout");
    const groups = [
      { name: "Codex", match: (h) => h.startsWith("codex") },
      { name: "Claude Code", match: (h) => h === "claude" },
      { name: "Antigravity", match: (h) => h === "agy" },
      { name: "Aceitação roteirizada", match: (h) => h === "desktop-acceptance", note: "sem modelo" },
    ];
    for (const g of groups) {
      const list = data.filter((r) => g.match(r[1]));
      if (!list.length) continue;
      const ok = list.filter((r) => r[4]).length;
      const row = document.createElement("div");
      row.className = "tt-row";
      row.innerHTML = `<div class="tt-name">${g.name}<span>${ok}/${list.length} passaram${g.note ? `, ${g.note}` : ""}</span></div><div class="tt-marks" role="group" aria-label="Execuções ${esc(g.name)}"></div>`;
      const marks = $(".tt-marks", row);
      for (const r of list) {
        const [id, , backend, os, success, steps, secs, utc] = r;
        const b = document.createElement("button");
        b.type = "button";
        b.className = "run" + (success ? "" : " is-fail");
        b.tabIndex = marks.childElementCount ? -1 : 0;
        b.setAttribute("aria-label", `${id}, ${success ? "passou" : "falhou"}`);
        const show = () => {
          $$(".run.is-sel").forEach((x) => x.classList.remove("is-sel"));
          b.classList.add("is-sel");
          const res = success ? "passou" : `<span class="bad">falhou, preservada</span>`;
          out.innerHTML = `${esc(id)}: ${res}. ${esc(backend)}, ${os === "win" ? "Windows" : "Linux"}, ${steps} passos${secs ? `, ${fmt(secs)} s` : ""}. ${esc(fmtUtc(utc))}.`;
        };
        b.addEventListener("mouseenter", show);
        b.addEventListener("focus", show);
        b.addEventListener("click", show);
        marks.appendChild(b);
      }
      marks.addEventListener("keydown", (e) => {
        const all = [...marks.children], i = all.indexOf(e.target);
        const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
        if (i < 0 || to === undefined) return;
        e.preventDefault();
        all[to]?.focus();
      });
      marks.addEventListener("focusin", (e) => [...marks.children].forEach((x) => { x.tabIndex = x === e.target ? 0 : -1; }));
      rows.appendChild(row);
    }
  })();

  /* ------------------------------------------------------------------ */
  /* Rust vs PowerShell                                                 */
  /* ------------------------------------------------------------------ */
  (function bench() {
    // Medians and gains from docs/windows-desktop.md; its gains use unrounded medians.
    const rows = [
      ["Parar e soltar entradas", 14.5, 364.5, 25.2],
      ["Recorte 64×48", 1.4, 32.6, 22.8],
      ["Abrir sessão e 1º frame", 107.3, 583.9, 5.4],
      ["Screenshot PNG 1920×1080", 15.6, 83.3, 5.3],
      ["Screenshot JPEG 1280", 17.7, 65.6, 3.7],
      ["Elementos UIA, sem imagem", 66.3, 174.6, 2.6],
      ["Elementos UIA, com JPEG 1280", 66.6, 113.9, 1.7],
      ["Esperar a tela estabilizar (400 ms)", 405.6, 496.6, 1.2],
    ];
    const w = (v) => `${Math.max(3, ((Math.log10(v) + 0.3) / 3.1) * 100).toFixed(1)}%`;
    $("#bench-table tbody").innerHTML = rows.map(([op, rs, ps, gain]) => `
      <tr>
        <th scope="row">${op}</th>
        <td><span class="bars" aria-hidden="true"><i class="rs" style="--w:${w(rs)}"></i><i class="ps" style="--w:${w(ps)};--t:${Math.round(Math.min(1900, 420 * gain))}ms"></i></span></td>
        <td class="num">${fmt(rs, 1)}</td>
        <td class="num">${fmt(ps, 1)}</td>
        <td class="num gain">${fmt(gain, 1)}×</td>
      </tr>`).join("");
  })();

  /* Code tokens and the brand stay untranslated by browser auto-translate */
  $$("code, .brand span, .map-svg, .tag").forEach((el) => el.setAttribute("translate", "no"));

  /* Compare table labels for the stacked mobile layout */
  (function compareLabels() {
    $$(".compare").forEach((table) => {
      const heads = $$("thead th", table).map((th) => th.textContent.trim());
      $$("tbody tr", table).forEach((tr) => $$("td", tr).forEach((td, i) => td.setAttribute("data-label", heads[i + 1] || "")));
    });
  })();

  /* ------------------------------------------------------------------ */
  /* Tabs, copy, bar state                                              */
  /* ------------------------------------------------------------------ */
  (function tabs() {
    const list = $$('[role="tab"]');
    const glide = glider($(".tabs"));
    const select = (t, focus) => {
      list.forEach((x) => {
        const on = x === t;
        x.setAttribute("aria-selected", on);
        x.tabIndex = on ? 0 : -1;
        $("#" + x.getAttribute("aria-controls")).hidden = !on;
      });
      glide(t);
      if (focus) t.focus();
    };
    list.forEach((t, i) => {
      t.addEventListener("click", () => {
        if (t.getAttribute("aria-selected") === "true") return;
        select(t);
        animate($("#" + t.getAttribute("aria-controls")), [{ opacity: 0, transform: `translateX(${i ? 28 : -28}px)` }, { opacity: 1, transform: "none" }], { duration: 380, easing: OUT });
      });
      t.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        e.preventDefault();
        select(list[(i + (e.key === "ArrowRight" ? 1 : -1) + list.length) % list.length], true);
      });
    });
    if (/linux|ubuntu/i.test(navigator.userAgent) && !/android/i.test(navigator.userAgent)) select(list[1]);
    else glide(list[0]);
  })();

  // The buttons have a fixed aria-label, so the result is announced separately.
  // A step you have taken becomes a visited station.
  const visit = (el) => el.closest(".steps li")?.classList.add("is-visited");
  $$(".steps a").forEach((a) => a.addEventListener("click", () => visit(a)));
  const copyTimers = new WeakMap();
  const copyStatus = document.createElement("p");
  copyStatus.className = "sr-only";
  copyStatus.setAttribute("role", "status");
  document.body.appendChild(copyStatus);
  $$(".copy").forEach((b) => b.addEventListener("click", async () => {
    const text = b.parentElement.querySelector("code").innerText;
    let ok = true;
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = Object.assign(document.createElement("textarea"), { value: text });
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
      b.focus({ preventScroll: true });
    }
    b.textContent = ok ? "Copiado" : "Não copiou";
    b.classList.toggle("is-done", ok);
    b.classList.toggle("is-failed", !ok);
    copyStatus.textContent = ok ? "Copiado" : "Não foi possível copiar";
    animate(b, [{ transform: "scale(0.9)" }, { transform: "scale(1.06)", offset: 0.5 }, { transform: "scale(1)" }], { duration: 340, easing: OUT });
    if (ok) {
      visit(b);
      animate(b.parentElement, [{ borderColor: "var(--blue)", backgroundColor: "var(--blue-wash)", offset: 0 }], { duration: 900, easing: OUT });
    }
    clearTimeout(copyTimers.get(b));
    copyTimers.set(b, setTimeout(() => {
      b.textContent = "Copiar";
      b.classList.remove("is-done", "is-failed");
      copyStatus.textContent = "";
    }, 1600));
  }));

  (function bar() {
    const bar = $("#bar");
    const links = $$(".nav a");
    const glide = glider($(".nav"));
    let active = null;
    links.forEach((a) => {
      a.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") glide(a); });
      a.addEventListener("pointerleave", () => glide(active));
    });
    addEventListener("scroll", () => bar.classList.toggle("is-scrolled", scrollY > 8), { passive: true });
    if (!("IntersectionObserver" in window)) return;
    const inView = new Set();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) inView[e.isIntersecting ? "add" : "delete"](`#${e.target.id}`);
      // At most one link is marked (the later section at a border), and none at the top or between sections.
      const current = links.filter((a) => inView.has(a.getAttribute("href"))).pop() || null;
      if (current !== active) glide(active = current);
      links.forEach((a) => {
        a.classList.toggle("is-current", a === current);
        if (a === current) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    links.forEach((a) => { const s = $(a.getAttribute("href")); if (s) io.observe(s); });
  })();
})();
