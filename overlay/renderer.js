const svgLayer = document.getElementById("svg-layer");
const domLayer = document.getElementById("dom-layer");
const SVG_NS = "http://www.w3.org/2000/svg";

const activeAnnotations = new Map();

function ensureGlowDefs() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  svgLayer.setAttribute("viewBox", `0 0 ${width} ${height}`);

  if (!svgLayer.querySelector("#skydive-glow")) {
    const defs = document.createElementNS(SVG_NS, "defs");
    defs.innerHTML = `
      <filter id="skydive-glow" x="-40%" y="-40%" width="180%" height="180%">
        <feGaussianBlur stdDeviation="4.5" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
    `;
    svgLayer.appendChild(defs);
  }
}

function clampNorm(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 500;
  return Math.max(0, Math.min(1000, num));
}

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function clearAllImmediate() {
  for (const entry of activeAnnotations.values()) {
    clearTimeout(entry.fadeTimer);
    clearTimeout(entry.removeTimer);
    entry.domEl.remove();
    if (entry.svgEl) entry.svgEl.remove();
  }
  activeAnnotations.clear();
}

function removeAnnotation(id, immediate = false) {
  const entry = activeAnnotations.get(id);
  if (!entry) return;
  clearTimeout(entry.fadeTimer);
  clearTimeout(entry.removeTimer);

  if (immediate) {
    entry.domEl.remove();
    if (entry.svgEl) entry.svgEl.remove();
    activeAnnotations.delete(id);
    return;
  }

  entry.domEl.classList.add("exiting");
  if (entry.svgEl) {
    entry.svgEl.style.transition = "opacity 320ms ease";
    entry.svgEl.style.opacity = "0";
  }
  entry.removeTimer = setTimeout(() => {
    entry.domEl.remove();
    if (entry.svgEl) entry.svgEl.remove();
    activeAnnotations.delete(id);
  }, 340);
}

function renderAnnotation(msg) {
  ensureGlowDefs();
  const id = typeof msg.id === "string" ? msg.id : `ann_${Date.now()}`;
  removeAnnotation(id, true);

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const nx = clampNorm(msg.x);
  const ny = clampNorm(msg.y);
  const px = (nx / 1000) * vw;
  const py = (ny / 1000) * vh;
  const shape = msg.shape === "arrow" || msg.shape === "box" ? msg.shape : "circle";
  const label = typeof msg.label === "string" && msg.label.trim() ? msg.label.trim() : "Look here";
  const stepNum =
    typeof msg.step === "number" && Number.isFinite(msg.step) && msg.step >= 1
      ? Math.round(msg.step)
      : null;
  const caption =
    typeof msg.caption === "string" && msg.caption.trim() ? msg.caption.trim() : "";
  const isGuidedPin = stepNum !== null || caption.length > 0;
  const durationMs =
    typeof msg.duration_ms === "number" && Number.isFinite(msg.duration_ms)
      ? Math.max(400, Math.min(60_000, msg.duration_ms))
      : 6000;

  let svgEl = null;
  if (shape === "box") {
    const w = Math.max(100, vw * 0.14);
    const h = Math.max(60, vh * 0.09);
    const x = px - w / 2;
    const y = py - h / 2;
    const corner = 14;

    svgEl = createSvgElement("g", { filter: "url(#skydive-glow)" });
    svgEl.appendChild(
      createSvgElement("rect", {
        x,
        y,
        width: w,
        height: h,
        rx: 10,
        fill: "rgba(56, 189, 248, 0.10)",
        stroke: "rgba(56, 189, 248, 0.92)",
        "stroke-width": 2.2,
      }),
    );
    svgEl.appendChild(
      createSvgElement("path", {
        d: `M ${x} ${y + corner} L ${x} ${y} L ${x + corner} ${y}
            M ${x + w - corner} ${y} L ${x + w} ${y} L ${x + w} ${y + corner}
            M ${x + w} ${y + h - corner} L ${x + w} ${y + h} L ${x + w - corner} ${y + h}
            M ${x + corner} ${y + h} L ${x} ${y + h} L ${x} ${y + h - corner}`,
        fill: "none",
        stroke: "#e0f2fe",
        "stroke-width": 2.8,
        "stroke-linecap": "round",
      }),
    );
    svgLayer.appendChild(svgEl);
  } else if (shape === "arrow") {
    const offsetX = px > vw * 0.72 ? 84 : -84;
    const offsetY = py < vh * 0.22 ? 80 : -80;
    const startX = px + offsetX;
    const startY = py + offsetY;
    const angle = Math.atan2(py - startY, px - startX);
    const headLen = 18;
    const hx1 = px - headLen * Math.cos(angle - Math.PI / 6);
    const hy1 = py - headLen * Math.sin(angle - Math.PI / 6);
    const hx2 = px - headLen * Math.cos(angle + Math.PI / 6);
    const hy2 = py - headLen * Math.sin(angle + Math.PI / 6);

    svgEl = createSvgElement("g", { filter: "url(#skydive-glow)" });
    svgEl.appendChild(
      createSvgElement("line", {
        x1: startX,
        y1: startY,
        x2: px,
        y2: py,
        stroke: "#38bdf8",
        "stroke-width": 3.8,
        "stroke-linecap": "round",
      }),
    );
    svgEl.appendChild(
      createSvgElement("path", {
        d: `M ${hx1} ${hy1} L ${px} ${py} L ${hx2} ${hy2}`,
        fill: "none",
        stroke: "#e0f2fe",
        "stroke-width": 3.8,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
    svgEl.appendChild(
      createSvgElement("circle", { cx: px, cy: py, r: 5.5, fill: "#e0f2fe" }),
    );
    svgLayer.appendChild(svgEl);
  }

  const domEl = document.createElement("div");
  domEl.className = "annotation-node";

  if (shape === "circle") {
    const ringWrap = document.createElement("div");
    ringWrap.className = "ring-wrap";
    ringWrap.style.left = `${px}px`;
    ringWrap.style.top = `${py}px`;

    const ripple = document.createElement("div");
    ripple.className = "ring-ripple";
    const core = document.createElement("div");
    core.className = "ring-core";
    const dot = document.createElement("div");
    dot.className = "ring-dot";

    ringWrap.appendChild(ripple);
    ringWrap.appendChild(core);
    ringWrap.appendChild(dot);
    domEl.appendChild(ringWrap);
  }

  const pill = document.createElement("div");
  pill.className = isGuidedPin
    ? `label-pill callout-pin${stepNum === null ? " no-step" : ""}`
    : "label-pill";

  // Auto-flip vertically near macOS Menu Bar (y < 80 -> below) and Dock (y > 880 -> above).
  const nearMenuBar = ny < 80;
  const nearDock = ny > 880;
  const labelAbove = nearDock ? true : nearMenuBar ? false : ny > 760;
  const alignRight = nx > 720;
  const pillWidthEst = isGuidedPin ? 248 : 230;
  const rawLeft = alignRight ? px - pillWidthEst : px + 34;
  const clampedLeft = Math.max(16, Math.min(vw - pillWidthEst - 16, rawLeft));
  const rawTop = nearMenuBar
    ? py + 34
    : nearDock
      ? py - 74
      : labelAbove
        ? py - 66
        : py + 28;
  const clampedTop = Math.max(16, Math.min(vh - 64, rawTop));

  pill.style.left = `${clampedLeft}px`;
  pill.style.top = `${clampedTop}px`;

  if (isGuidedPin) {
    if (stepNum !== null) {
      const badge = document.createElement("span");
      badge.className = "callout-step-badge";
      badge.textContent = String(stepNum);
      pill.appendChild(badge);
    }
    const copy = document.createElement("div");
    copy.className = "callout-copy";
    const titleSpan = document.createElement("span");
    titleSpan.className = "callout-title";
    titleSpan.textContent = caption || label;
    copy.appendChild(titleSpan);
    pill.appendChild(copy);
  } else {
    const textSpan = document.createElement("span");
    textSpan.textContent = label;
    const coordsSpan = document.createElement("span");
    coordsSpan.className = "label-coords";
    coordsSpan.textContent = `(${Math.round(nx)}, ${Math.round(ny)})`;
    pill.appendChild(textSpan);
    pill.appendChild(coordsSpan);
  }
  domEl.appendChild(pill);

  domLayer.appendChild(domEl);

  const fadeDelay = Math.max(100, durationMs - 340);
  const fadeTimer = setTimeout(() => removeAnnotation(id, false), fadeDelay);

  activeAnnotations.set(id, { domEl, svgEl, fadeTimer, removeTimer: null });
}

let trailGroup = null;
let trailPath = null;
let trailDot = null;
let trailPoints = [];
let trailFadeTimer = null;

function updateGestureTrail(msg) {
  ensureGlowDefs();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const px = (clampNorm(msg.x) / 1000) * vw;
  const py = (clampNorm(msg.y) / 1000) * vh;

  if (trailFadeTimer) {
    clearTimeout(trailFadeTimer);
    trailFadeTimer = null;
  }

  if (msg.phase === "start" || !trailGroup) {
    if (trailGroup) trailGroup.remove();
    trailPoints = [[px, py]];
    trailGroup = createSvgElement("g", { filter: "url(#skydive-glow)" });
    trailGroup.style.transition = "opacity 280ms ease";
    trailGroup.style.opacity = "1";
    trailPath = createSvgElement("path", {
      d: `M ${px} ${py}`,
      fill: "none",
      stroke: "#38bdf8",
      "stroke-width": 4,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      opacity: "0.95",
    });
    trailDot = createSvgElement("circle", {
      cx: px,
      cy: py,
      r: 6,
      fill: "#e0f2fe",
    });
    trailGroup.appendChild(trailPath);
    trailGroup.appendChild(trailDot);
    svgLayer.appendChild(trailGroup);
    return;
  }

  trailPoints.push([px, py]);
  if (trailPath && trailDot) {
    const d = trailPoints
      .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt[0].toFixed(1)} ${pt[1].toFixed(1)}`)
      .join(" ");
    trailPath.setAttribute("d", d);
    trailDot.setAttribute("cx", String(px));
    trailDot.setAttribute("cy", String(py));
  }

  if (msg.phase === "end" && trailGroup) {
    const finishingGroup = trailGroup;
    finishingGroup.style.opacity = "0";
    trailFadeTimer = setTimeout(() => {
      finishingGroup.remove();
      if (trailGroup === finishingGroup) {
        trailGroup = null;
        trailPath = null;
        trailDot = null;
        trailPoints = [];
      }
    }, 300);
  }
}

let currentOrbTop = 44;

function applyOrbTopOffset(rawOrbTop) {
  const parsed = Number(rawOrbTop);
  if (!Number.isFinite(parsed)) return;
  currentOrbTop = Math.max(0, Math.round(parsed));
  document.documentElement.style.setProperty("--skydive-orb-top", `${currentOrbTop}px`);
  updateTopStackPositions();
}

function getTopBannerBase() {
  const isOrbVisible = Boolean(orbEl && orbEl.classList.contains("visible"));
  return isOrbVisible ? currentOrbTop + 86 : currentOrbTop + 8;
}

function updateTopStackPositions() {
  const baseTop = getTopBannerBase();
  let nextTop = baseTop;
  if (approvalBannerEl) {
    approvalBannerEl.style.top = `${nextTop}px`;
    nextTop += (approvalBannerEl.offsetHeight || 48) + 10;
  }
  if (actionToastEl) {
    actionToastEl.style.top = `${nextTop}px`;
    nextTop += (actionToastEl.offsetHeight || 36) + 8;
  }
  if (gestureToastEl) {
    gestureToastEl.style.top = `${nextTop}px`;
  }
}

let gestureToastEl = null;
let gestureToastTimer = null;

function showGestureToast(gesture) {
  if (gestureToastTimer) clearTimeout(gestureToastTimer);
  if (gestureToastEl) gestureToastEl.remove();

  const el = document.createElement("div");
  el.className = "label-pill top-center-pill";
  el.style.top = `${getTopBannerBase()}px`;
  el.style.maxWidth = "none";
  el.style.whiteSpace = "nowrap";
  el.style.borderColor = "rgba(56, 189, 248, 0.55)";
  el.textContent = `Gesture · ${String(gesture).replace(/_/g, " ")}`;
  domLayer.appendChild(el);
  gestureToastEl = el;
  updateTopStackPositions();

  gestureToastTimer = setTimeout(() => {
    el.classList.add("exiting");
    setTimeout(() => {
      el.remove();
      if (gestureToastEl === el) gestureToastEl = null;
      updateTopStackPositions();
    }, 240);
  }, 1500);
}

function showClickPulse(nxRaw, nyRaw) {
  ensureGlowDefs();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const px = (clampNorm(nxRaw) / 1000) * vw;
  const py = (clampNorm(nyRaw) / 1000) * vh;

  const g = createSvgElement("g", { filter: "url(#skydive-glow)" });
  const ring = createSvgElement("circle", {
    cx: px,
    cy: py,
    r: 10,
    fill: "rgba(56, 189, 248, 0.18)",
    stroke: "#7dd3fc",
    "stroke-width": 2.5,
  });
  const hLine = createSvgElement("line", {
    x1: px - 18,
    y1: py,
    x2: px + 18,
    y2: py,
    stroke: "#e0f2fe",
    "stroke-width": 1.8,
    "stroke-linecap": "round",
  });
  const vLine = createSvgElement("line", {
    x1: px,
    y1: py - 18,
    x2: px,
    y2: py + 18,
    stroke: "#e0f2fe",
    "stroke-width": 1.8,
    "stroke-linecap": "round",
  });
  g.appendChild(ring);
  g.appendChild(hLine);
  g.appendChild(vLine);
  svgLayer.appendChild(g);

  g.style.transition = "opacity 520ms ease-out";
  requestAnimationFrame(() => {
    ring.setAttribute("r", "34");
    ring.style.transition = "r 420ms ease-out";
    g.style.opacity = "0";
  });
  setTimeout(() => g.remove(), 620);
}

let approvalBannerEl = null;

function setApprovalBanner(msg) {
  if (approvalBannerEl) {
    approvalBannerEl.remove();
    approvalBannerEl = null;
  }
  if (!msg.active) {
    updateTopStackPositions();
    return;
  }

  const summary = typeof msg.summary === "string" && msg.summary.trim() ? msg.summary.trim() : "Action";
  const appLabel = typeof msg.app === "string" && msg.app.trim() ? ` in ${msg.app.trim()}` : "";

  const el = document.createElement("div");
  el.className = "label-pill top-center-pill";
  el.style.top = `${getTopBannerBase()}px`;
  el.style.maxWidth = "min(90vw, 680px)";
  el.style.whiteSpace = "normal";
  el.style.textAlign = "center";
  el.style.padding = "10px 16px";
  el.style.borderRadius = "12px";
  el.style.borderColor = "rgba(251, 191, 36, 0.45)";
  el.style.background = "rgba(28, 22, 12, 0.78)";
  el.style.color = "#fef3c7";
  el.style.fontSize = "12.5px";
  el.textContent = `Pending: ${summary}${appLabel} — Say "Yes / Send it" or press ⌘⇧Return (Esc to cancel)`;
  domLayer.appendChild(el);
  approvalBannerEl = el;
  updateTopStackPositions();
}

let actionToastEl = null;
let actionToastTimer = null;

function showActionToast(ok, text) {
  if (actionToastTimer) clearTimeout(actionToastTimer);
  if (actionToastEl) actionToastEl.remove();

  const el = document.createElement("div");
  el.className = "label-pill top-center-pill";
  el.style.top = `${getTopBannerBase()}px`;
  el.style.maxWidth = "min(85vw, 460px)";
  el.style.whiteSpace = "nowrap";
  el.style.overflow = "hidden";
  el.style.textOverflow = "ellipsis";
  el.style.borderColor = ok ? "rgba(52, 211, 153, 0.38)" : "rgba(251, 113, 133, 0.45)";
  el.style.background = ok ? "rgba(12, 24, 24, 0.76)" : "rgba(30, 14, 20, 0.78)";
  el.style.color = ok ? "#d1fae5" : "#ffe4e6";
  el.textContent = `${ok ? "✓" : "✕"} ${String(text || "")}`;
  domLayer.appendChild(el);
  actionToastEl = el;
  updateTopStackPositions();

  actionToastTimer = setTimeout(() => {
    el.classList.add("exiting");
    setTimeout(() => {
      el.remove();
      if (actionToastEl === el) actionToastEl = null;
      updateTopStackPositions();
    }, 240);
  }, 2200);
}

const orbEl = document.getElementById("skydive-orb");
const orbLabelEl = document.getElementById("skydive-orb-label");
let orbStoppedTimer = null;
let lastOrbKey = null;

function setSkydiveOrbState(msg) {
  if (!orbEl || !orbLabelEl) return;

  const state = typeof msg.state === "string" ? msg.state.trim() : "";
  const label = typeof msg.label === "string" ? msg.label.trim() : "";
  const speakerName = typeof msg.speakerName === "string" ? msg.speakerName.trim() : "";
  const effectiveState = !state || state === "hidden" || state === "sleeping" ? "hidden" : state;
  const nextKey = `${effectiveState}|${effectiveState === "hidden" ? "" : label}|${effectiveState === "hidden" ? "" : speakerName}`;

  // Ignore identical consecutive payloads so CSS animations never reset mid-cycle.
  if (nextKey === lastOrbKey) {
    return;
  }
  lastOrbKey = nextKey;

  if (orbStoppedTimer) {
    clearTimeout(orbStoppedTimer);
    orbStoppedTimer = null;
  }

  orbEl.classList.remove("visible", "state-sleeping", "state-listening", "state-working", "state-speaking", "state-stopped");

  if (effectiveState === "hidden") {
    orbLabelEl.textContent = "";
    orbLabelEl.classList.remove("visible");
    updateTopStackPositions();
    return;
  }

  orbEl.classList.add("visible", `state-${effectiveState}`);

  let text = label;
  if (!text) {
    if (effectiveState === "listening") text = speakerName || "";
    else if (effectiveState === "stopped") text = "Stopped";
  }
  if (text) {
    orbLabelEl.textContent = text;
    orbLabelEl.classList.add("visible");
  } else {
    orbLabelEl.textContent = "";
    orbLabelEl.classList.remove("visible");
  }
  updateTopStackPositions();

  if (effectiveState === "stopped") {
    orbStoppedTimer = setTimeout(() => {
      orbStoppedTimer = null;
      lastOrbKey = "hidden||";
      orbEl.classList.remove("state-stopped", "visible");
      orbLabelEl.textContent = "";
      orbLabelEl.classList.remove("visible");
      updateTopStackPositions();
    }, 1200);
  }
}

// Initialize notch/menu-bar top offset from query params passed by overlay/main.js.
const initParams = new URLSearchParams(window.location.search);
if (initParams.has("orbTop")) {
  applyOrbTopOffset(initParams.get("orbTop"));
} else {
  applyOrbTopOffset(44);
}

window.addEventListener("resize", ensureGlowDefs);
ensureGlowDefs();

window.skydiveOverlay.onEvent((msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "display_metrics") {
    applyOrbTopOffset(msg.orbTop);
  } else if (msg.type === "annotate") {
    renderAnnotation(msg);
  } else if (msg.type === "click_pulse") {
    showClickPulse(msg.x, msg.y);
  } else if (msg.type === "skydive_state") {
    setSkydiveOrbState(msg);
  } else if (msg.type === "approval_banner") {
    setApprovalBanner(msg);
  } else if (msg.type === "action_toast") {
    showActionToast(Boolean(msg.ok), msg.text);
  } else if (msg.type === "gesture_trail") {
    updateGestureTrail(msg);
  } else if (msg.type === "gesture_event" && msg.gesture) {
    showGestureToast(msg.gesture);
  } else if (msg.type === "kill_switch") {
    clearAllImmediate();
    setApprovalBanner({ active: false });
    setSkydiveOrbState({ state: "stopped", label: "Stopped" });
    if (trailGroup) {
      trailGroup.remove();
      trailGroup = null;
      trailPath = null;
      trailDot = null;
      trailPoints = [];
    }
  } else if (msg.type === "clear_annotations") {
    clearAllImmediate();
    setApprovalBanner({ active: false });
    if (trailGroup) {
      trailGroup.remove();
      trailGroup = null;
      trailPath = null;
      trailDot = null;
      trailPoints = [];
    }
  }
});
