/* EchoFlow site motion: the page route, entrances, the pinned router, and pointer feedback.
   Loaded after main.js. The page is complete without this file. */
(() => {
  "use strict";
  const html = document.documentElement;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (reduced || !("IntersectionObserver" in window) || !html.animate) return;

  $$(".hero h1 .w > span").forEach((s, i) => s.style.setProperty("--i", i));

  /* ------------------------------------------------------------------ */
  /* Entrances                                                          */
  /* ------------------------------------------------------------------ */
  function splitWords(h) {
    const words = h.textContent.trim().split(/\s+/);
    h.textContent = "";
    words.forEach((word, i) => {
      const outer = document.createElement("span"), inner = document.createElement("span");
      outer.className = "w";
      inner.textContent = word;
      inner.style.setProperty("--i", i);
      outer.appendChild(inner);
      h.append(outer, i < words.length - 1 ? " " : "");
    });
  }

  // Counts up to the number already written in the node, then puts the original text back.
  function countUp(node, ms, delay = 0) {
    const text = node.textContent;
    const m = text.match(/^(\d+)(,\d+)?/);
    if (!m) return;
    const digits = m[2] ? m[2].length - 1 : 0;
    const end = parseFloat(m[0].replace(",", ".")), rest = text.slice(m[0].length);
    const t0 = performance.now() + delay;
    const paint = (k) => {
      node.textContent = (end * k).toFixed(digits).replace(".", ",").padStart(m[0].length, " ") + rest;
    };
    paint(0);
    requestAnimationFrame(function frame(t) {
      const k = clamp((t - t0) / ms, 0, 1);
      if (k === 1) { node.textContent = text; return; }
      paint(1 - Math.pow(1 - k, 3));
      requestAnimationFrame(frame);
    });
  }

  function entrances() {
    const kinds = [
      [".section > h2, .split-copy h2", "words"],
      [".section-lede, .split-copy > p, .router-form, .bench > h3, .fig-note, .bench-legend, .tt-legend, .tt-row, .tt-readout, .tabs, .steps > li, .install-side > *, .line > li", "rise"],
      [".map, .junction", "frame"],
      [".compare thead tr, .compare tbody tr, .bench-table tbody tr, .faq details", "wipe"],
    ];
    const all = [];
    for (const [selector, kind] of kinds) {
      for (const el of $$(selector)) {
        if (kind === "words") splitWords(el);
        el.dataset.in = kind;
        all.push(el);
      }
    }
    $$(".tt-marks").forEach((marks) => {
      marks.style.setProperty("--n", marks.childElementCount);
      [...marks.children].forEach((b, i) => b.style.setProperty("--i", i));
    });

    const arrive = (el, delay) => {
      el.style.setProperty("--d", `${delay}ms`);
      el.classList.add("is-in");
      $$(".res b, td.gain", el).forEach((n) => countUp(n, n.matches(".gain") ? 1200 : 900, delay + 250));
      if (el.id === "provas-title") countUp($(".w > span", el), 1200);
      if (el.matches(".junction")) setTimeout(() => $("#router-form").dispatchEvent(new CustomEvent("echoflow:depart")), 500);
    };
    // The box reaches far above the screen, so whatever a jump skips has already arrived.
    const io = new IntersectionObserver((entries) => {
      let n = 0;
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        arrive(e.target, e.boundingClientRect.bottom < 0 ? 0 : Math.min(n++, 8) * 80);
      }
    }, { rootMargin: "100000px 0px -10% 0px" });
    all.forEach((el) => io.observe(el));
    // Keyboard focus never lands on something still hidden.
    document.addEventListener("focusin", (e) => {
      const el = e.target.closest?.("[data-in]:not(.is-in)");
      if (el) { io.unobserve(el); arrive(el, 0); }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Router: stays on screen while its three examples play              */
  /* ------------------------------------------------------------------ */
  const pin = { on: false, start: 0, length: 1, index: -1 };
  const section = $("#roteador"), box = $("#router-pin"), form = $("#router-form");
  const caseButtons = $$("#cases button"), caseBars = $$("#cases i");

  function measurePin() {
    section.classList.remove("pin-on");
    const vh = innerHeight, h = box.offsetHeight;
    pin.on = innerWidth > 1040 && h + 112 <= vh;
    if (!pin.on) {
      caseBars.forEach((b) => { b.style.transform = ""; });
      return;
    }
    const pad = parseFloat(getComputedStyle(section).paddingTop);
    const top = Math.max(88, Math.round((vh - h) / 2 + 16));
    pin.length = Math.round(vh * 1.5);
    section.style.setProperty("--pin-top", `${top}px`);
    section.style.setProperty("--pin-h", `${Math.round(pad + h + pin.length)}px`);
    section.classList.add("pin-on");
    pin.start = section.getBoundingClientRect().top + scrollY + pad - top;
  }

  function updatePin() {
    if (!pin.on) return;
    const p = (scrollY - pin.start) / pin.length;
    if (form.dataset.user) { caseBars.forEach((b) => { b.style.transform = ""; }); return; }
    const at = clamp(p, 0, 1) * caseButtons.length;
    const index = Math.min(caseButtons.length - 1, Math.floor(at));
    caseBars.forEach((b, i) => { b.style.transform = `scaleX(${clamp(at - i, 0, 1)})`; });
    if (index === pin.index) return;
    pin.index = index;
    form.dispatchEvent(new CustomEvent("echoflow:case", { detail: caseButtons[index].dataset.case }));
  }

  /* ------------------------------------------------------------------ */
  /* The page route                                                     */
  /* ------------------------------------------------------------------ */
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, attrs, parent) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return parent.appendChild(el);
  };

  const route = (() => {
    // Clipped to the page and behind the content, so it never adds scroll or covers text.
    const layer = document.createElement("div");
    layer.className = "journey-layer";
    layer.setAttribute("aria-hidden", "true");
    document.body.appendChild(layer);
    const svg = make("svg", { class: "journey" }, layer);
    const head = make("svg", { class: "journey-head", viewBox: "0 0 64 64" }, layer);
    make("path", { d: "M5 5 L17 43 L25 25 L43 17 Z" }, head);
    const foot = $(".foot");
    let legs = [], stops = [], knots = [], total = 0, startY = 0, endY = 0, maxScroll = 1;
    let cur = 0, angle = Math.PI / 2, raf = 0, last = 0, size = "";

    // Straight down a margin, then across the gap before the next section on 45-degree turns.
    function build() {
      const W = html.clientWidth, sections = $$("main > section");
      const pageY = (el) => el.getBoundingClientRect().top + scrollY;
      const H = Math.floor(document.body.getBoundingClientRect().height);
      maxScroll = Math.max(1, H - innerHeight);
      const key = `${W}x${H}x${innerHeight}`;
      if (key === size) return false;
      size = key;
      const first = getComputedStyle(sections[0]);
      const left = sections[0].getBoundingClientRect().left + parseFloat(first.paddingLeft);
      const off = Math.min(64, left / 2);
      const x = [left - off, W - left + off];
      const turn = off > 20 ? 28 : 12;
      const width = off > 20 ? 4 : 3;
      const footGap = parseFloat(getComputedStyle(foot).marginTop);
      const marks = $(".brand", foot).getBoundingClientRect();
      endY = Math.round(marks.top + scrollY + marks.height / 2);

      legs = []; stops = []; knots = []; total = 0;
      const add = (pts) => {
        let len = 0;
        const parts = pts.slice(1).map((p, i) => {
          const a = pts[i], l = Math.hypot(p[0] - a[0], p[1] - a[1]);
          const part = { a, b: p, at: len, len: l };
          len += l;
          return part;
        });
        legs.push({ parts, at: total, len, d: `M${pts.map((p) => p.join(" ")).join(" L")}` });
        total += len;
      };
      const reach = Math.min(190, innerHeight * 0.22);
      let side = 0, y = $("#bar").offsetHeight;
      const station = (s) => {
        const pad = parseFloat(getComputedStyle(s).paddingTop);
        const sy = pageY(s) + pad + (off > 20 ? 24 : 16);
        stops.push({ x: x[side], y: sy, at: total + sy - y });
        return sy;
      };
      startY = station(sections[0]);
      knots.push([y, 0]);
      const crossings = sections.slice(1).map((s) => [pageY(s) + parseFloat(getComputedStyle(s).paddingTop) / 2, s]);
      crossings.push([pageY(foot) - footGap / 2, null]);
      for (const [cy, s] of crossings) {
        const a = x[side], b = x[1 - side], dir = side ? -1 : 1;
        add([[a, y], [a, cy - turn]]);
        // The last crossing starts early, so the cursor still reaches the logo at the very end of the page.
        knots.push([cy - (s ? reach : reach * 1.5), total]);
        add([[a, cy - turn], [a + dir * turn, cy], [b - dir * turn, cy], [b, cy + turn]]);
        knots.push([cy + (s ? reach : 8), total]);
        side = 1 - side;
        y = cy + turn;
        if (s) station(s);
      }
      // Last stop: the logo in the footer.
      if (!side && off > 40) add([[x[0], y], [x[0], endY - turn], [x[0] + turn, endY], [marks.left - 14, endY]]);
      else add([[x[side], y], [x[side], endY]]);
      knots.push([endY, total]);

      svg.setAttribute("width", W);
      svg.setAttribute("height", H);
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.style.setProperty("--jw", width);
      svg.textContent = "";
      make("path", { class: "jr-idle", d: legs.map((l) => l.d).join(" ") }, svg);
      for (const l of legs) {
        l.el = make("path", { class: "jr-go", d: l.d, "stroke-dasharray": `${l.len} ${l.len + 8}` }, svg);
        l.drawn = -1;
      }
      for (const s of stops) {
        s.el = make("g", {}, svg);
        s.on = false;
        make("circle", { class: "jr-ring", cx: s.x, cy: s.y, r: 12 }, s.el);
        make("circle", { class: "jr-stop", cx: s.x, cy: s.y, r: off > 20 ? 7 : 5 }, s.el);
      }
      cur = Math.min(cur, total);
      return true;
    }

    // The cursor stays a bit below the middle of the screen, easing in at the top and out at the end.
    function target() {
      const s = clamp(scrollY, 0, maxScroll);
      const focus = Math.max(Math.min(startY + s * 1.7, s + innerHeight * 0.6), endY - (maxScroll - s) * 1.7);
      for (let i = 1; i < knots.length; i++) {
        const [y1, l1] = knots[i];
        if (focus > y1 && i < knots.length - 1) continue;
        const [y0, l0] = knots[i - 1];
        return l0 + (l1 - l0) * clamp((focus - y0) / Math.max(1, y1 - y0), 0, 1);
      }
      return total;
    }

    function paint(dt) {
      let here = null;
      for (const l of legs) {
        const drawn = clamp(cur - l.at, 0, l.len);
        if (drawn !== l.drawn) {
          l.drawn = drawn;
          l.el.setAttribute("stroke-dashoffset", l.len - drawn);
          l.el.setAttribute("visibility", drawn > 0 ? "visible" : "hidden");
        }
        if (!here && cur <= l.at + l.len) here = l;
      }
      here ||= legs[legs.length - 1];
      const along = clamp(cur - here.at, 0, here.len);
      const part = here.parts.find((p) => along <= p.at + p.len) || here.parts[here.parts.length - 1];
      const k = part.len ? (along - part.at) / part.len : 0;
      const px = part.a[0] + (part.b[0] - part.a[0]) * k, py = part.a[1] + (part.b[1] - part.a[1]) * k;
      const want = Math.atan2(part.b[1] - part.a[1], part.b[0] - part.a[0]);
      const diff = Math.atan2(Math.sin(want - angle), Math.cos(want - angle));
      angle += diff * (1 - Math.exp(-dt / 70));
      // The drawn cursor points up and to the left (-135 degrees), so it turns from there.
      head.style.transform = `translate3d(${px}px, ${py}px, 0) rotate(${angle + Math.PI * 0.75}rad)`;
      for (const s of stops) {
        const on = cur >= s.at - 1;
        if (on !== s.on) { s.on = on; s.el.classList.toggle("is-on", on); }
      }
      foot.classList.toggle("is-arrived", cur >= total - 6);
      return Math.abs(diff) > 0.01;
    }

    function frame(t) {
      const dt = Math.min(64, t - last || 16);
      last = t;
      const to = target();
      cur += (to - cur) * (1 - Math.exp(-dt / 130));
      const still = Math.abs(to - cur) < 0.4;
      if (still) cur = to;
      const turning = paint(dt);
      raf = still && !turning ? 0 : requestAnimationFrame(frame);
    }
    const wake = () => {
      if (raf) return;
      last = 0;
      raf = requestAnimationFrame(frame);
    };
    return {
      wake,
      layout() {
        build();
        wake();
      },
    };
  })();

  /* ------------------------------------------------------------------ */
  /* Pointer feedback                                                   */
  /* ------------------------------------------------------------------ */
  function pointer() {
    document.addEventListener("pointerdown", (e) => {
      const el = e.target.closest?.("a, button, summary, label, input, .stage, .ticks");
      if (!el || e.button || el.disabled) return;
      const ring = document.createElement("span");
      ring.className = `tap${el.matches(".btn-stop") ? " is-stop" : ""}`;
      ring.style.left = `${e.clientX}px`;
      ring.style.top = `${e.clientY}px`;
      document.body.appendChild(ring);
      const a = ring.animate([{ opacity: 1, transform: "scale(0.2)" }, { opacity: 0, transform: "scale(1)" }],
        { duration: 520, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
      a.onfinish = a.oncancel = () => ring.remove();
    });

    // The main actions lean towards the pointer. Stop never moves.
    if (!fine) return;
    $$(".hero .btn, #run").forEach((b) => {
      b.addEventListener("pointermove", (e) => {
        if (b.disabled) return;
        const r = b.getBoundingClientRect();
        b.classList.add("is-near");
        b.style.translate = `${((e.clientX - r.left) / r.width - 0.5) * 10}px ${((e.clientY - r.top) / r.height - 0.5) * 8}px`;
      });
      b.addEventListener("pointerleave", () => {
        b.classList.remove("is-near");
        b.style.translate = "";
      });
    });
  }

  /* ------------------------------------------------------------------ */
  html.classList.add("motion");
  try {
    entrances();
    pointer();
    let pending = 0, lastW = 0, lastH = 0;
    const relayout = () => {
      pending = 0;
      // Touch screens change the height a little while the address bar hides. That is not a real resize.
      if (innerWidth !== lastW || Math.abs(innerHeight - lastH) > (fine ? 0 : 120)) {
        lastW = innerWidth;
        lastH = innerHeight;
        measurePin();
      } else if (pin.on) {
        pin.start = section.getBoundingClientRect().top + scrollY
          + parseFloat(getComputedStyle(section).paddingTop) - parseFloat(section.style.getPropertyValue("--pin-top"));
      }
      route.layout();
      updatePin();
    };
    const schedule = () => { pending ||= requestAnimationFrame(relayout); };
    relayout();
    addEventListener("resize", schedule);
    if ("ResizeObserver" in window) new ResizeObserver(schedule).observe(document.body);
    addEventListener("scroll", () => { route.wake(); updatePin(); }, { passive: true });
  } catch (error) {
    // Never leave content hidden because an effect failed.
    html.classList.remove("motion");
    throw error;
  }
})();
