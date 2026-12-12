import { startRoom, esc } from "../shared/room.js";
import { sfx, toast, confetti, buzz, modal } from "../shared/fx.js";
import { loadSwmm } from "../engine/swmm.js";
import * as G from "./logic.js";

const RULES = `<h2>⛈️ How to play Storm Neighbors</h2>
<p class="muted">Everyone owns a yard on the same block. Every storm is routed by the real EPA SWMM 5.2 engine.
Keep water off your lot — but every drop you send away goes somewhere.</p>
<ul>
  <li>You hold <b>4 cards</b>. On your turn, <b>play one</b> (it costs $k from your savings) or <b>swap</b> one and save up. Tap a card to see a <b>what-if</b>: SWMM runs a 10-year storm with and without it.</li>
  <li>When everyone has played, a <b>storm</b> hits. Each round stands for several years, and you get the biggest storm of those years.</li>
  <li>Your <b>home value</b> drops with the deepest water in your yard ($5k per foot, more if it reaches the house) and when your <b>street floods</b> (−$${G.STREET_DAMAGE}k).</li>
  <li>Your <b>savings</b> grow $${G.INCOME}k a round. The city charges a <b>stormwater fee</b> of $1k per ${G.FEE_FT3.toLocaleString()} ft³ you pipe to the street, and bills the <b>creek repair</b> by each yard's share of the peak flow it sent.</li>
  <li><b>Compete</b>: highest net worth (home + savings) wins. <b>Co-op</b>: the block wins if its average net worth ends at $${G.COOP_GOAL}k or more and the creek survives.</li>
</ul>
<h3>How the water moves</h3>
<ul>
  <li><b>Keep</b> cards 🌱 hold or soak water on your lot: they cut the volume you pay fees on and the peak the sewer sees.</li>
  <li><b>Send</b> cards 🔧 move water off your lot faster — into one street sewer that also carries the whole uphill neighbourhood. When it fills, the street floods and every yard pipe backs up.</li>
  <li>Property lines are low ridges (${G.LINE_CREST} ft). Once a yard is deeper than that, it spills to the neighbour.</li>
  <li>Tap <b>🔬 Model</b> to see the SWMM objects and numbers, and download the .inp to open in SWMM yourself.</li>
</ul>`;

const app = document.getElementById("app");
let swmm;
try {
  swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
  G.setSimulator(swmm.run);
} catch (e) {
  app.innerHTML = `<main class="card"><h2>Couldn't start the SWMM engine</h2><p class="muted">${esc(e.message)}</p></main>`;
  throw e;
}

const COLORS = ["#ffc145", "#ff6b9a", "#4fe39a", "#b48cff"];
const money = (x) => `$${(+x).toFixed(1).replace(/\.0$/, "")}k`;

// ---------------------------------------------------------------- board geometry
const VW = 400, CREEK_W = 34, LW = VW - CREEK_W;
function layout(n) {
  if (n === 4) {
    const st = 46, h = 150, w = LW / 2;
    return {
      H: st * 2 + h * 2,
      streets: [{ y: 0, h: st, lots: [0, 1] }, { y: st + h * 2, h: st, lots: [2, 3] }],
      lots: [0, 1, 2, 3].map((i) => ({ x: (i % 2) * w, y: st + Math.floor(i / 2) * h, w, h, front: i < 2 ? "top" : "bottom" })),
    };
  }
  const st = 50, h = n === 2 ? 210 : 230, w = LW / n;
  return { H: h + st, streets: [{ y: h, h: st, lots: G.streets(n)[0] }],
    lots: Array.from({ length: n }, (_, i) => ({ x: i * w, y: 0, w, h, front: "bottom" })) };
}
function lineGeom(L, a, b) {
  const A = L.lots[a], B = L.lots[b];
  if (A.y === B.y) { const x = Math.max(A.x, B.x); return { x1: x, y1: A.y, x2: x, y2: A.y + A.h, dx: B.x > A.x ? 1 : -1, dy: 0 }; }
  const y = Math.max(A.y, B.y); return { x1: A.x, y1: y, x2: A.x + A.w, y2: y, dx: 0, dy: B.y > A.y ? 1 : -1 };
}
const streetFor = (L, i) => L.streets.find((st) => st.lots.includes(i));
const pondOf = (l) => ({ cx: l.x + l.w * 0.62, cy: l.front === "bottom" ? l.y + l.h * 0.3 : l.y + l.h * 0.7, rx: l.w * 0.3, ry: l.h * 0.15 });
const houseOf = (l) => {
  const w = l.w * 0.42, h = l.h * 0.2;
  return { x: l.x + l.w * 0.12, y: l.front === "bottom" ? l.y + l.h - h - 30 : l.y + 30, w, h };
};
/** Inlet (storm drain grate) in the street in front of lot l. */
const inletOf = (L, l, i) => {
  const st = streetFor(L, i);
  return { x: l.x + l.w * 0.8, y: l.front === "bottom" ? st.y + 6 : st.y + st.h - 6 };
};
const sewerY = (st) => st.y + st.h / 2 + 6;

function depthColor(d) {
  if (d >= G.DEPTH.house) return "#ff6b6b";
  if (d >= G.DEPTH.flooded) return "#4da3ff";
  return "#6fc3ff";
}
/** Pipe colour by how full it runs (flow / full-pipe capacity). */
function fullColor(r) {
  if (r >= 1) return "#ff6b6b";
  if (r >= 0.75) return "#ffb347";
  if (r >= 0.3) return "#4da3ff";
  return "#9fd4ff";
}

// ---------------------------------------------------------------- replay of the last storm
const REPLAY_MS = 9000;
let replay = null;     // { key, start, done }
let rerenderNow = null;
let raf = 0;
let modelView = localStorage.getItem("sn:model") === "1";

/** Frame at replay fraction t, linearly interpolated. */
function frameAt(storm, t) {
  const fr = storm.frames, x = t * (fr.length - 1), k = Math.min(fr.length - 2, Math.floor(x)), u = x - k;
  if (fr.length < 2) return fr[0];
  return fr[k].map((v, j) => v + (fr[k + 1][j] - v) * u);
}

function paintFrame(el, s, f, t) {
  const n = s.order.length, ls = G.lines(n), L = layout(n), fi = G.frameIndex(n), cap = s.storm.cap || null;
  const svg = el.querySelector(".sn-board");
  if (!svg) return;
  s.order.forEach((_, i) => drawPond(svg, L.lots[i], f[fi.yard + i], i));
  s.order.forEach((_, i) => {
    const w = f[fi.inlet + i];
    const e = svg.querySelector(`[data-street="${i}"]`);
    if (e) {
      const k = Math.max(0, Math.min(1, (w + 0.1) / 1.0));
      e.setAttribute("rx", (8 + 46 * k).toFixed(1)); e.setAttribute("ry", (3 + 14 * k).toFixed(1));
      e.setAttribute("opacity", w > -0.05 ? (0.35 + 0.5 * k).toFixed(2) : 0);
    }
    const q = f[fi.pipe + i], p = svg.querySelector(`[data-pipeflow="${i}"]`);
    if (p) {
      const r = cap ? Math.abs(q) / cap.pipe[i] : 0;
      p.setAttribute("stroke", fullColor(r));
      p.setAttribute("opacity", Math.abs(q) > 0.01 ? 1 : 0);
      p.style.animationDuration = `${Math.max(0.25, 1.4 - Math.abs(q) * 1.5).toFixed(2)}s`;
      p.style.animationDirection = q < 0 ? "reverse" : "normal";
    }
    const lab = svg.querySelector(`[data-pipelbl="${i}"]`);
    if (lab) lab.textContent = `${q.toFixed(2)} cfs`;
    const jl = svg.querySelector(`[data-inletlbl="${i}"]`);
    if (jl) jl.textContent = w > -0.05 ? `J${i} street +${Math.max(0, w).toFixed(2)}′` : `J${i} HGL ${w.toFixed(1)}′`;
  });
  G.sewerLinks(n).forEach((m, k) => {
    const q = f[fi.sewer + k], e = svg.querySelector(`[data-sewer="${m.id}"]`);
    if (!e) return;
    const r = cap ? q / cap.sewer[k] : 0;
    e.setAttribute("stroke", fullColor(r));
    e.style.animationDuration = `${Math.max(0.2, 1.6 - q * 0.12).toFixed(2)}s`;
    e.setAttribute("opacity", q > 0.02 ? 1 : 0.25);
    const lab = svg.querySelector(`[data-sewerlbl="${m.id}"]`);
    if (lab) lab.textContent = `${m.id} ${q.toFixed(1)}/${cap ? cap.sewer[k].toFixed(1) : "?"}`;
  });
  ls.forEach(([a, b], k) => {
    const q = f[fi.weir + k], arr = svg.querySelector(`[data-flow="${a}-${b}"]`);
    if (!arr) return;
    const g = lineGeom(L, a, b), sgn = q >= 0 ? 1 : -1;
    const mx = (g.x1 + g.x2) / 2, my = (g.y1 + g.y2) / 2;
    const ang = Math.atan2(g.dy * sgn, g.dx * sgn) * 180 / Math.PI;
    arr.setAttribute("transform", `translate(${mx} ${my}) rotate(${ang})`);
    arr.setAttribute("opacity", Math.min(1, Math.abs(q) / 0.15).toFixed(2));
  });
  paintProfile(el, s, f, s.order.indexOf(paintFrame.me ?? ""));
  const cq = f[fi.creek], creek = svg.querySelector(".creekwater");
  if (creek) {
    const k = Math.min(1, cq / (G.creekErode(n) * 1.3));
    creek.setAttribute("width", (8 + (CREEK_W - 10) * k).toFixed(1));
    creek.setAttribute("x", (LW + (CREEK_W - (8 + (CREEK_W - 10) * k)) / 2).toFixed(1));
    creek.setAttribute("fill", cq > G.creekErode(n) ? "#c9822b" : "#3a8fd6");
  }
  const cl = svg.querySelector(".creeklbl");
  if (cl) cl.textContent = `${cq.toFixed(1)} cfs`;
  const rain = el.querySelector(".sn-rain");
  const peakRain = s.storm._peakRain || (s.storm._peakRain = Math.max(...s.storm.frames.map((x) => x[0])) || 1);
  if (rain) rain.style.opacity = (Math.min(1, f[0] / peakRain) * 0.9).toFixed(2);
  const cur = el.querySelector(".hg-cursor");
  if (cur) cur.setAttribute("x1", (t * 100).toFixed(2)), cur.setAttribute("x2", (t * 100).toFixed(2));
  const clock = el.querySelector(".sn-clock");
  if (clock) {
    const mins = Math.round(t * 240);
    clock.textContent = `⏱ ${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")} · ${f[0].toFixed(1)} in/hr`;
  }
}

function tick(el, s) {
  cancelAnimationFrame(raf);
  if (!replay || !s.storm) return;
  const t = Math.min(1, (performance.now() - replay.start) / REPLAY_MS);
  paintFrame(el, s, frameAt(s.storm, t), t);
  if (t < 1) raf = requestAnimationFrame(() => tick(el, s));
  else { replay.done = true; if (rerenderNow) rerenderNow(); }
}

function drawPond(svg, l, d, i) {
  const p = pondOf(l), e = svg.querySelector(`[data-pond="${i}"]`), tx = svg.querySelector(`[data-depth="${i}"]`);
  if (!e) return;
  const k = Math.min(1, d / G.DEPTH.max);
  e.setAttribute("rx", (p.rx * (0.12 + 0.88 * Math.sqrt(k))).toFixed(1));
  e.setAttribute("ry", (p.ry * (0.12 + 0.88 * Math.sqrt(k))).toFixed(1));
  e.setAttribute("fill", depthColor(d));
  e.setAttribute("opacity", d < 0.02 ? 0 : (0.55 + 0.4 * k).toFixed(2));
  if (tx) tx.textContent = d >= 0.05 ? `${d.toFixed(2)} ft` : "";
  const h = svg.querySelector(`[data-housewater="${i}"]`);
  if (h) h.setAttribute("opacity", d >= G.DEPTH.house ? 0.85 : 0);
}

// ---------------------------------------------------------------- what-if previews
const previewCache = new Map();
const PREVIEW_T = [2, 10];
function previewMove(s, p, card, target) {
  const key = JSON.stringify([s.yards, s.crest, s.sewer, p, card, target]);
  if (!previewCache.has(key)) {
    if (previewCache.size > 60) previewCache.clear();
    try { previewCache.set(key, PREVIEW_T.map((T) => G.preview(s, p, card, target, T))); } catch (e) { console.error(e); previewCache.set(key, null); }
  }
  return previewCache.get(key);
}
/** "before → after", green when it got better (lower), red when worse. */
function delta(x, y, fmt, eps) {
  const cls = y < x - eps ? "up" : y > x + eps ? "down" : "same";
  return cls === "same" ? `<span class="pv-same">${fmt(x)}</span>` : `<span class="pv-${cls}">${fmt(x)} → ${fmt(y)}</span>`;
}
function previewHtml(s, me, pvs) {
  if (!pvs) return "";
  const ft = (v) => v.toFixed(2), k = (v) => money(v), cfs = (v) => v.toFixed(1);
  const cost = (r) => r.yards[me].damage + r.yards[me].bill;
  const nbrs = s.order.map((_, i) => i).filter((i) => i !== me);
  const nbrCost = (r) => nbrs.reduce((a, i) => a + r.yards[i].damage + r.yards[i].bill, 0);
  const streetTxt = (r) => (r.streets.some(Boolean) ? 1 : 0);
  const row = (label, f) => `<tr><td>${label}</td>${pvs.map(({ before: b, after: a }) => `<td>${f(b, a)}</td>`).join("")}</tr>`;
  return `<div class="pv"><div class="pv-h">🔬 What-if, run in SWMM now (lower is better)</div>
    <table class="pv-tab"><tr><th></th>${PREVIEW_T.map((T) => `<th>${T}-yr storm</th>`).join("")}</tr>
    ${row("Your yard peak", (b, a) => delta(b.yards[me].depth, a.yards[me].depth, (v) => ft(v) + " ft", 0.005))}
    ${row("You pipe away", (b, a) => delta(b.yards[me].budget.piped, a.yards[me].budget.piped, (v) => Math.round(v).toLocaleString() + " ft³", 20))}
    ${row("<b>Your cost</b>", (b, a) => "<b>" + delta(cost(b), cost(a), k, 0.05) + "</b>")}
    ${nbrs.length ? row("Neighbours' cost", (b, a) => delta(nbrCost(b), nbrCost(a), k, 0.05)) : ""}
    ${row("Street", (b, a) => delta(streetTxt(b), streetTxt(a), (v) => (v ? "floods" : "dry"), 0.5))}
    ${row("Creek peak", (b, a) => delta(b.creekPeak, a.creekPeak, (v) => cfs(v) + " cfs", 0.05))}
    </table></div>`;
}

// ---------------------------------------------------------------- storm report
function hydrograph(s, me) {
  const fr = s.storm.frames, n = s.order.length, fi = G.frameIndex(n);
  const W = 100, H = 40, N = fr.length - 1 || 1;
  const pr = Math.max(...fr.map((f) => f[0])) || 1;
  const bars = fr.map((f, k) => `<rect x="${(k / N * W - 0.8).toFixed(2)}" y="0" width="1.6" height="${(f[0] / pr * H * 0.35).toFixed(2)}" class="hg-rain"/>`).join("");
  const maxD = Math.max(G.DEPTH.house, ...fr.map((f) => Math.max(...s.order.map((_, i) => f[fi.yard + i]))));
  const line = (i) => fr.map((f, k) => `${k ? "L" : "M"}${(k / N * W).toFixed(2)} ${(H - f[fi.yard + i] / maxD * H * 0.62).toFixed(2)}`).join("");
  const creekMax = Math.max(G.creekErode(n), ...fr.map((f) => f[fi.creek]));
  const creek = fr.map((f, k) => `${k ? "L" : "M"}${(k / N * W).toFixed(2)} ${(H - f[fi.creek] / creekMax * H * 0.62).toFixed(2)}`).join("");
  const yErode = H - G.creekErode(n) / creekMax * H * 0.62, yHouse = H - G.DEPTH.house / maxD * H * 0.62;
  return `<svg class="sn-hg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    ${bars}
    <line x1="0" x2="${W}" y1="${yHouse.toFixed(2)}" y2="${yHouse.toFixed(2)}" class="hg-house"/>
    <path d="${creek}" class="hg-creek"/>
    <line x1="0" x2="${W}" y1="${yErode.toFixed(2)}" y2="${yErode.toFixed(2)}" class="hg-erode"/>
    ${s.order.map((_, i) => `<path d="${line(i)}" class="hg-y ${i === me ? "me" : ""}" stroke="${COLORS[i]}"/>`).join("")}
    <line class="hg-cursor" x1="0" x2="0" y1="0" y2="${H}"/>
  </svg>
  <div class="hg-key small"><span class="k-rain">▮ rain</span> <span class="k-y">— yard depth</span> <span class="k-creek">— creek flow</span> <span class="k-house">┄ house</span> <span class="k-erode">┄ erosive</span></div>`;
}

// ---------------------------------------------------------------- long profile (HGL)
const PW = 320, PH = 120;
function profGeom(s, me) {
  const prof = s.storm.prof;
  if (!prof) return null;
  const n = s.order.length, k = Math.max(0, G.streetOf(n, Math.max(0, me)));
  const p = prof[k], N = p.nodes.length;
  const xs = p.nodes.map((_, j) => 70 + j * ((PW - 90) / (N - 1)));
  const lo = Math.min(...p.nodes.map((q) => q.inv)) - 0.4, hi = Math.max(...p.ground) + G.DEPTH.max + 0.6;
  const y = (el) => PH - 14 - (el - lo) / (hi - lo) * (PH - 24);
  return { p, xs, y, k };
}
function profileSvg(s, me) {
  const g = profGeom(s, me);
  if (!g) return "";
  const { p, xs, y } = g;
  const nodes = p.nodes;
  const ground = `M0 ${y(nodes[0].rim + 0.6)} ` + nodes.map((q, j) => `L${xs[j]} ${y(q.rim)}`).join(" ") + ` L${PW} ${y(nodes[nodes.length - 1].rim)}`;
  const pipes = nodes.slice(0, -1).map((q, j) => {
    const r = nodes[j + 1], d = p.pipes[j];
    return `<path d="M${xs[j]} ${y(q.inv)} L${xs[j + 1]} ${y(r.inv)} L${xs[j + 1]} ${y(r.inv + d)} L${xs[j]} ${y(q.inv + d)} Z" class="pf-pipe"/>`;
  }).join("");
  const inlets = nodes.slice(0, -1).map((q, j) => `<rect x="${xs[j] - 3}" y="${y(q.rim)}" width="6" height="${y(q.inv) - y(q.rim)}" class="pf-mh"/>
    <rect data-jwater="${j}" x="${xs[j] - 9}" y="${y(q.rim)}" width="18" height="0" class="pf-street"/>
    <text x="${xs[j]}" y="${PH - 2}" class="pf-lbl">${q.id}</text>`).join("");
  const yards = p.yards.map((i, j) => {
    const gx = xs[j] - 46, gy = y(p.ground[j]);
    return `<rect x="${gx}" y="${y(p.ground[j] + G.DEPTH.max)}" width="30" height="${gy - y(p.ground[j] + G.DEPTH.max)}" class="pf-yard ${i === me ? "me" : ""}"/>
      <rect data-ywater="${i}" x="${gx}" y="${gy}" width="30" height="0" class="pf-ywater"/>
      <line x1="${gx}" x2="${gx + 30}" y1="${y(p.ground[j] + G.DEPTH.house)}" y2="${y(p.ground[j] + G.DEPTH.house)}" class="pf-house"/>
      <line x1="${gx + 30}" y1="${gy}" x2="${xs[j]}" y2="${y(p.pipeIn[j])}" class="pf-ypipe"/>
      <text x="${gx + 15}" y="${y(p.ground[j] + G.DEPTH.max) - 2}" class="pf-lbl">Y${i}${i === me ? " (you)" : ""}</text>`;
  }).join("");
  return `<svg class="sn-prof" viewBox="0 0 ${PW} ${PH}">
    <path d="${ground}" class="pf-ground"/>
    ${pipes}${inlets}${yards}
    <polygon points="${xs[nodes.length - 1] - 6},${y(nodes[nodes.length - 1].inv) + 6} ${xs[nodes.length - 1] + 6},${y(nodes[nodes.length - 1].inv)} ${xs[nodes.length - 1] - 6},${y(nodes[nodes.length - 1].inv) - 6}" class="pf-out"/>
    <text x="${xs[nodes.length - 1]}" y="${PH - 2}" class="pf-lbl">O creek</text>
    <path data-hgl d="" class="pf-hgl"/>
  </svg>
  <div class="hg-key small"><span class="k-creek">— HGL (water surface)</span> <span>▭ sewer pipe</span> <span class="k-house">┄ house</span> <span>street ${G.SEWER_SIZES[s.storm.sewer ?? s.sewer]}″ → creek</span></div>`;
}
function paintProfile(el, s, f, me) {
  const svg = el.querySelector(".sn-prof"), g = svg && profGeom(s, me);
  if (!g) return;
  const { p, xs, y } = g, n = s.order.length, fi = G.frameIndex(n), nodes = p.nodes;
  const heads = nodes.map((q, j) => {
    if (j < p.yards.length) return q.rim + f[fi.inlet + p.yards[j]];
    if (q.id === "C") return q.inv + (f[fi.junction] ?? 0);
    return q.inv + 0.3;
  });
  const hgl = svg.querySelector("[data-hgl]");
  if (hgl) hgl.setAttribute("d", heads.map((h, j) => `${j ? "L" : "M"}${xs[j].toFixed(1)} ${y(Math.max(nodes[j].inv, h)).toFixed(1)}`).join(" "));
  p.yards.forEach((i, j) => {
    const w = svg.querySelector(`[data-jwater="${j}"]`), over = heads[j] - nodes[j].rim;
    if (w) { w.setAttribute("y", y(nodes[j].rim + Math.max(0, over)).toFixed(1)); w.setAttribute("height", Math.max(0, y(nodes[j].rim) - y(nodes[j].rim + Math.max(0, over))).toFixed(1)); }
    const yw = svg.querySelector(`[data-ywater="${i}"]`), d = f[fi.yard + i], gr = p.ground[j];
    if (yw) { yw.setAttribute("y", y(gr + d).toFixed(1)); yw.setAttribute("height", Math.max(0, y(gr) - y(gr + d)).toFixed(1)); }
  });
}

function budgetBar(b) {
  const parts = [
    ["soaked", Math.max(0, b.soaked), "soaked in / held"],
    ["piped", Math.max(0, b.piped), "piped to street"],
    ["nbr", Math.max(0, b.toNbr), "to neighbours"],
    ["flood", Math.max(0, b.flooded + b.left), "still in yard / flooded"],
  ];
  const tot = parts.reduce((a, p) => a + p[1], 0) || 1;
  const recv = b.toNbr < -10 ? ` <span class="small muted">+${Math.round(-b.toNbr).toLocaleString()} ft³ from neighbours</span>` : "";
  return `<div class="wb">${parts.map(([k, v, t]) => (v > 0 ? `<i class="wb-${k}" style="width:${(v / tot * 100).toFixed(1)}%" title="${t}: ${Math.round(v).toLocaleString()} ft³"></i>` : "")).join("")}</div>${recv}`;
}

/** One or two sentences on what the storm teaches, from what actually happened. */
function lessons(s) {
  const r = s.storm, n = s.order.length, out = [];
  const nm = (i) => esc(s.names[s.order[i]] || "?");
  const flooded = r.streets.map((f, k) => (f ? k : -1)).filter((k) => k >= 0);
  if (flooded.length) out.push(`🚧 The street sewer surcharged: the uphill neighbourhood plus every yard pipe sent more than the ${G.SEWER_SIZES[r.sewer ?? s.sewer]}″ pipe could carry, so water came up out of the inlets. Pipes upstream back up when that happens.`);
  if (r.creekLoss) out.push(`🏞️ The creek peaked at ${r.creekPeak} cfs, above the ${G.creekErode(n)} cfs that scours its banks. Faster drainage = higher peak downstream. The repair bill is split by each yard's share of the peak flow.`);
  const spill = r.yards.map((y, i) => ({ i, v: y.budget.toNbr })).filter((x) => x.v > 150).sort((a, b) => b.v - a.v)[0];
  if (spill && out.length < 2) out.push(`🌊 ${nm(spill.i)}'s yard got deeper than the ${G.LINE_CREST} ft property line and spilled ${spill.v.toLocaleString()} ft³ next door.`);
  const best = r.yards.map((y, i) => ({ i, f: y.budget.soaked / y.budget.rain })).sort((a, b) => b.f - a.f)[0];
  if (out.length < 2 && best) out.push(`🌱 ${nm(best.i)}'s lot soaked or held ${Math.round(best.f * 100)}% of the rain that fell on it. Infiltration and storage cut both the fee and the peak.`);
  if (!out.length) out.push(`☔ ${G.storm(r.T).name}: ${r.depth}″ in two hours.`);
  return out.slice(0, 2).map((l) => `<p class="lesson">${l}</p>`).join("");
}

// ---------------------------------------------------------------- UI state
let sel = -1;            // selected card slot
let busy = false;
let prev = null;
let showLog = false;
let chartView = localStorage.getItem("sn:chart") || "profile";
let showMore = window.matchMedia("(min-width: 900px)").matches;

function badges(y) {
  const b = [`🔧${G.PIPE_SIZES[y.drain]}″`];
  if (y.imperv < 45) b.push(`🧱${y.imperv}%`);
  if (y.store > 1) b.push(`🏺×${y.store.toFixed(1)}`);
  if (y.pumps) b.push(`⚡${y.pumps}`);
  if (y.seep) b.push(`🕳️${y.seep}`);
  if (y.roofStore > 0.06) b.push(y.roofN > 0.05 ? "🌿" : "🛢️");
  if (y.raise) b.push(`▲${y.raise}′`);
  if (y.clogged) b.push("🍂");
  return [b.slice(0, 3).join(" "), b.slice(3).join(" ")];
}

function downloadInp(s) {
  const st = G.storm(10);
  const { inp } = G.buildInp(s, st.depth);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([inp], { type: "text/plain" }));
  a.download = `storm-neighbors-round${s.round}-10yr.inp`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

startRoom({
  id: "storm-neighbors",
  title: "Storm Neighbors",
  emoji: "⛈️",
  version: "0.3",
  minPlayers: 2,
  maxPlayers: 4,
  rules: RULES,
  options: [
    { key: "mode", label: "Mode", help: "Compete for the best net worth, or win together as a block.",
      choices: [{ v: "compete", label: "Compete" }, { v: "coop", label: "Co-op" }] },
    { key: "years", label: "Each round is…", help: "More years per round = bigger storms more often.",
      def: "5", choices: [{ v: "1", label: "1 year (calm)" }, { v: "5", label: "5 years" }, { v: "10", label: "10 years (wild)" }] },
    { key: "rounds", label: "Rounds", def: "8", choices: [{ v: "6", label: "6" }, { v: "8", label: "8" }, { v: "10", label: "10" }] },
  ],
  newState: (players, options) => G.newState(players, options),
  botMove: (s, uid, level) => G.botMove(s, uid, level),
  botDelay: (st) => {
    const just = st.storm && st.storm.round === (st.round || 1) - 1 && !st.turn;
    return just ? REPLAY_MS + 2500 : 1100;
  },
  render(el, ctx) {
    const s = G.normalize(structuredClone(ctx.state));
    const n = s.order.length, ls = G.lines(n), L = layout(n);
    const me = s.order.indexOf(ctx.uid), playing = me >= 0;
    const myTurn = playing && !s.finished && s.turn === me;
    const nm = (i) => (i === me ? "You" : esc(s.names[s.order[i]] || "?"));
    const online = Object.fromEntries(ctx.players.map((p) => [p.uid, p.online || p.bot]));
    const rerender = () => this.render(el, ctx);
    rerenderNow = rerender;
    paintFrame.me = ctx.uid;
    const legacy = s.storm && !s.storm.cap;      // a storm stored by v0.1

    // ---------- effects ----------
    const same = prev && prev.order.join() === s.order.join();
    if (s.storm && !legacy) {
      const key = `${s.order.join()}:${s.storm.round}:${s.history.length}`;
      if (!replay || replay.key !== key) {
        replay = { key, start: same ? performance.now() : performance.now() - REPLAY_MS, done: !same };
        if (same) { sfx.roll(); buzz([20, 40, 20]); }
      }
    } else replay = null;
    if (same) {
      if (s.last && (!prev.last || s.last.n !== prev.last.n) && !s.last.swap && s.last.p !== me) {
        const c = G.CARDS[s.last.card];
        if (c && s.last.target === me && c.kind === "foe") { toast(`${c.emoji} ${nm(s.last.p)}!`, "pink"); sfx.zero(); }
        else sfx.card();
      }
      if (myTurn && prev.turn !== me) setTimeout(() => sfx.turn(), replay && !replay.done ? REPLAY_MS : 200);
      if (s.finished && !prev.finished) setTimeout(() => {
        const st = G.standings(s);
        if (s.mode === "coop") { st.blockWins ? (toast("🏘️ The block made it!", "gold"), confetti(), sfx.win()) : (toast("🌊 The block went under", "pink"), sfx.lose()); }
        else if (playing && st.rank[0].p === me) { toast("🏆 Driest, richest house wins!", "gold"); confetti(220); sfx.win(); }
        else { toast(`🏆 ${nm(st.rank[0].p)} wins`, "gold"); }
      }, REPLAY_MS);
    }
    if (!same || !myTurn) sel = -1;
    prev = s;

    const replaying = replay && !replay.done;
    const canAct = myTurn && !replaying;
    const selCard = sel >= 0 ? s.hands[me][sel] : null;
    const selTargets = selCard ? G.targets(s, me, selCard) : [];
    const affordable = selCard ? G.canAfford(s, me, selCard) : false;
    const needsTarget = selTargets.length && selTargets[0] !== null;

    // ---------- board ----------
    const lotSvg = s.order.map((uid, i) => {
      const l = L.lots[i], y = s.yards[i], h = houseOf(l), p = pondOf(l), inl = inletOf(L, l, i);
      const targetable = canAct && needsTarget && affordable && selTargets.includes(i);
      const back = l.front === "bottom" ? l.y + 15 : l.y + l.h - 8;
      const turn = !s.finished && s.turn === i;
      // driveway/patio: its width shows the lot's impervious share
      const dw = Math.max(4, (l.w * 0.5) * (y.imperv / 45) * 0.55);
      const drY = l.front === "bottom" ? h.y + h.h : l.y, drH = l.front === "bottom" ? l.y + l.h - (h.y + h.h) : h.y - l.y;
      const pipeY1 = p.cy, pipeX = inl.x;
      const pipe = `M${p.cx + p.rx * 0.6} ${pipeY1} L${pipeX} ${pipeY1} L${pipeX} ${inl.y}`;
      const pw = 1.5 + y.drain * 1.1;
      const gardens = y.imperv < 45 ? Array.from({ length: Math.min(4, Math.round((45 - y.imperv) / 10)) }, (_, k) =>
        `<text x="${l.x + 10 + k * 13}" y="${p.cy + (l.front === "bottom" ? 30 : -24)}" class="gi">🌱</text>`).join("") : "";
      return `<g class="sn-lot ${targetable ? "tgt" : ""} ${i === me ? "mine" : ""}" data-lot="${i}">
        <rect x="${l.x + 1}" y="${l.y + 1}" width="${l.w - 2}" height="${l.h - 2}" rx="6" class="grass ${y.raise ? "raised" : ""}" style="stroke:${COLORS[i]}"/>
        <rect x="${h.x + h.w * 0.25}" y="${drY}" width="${dw}" height="${drH}" class="pave"/>
        <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx * Math.min(1.25, Math.sqrt(y.store))}" ry="${p.ry * Math.min(1.25, Math.sqrt(y.store))}" class="dip"/>
        <path d="${pipe}" class="pipe ${y.clogged ? "clog" : ""}" stroke-width="${pw}"/>
        <path d="${pipe}" class="pipeflow" data-pipeflow="${i}" stroke-width="${pw}" opacity="0"/>
        ${y.pumps ? `<text x="${p.cx + p.rx * 0.6}" y="${pipeY1 + 4}" class="gi">⚡</text>` : ""}
        <ellipse data-pond="${i}" cx="${p.cx}" cy="${p.cy}" rx="0" ry="0" class="water" opacity="0"/>
        <text data-depth="${i}" x="${p.cx}" y="${p.cy + 4}" class="depth"></text>
        <rect x="${h.x}" y="${h.y}" width="${h.w}" height="${h.h}" rx="3" class="house ${y.roofN > 0.05 ? "green" : ""}"/>
        <rect data-housewater="${i}" x="${h.x}" y="${h.y + h.h * 0.45}" width="${h.w}" height="${h.h * 0.55}" rx="2" fill="#4da3ff" opacity="0"/>
        <text x="${h.x + h.w / 2}" y="${h.y + h.h / 2 + 5}" class="hval">🏠${Math.round(s.value[i])}</text>
        ${gardens}
        <text x="${l.x + 8}" y="${back}" class="who ${turn ? "turn" : ""} ${online[uid] === false ? "off" : ""}">${turn ? "▶ " : ""}${nm(i)} · 💵${Math.round(s.cash[i])}</text>
        ${badges(y).map((line, k) => `<text x="${l.x + 8}" y="${back + (l.front === "bottom" ? 14 + k * 12 : -14 - k * 12)}" class="bdg">${esc(line)}</text>`).join("")}
        ${modelView ? `<text x="${h.x + h.w + 3}" y="${h.y + 9}" class="mdl">R${i}${y.roofTo >= 0 ? `→Y${y.roofTo}` : ""}</text>
          <text x="${h.x + h.w * 0.25 + dw + 3}" y="${l.front === "bottom" ? h.y + h.h + 12 : h.y - 4}" class="mdl">L${i} ${y.imperv}% imp</text>
          <text x="${p.cx}" y="${p.cy - p.ry - 2}" class="mdl mid">Y${i} storage</text>
          <text x="${pipeX + 3}" y="${(pipeY1 + inl.y) / 2}" class="mdl">D${i} ${G.PIPE_SIZES[y.drain]}″</text>
          <text x="${pipeX + 3}" y="${(pipeY1 + inl.y) / 2 + 10}" class="mdl num" data-pipelbl="${i}"></text>` : ""}
        ${targetable ? `<rect x="${l.x + 3}" y="${l.y + 3}" width="${l.w - 6}" height="${l.h - 6}" rx="6" class="tgtring"/>` : ""}
      </g>`;
    }).join("");
    const lineSvg = ls.map(([a, b]) => {
      const g = lineGeom(L, a, b), c = s.crest[G.lineKey(a, b)];
      const lift = Math.round((c - G.LINE_CREST) * 10) / 10;
      return `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" class="pline" stroke-width="${2 + lift * 6}"/>
        ${lift > 0 ? `<text x="${(g.x1 + g.x2) / 2}" y="${(g.y1 + g.y2) / 2 + (g.dx ? -26 : 4)}" class="berm">⛰️+${lift}</text>` : ""}
        ${modelView ? `<text x="${(g.x1 + g.x2) / 2 + (g.dx ? 0 : 30)}" y="${(g.y1 + g.y2) / 2 + (g.dx ? 40 : -3)}" class="mdl mid">W${a}_${b} ${c.toFixed(2)}′</text>` : ""}
        <g data-flow="${a}-${b}" opacity="0"><polygon points="-10,-8 10,0 -10,8" class="flow"/></g>`;
    }).join("");
    const spouts = s.yards.map((y, i) => {
      if (y.roofTo < 0) return "";
      const h = houseOf(L.lots[i]), p = pondOf(L.lots[y.roofTo]);
      const x1 = h.x + h.w / 2, y1 = L.lots[i].front === "bottom" ? h.y : h.y + h.h, mx = (x1 + p.cx) / 2, my = Math.min(y1, p.cy) - 30;
      return `<path d="M${x1} ${y1} Q${mx} ${my} ${p.cx} ${p.cy}" class="spout"/><text x="${mx}" y="${my + 12}" class="spoutlbl">😈</text>`;
    }).join("");
    const segs = G.sewerLinks(n);
    const streetSvg = L.streets.map((st, k) => {
      const sy = sewerY(st);
      const inlets = st.lots.map((i) => inletOf(L, L.lots[i], i));
      const pipes = st.lots.map((i, j) => {
        const a = inlets[j], to = j < st.lots.length - 1 ? inlets[j + 1].x : LW + CREEK_W / 2;
        const m = segs.find((x) => x.id === `M${i}`);
        return `<line x1="${a.x}" y1="${sy}" x2="${to}" y2="${sy}" class="sewer" stroke-width="${3 + (G.sewerSize(s, m) - 12) / 4}"/>
          <line x1="${a.x}" y1="${sy}" x2="${to}" y2="${sy}" class="sewerflow" data-sewer="${m.id}" stroke-width="${3 + (G.sewerSize(s, m) - 12) / 4}" opacity="0.25"/>
          ${modelView ? `<text x="${Math.min(LW - 28, (a.x + to) / 2)}" y="${sy + 13}" class="mdl mid num" data-sewerlbl="${m.id}">${m.id} ${G.sewerSize(s, m)}″</text>` : ""}`;
      }).join("");
      const upX = 4;
      return `<rect x="0" y="${st.y}" width="${LW}" height="${st.h}" class="street"/>
        <line x1="0" y1="${st.y + 10}" x2="${LW}" y2="${st.y + 10}" class="lane"/>
        <line x1="${upX}" y1="${sy}" x2="${inlets[0].x}" y2="${sy}" class="sewer up" stroke-width="3"/>
        <text x="${upX}" y="${sy - 5}" class="streetlbl start">⬅ uphill ${modelView ? `U${k}` : "neighbourhood"}</text>
        ${pipes}
        ${st.lots.map((i, j) => {
          const a = inlets[j];
          return `<line x1="${a.x}" y1="${a.y}" x2="${a.x}" y2="${sy}" class="riser"/>
            <rect x="${a.x - 6}" y="${a.y - 3}" width="12" height="6" class="grate"/>
            <ellipse data-street="${i}" cx="${a.x}" cy="${a.y}" rx="8" ry="3" class="streetwater" opacity="0"/>
            ${modelView ? `<text x="${a.x - 8}" y="${a.y + (L.lots[i].front === "bottom" ? 9 : -2)}" class="mdl end num" data-inletlbl="${i}">J${i}</text>` : ""}`;
        }).join("")}
        <text x="${LW - 4}" y="${sy - 5}" class="streetlbl">${G.SEWER_SIZES[s.sewer]}″ storm sewer → creek</text>`;
    }).join("");
    const creekSvg = `<rect x="${LW}" y="0" width="${CREEK_W}" height="${L.H}" class="bank"/>
      <rect x="${LW + 12}" y="0" width="10" height="${L.H}" class="creekwater" fill="#3a8fd6"/>
      <text x="${LW + CREEK_W / 2}" y="14" class="creektitle">🏞️</text>
      <text x="${LW + CREEK_W / 2}" y="28" class="creekhp">${"♥".repeat(Math.ceil(s.creek / 2))}</text>
      <text x="${LW + CREEK_W / 2}" y="${L.H - 6}" class="creeklbl"></text>
      ${modelView ? `<text x="${LW + CREEK_W / 2}" y="${L.H / 2}" class="mdl mid">O</text>` : ""}`;

    // ---------- storm banner ----------
    const odds = G.stormOdds(s.years);
    const nextKnown = playing && s.peek[me] && !s.finished;
    const big = odds.filter((o) => o.T >= 25).reduce((a, o) => a + o.p, 0);
    const stormLine = s.finished ? "Game over" : nextKnown
      ? `📻 Next: <b>${G.storm(s.next).name}</b> (${G.storm(s.next).depth}″)`
      : `Next storm: ${Math.round(big * 100)}% chance of 25-yr or worse`;

    let result = "";
    if (s.storm && !legacy) {
      const st = G.storm(s.storm.T), r = s.storm;
      const rows = r.yards.map((y, i) => `<tr class="${i === me ? "me" : ""}">
        <td><span class="dot" style="background:${COLORS[i]}"></span>${nm(i)}</td>
        <td>${y.depth.toFixed(2)} ft<br><span class="small muted">${G.damageLabel(y.depth)}${y.dmgStreet ? " · street flooded" : ""}</span></td>
        <td class="neg">${y.damage ? "−" + money(y.damage) : "—"}</td>
        <td class="neg">${y.bill ? "−" + money(y.bill) : "—"}${y.creekBill ? `<br><span class="small muted">creek ${money(y.creekBill)}</span>` : ""}</td>
        <td class="wbcell">${budgetBar(y.budget)}</td></tr>`).join("");
      result = `<div class="sn-replaybox ${replaying ? "" : "done"}">
        <div class="sn-res-h"><b>⛈️ ${esc(st.name)}</b> · ${st.depth}″ in 2 hrs <span class="sn-clock"></span>
          ${r.prof ? `<button class="ghost small" id="chart">${chartView === "hydro" ? "📐 Profile" : "📈 Hydrograph"}</button>` : ""}
          <button class="ghost small" id="replay">↻</button></div>
        ${chartView === "hydro" || !r.prof ? hydrograph(s, me) : profileSvg(s, me)}
        <div class="sn-res">
          <div class="sn-sum">${r.yards.map((y, i) => `<span><span class="dot" style="background:${COLORS[i]}"></span>${nm(i)} ${y.depth.toFixed(2)} ft · <span class="neg">−${money(y.damage + y.bill)}</span></span>`).join("")}</div>
          <details class="sn-more" ${showMore ? "open" : ""}><summary>Where the water went & what it teaches</summary>
          <table class="sn-tab"><tr><th></th><th>peak</th><th>home</th><th>bills</th><th>where the rain went</th></tr>${rows}</table>
          <div class="wb-key small"><i class="wb-soaked"></i>soaked/held <i class="wb-piped"></i>piped <i class="wb-nbr"></i>to neighbours <i class="wb-flood"></i>left in yard
            · creek ${r.creekPeak} cfs${r.creekLoss ? ` <b class="neg">−${r.creekLoss}♥</b>` : " ✓"}</div>
          ${lessons(s)}
          </details>
        </div>
      </div>`;
    }

    // ---------- status ----------
    let status, sub = `Round ${Math.min(s.round, s.rounds)} of ${s.rounds} · ${s.years} yr${s.years > 1 ? "s" : ""} per round · ${s.mode === "coop" ? `co-op (goal avg ${money(G.COOP_GOAL)})` : "compete"}`;
    if (playing) sub += ` · you: 🏠${money(s.value[me])} 💵${money(s.cash[me])}`;
    if (s.finished) {
      const st = G.standings(s);
      status = s.mode === "coop"
        ? (st.blockWins ? `🏘️ The block made it! Avg net worth ${money(st.avg)}` : `🌊 The block went under (avg ${money(st.avg)}${st.creekOk ? "" : ", creek destroyed"})`)
        : `🏆 ${nm(st.rank[0].p)} ${st.rank[0].p === me ? "win" : "wins"} with ${money(st.rank[0].worth)}`;
    } else if (replaying) status = "⛈️ Here comes the storm…";
    else if (myTurn) status = selCard ? (needsTarget ? "Pick a neighbour" : "Play it?") : "Your turn — pick a card";
    else status = `Waiting for ${nm(s.turn)}…`;

    // ---------- hand ----------
    let hand = "";
    if (playing && !s.finished) {
      hand = `<div class="sn-hand">${s.hands[me].map((cid, k) => {
        const c = G.CARDS[cid], ok = G.targets(s, me, cid).length > 0 && G.canAfford(s, me, cid);
        return `<button class="sn-card k-${c.kind} h-${c.how} ${sel === k ? "sel" : ""} ${ok ? "" : "dead"}" data-slot="${k}" ${canAct ? "" : "disabled"}>
          <span class="cost">${c.cost ? "$" + c.cost + "k" : "free"}</span>
          <span class="e">${c.emoji}</span><span class="t">${esc(c.name)}</span>
          <span class="how">${c.how === "keep" ? "keep" : c.how === "send" ? "send" : ""}</span>
        </button>`;
      }).join("")}</div>`;
      if (selCard && canAct) {
        const c = G.CARDS[selCard];
        let pv = "", tbtns = "";
        if (selTargets.length && affordable) {
          if (needsTarget) {
            tbtns = selTargets.map((t) => {
              const p = previewMove(s, me, selCard, t);
              return `<div class="pv-target"><button class="primary small" data-target="${t}">${c.emoji} on ${nm(t)}</button>${previewHtml(s, me, p)}</div>`;
            }).join("");
          } else if (selCard !== "forecast") pv = previewHtml(s, me, previewMove(s, me, selCard, null));
        }
        hand += `<div class="sn-detail"><p><b>${c.emoji} ${esc(c.name)}</b> <span class="pill">${c.cost ? money(c.cost) : "free"}</span> — ${esc(c.text)}</p>
          <p class="learn">📘 ${esc(c.learn)}</p>
          ${!selTargets.length ? `<p class="muted small">Can't use this right now.</p>` : !affordable ? `<p class="muted small">You can't afford this yet (you have ${money(s.cash[me])}).</p>` : ""}
          ${pv}${tbtns}
          <div class="row">
            ${selTargets.length && affordable && !needsTarget ? `<button class="primary" id="play">Play${c.cost ? ` (−${money(c.cost)})` : ""}</button>` : ""}
            <button class="ghost" id="swap">♻️ Swap it & save</button>
          </div></div>`;
      }
    }
    let end = "";
    if (s.finished) {
      const st = G.standings(s);
      end = `<ol class="sn-final">${st.rank.map((r) => `<li>${nm(r.p)} — ${money(r.worth)} <span class="muted small">(home ${money(r.value)} + savings ${money(r.cash)})</span></li>`).join("")}</ol>
        <p class="muted small center">Creek health ${s.creek}/${G.CREEK.start}</p>
        ${ctx.spectator ? "" : `<div class="endbar"><button id="again" class="primary">Play again</button><button id="lobby">Lobby</button></div>`}`;
    }

    el.innerHTML = `
      <div class="screen sn ${modelView ? "model" : ""}">
        <div class="sn-top">
          <button class="ghost small" id="odds">${stormLine}</button>
          <button class="ghost small ${modelView ? "on" : ""}" id="model">🔬 Model</button>
          ${modelView ? `<button class="ghost small" id="inp">⬇ .inp</button>` : ""}
        </div>
        <div class="sn-main">
          <div class="sn-boardwrap">
            <svg class="sn-board" viewBox="0 0 ${VW} ${L.H}" preserveAspectRatio="xMidYMid meet">
              ${streetSvg}${creekSvg}${lotSvg}${lineSvg}${spouts}
            </svg>
            <div class="sn-rain" style="opacity:0"></div>
          </div>
          <div class="sn-side">
            ${result}
            <div class="statusbar">${status}<span class="sub">${sub}</span></div>
            ${hand}${end}
            <div class="sn-log ${showLog ? "open" : ""}">${s.log.slice(0, showLog ? 24 : 2).map((l) => `<div>${esc(l)}</div>`).join("")}</div>
          </div>
        </div>
      </div>`;

    // static water (after the replay, or for spectators joining late)
    const svg = el.querySelector(".sn-board");
    if (s.storm && !legacy) {
      if (replaying) tick(el, s);
      else {
        const fr = s.storm.frames;
        // show the peak moment of the storm, not the drained end
        const fi = G.frameIndex(n);
        let pk = 0;
        fr.forEach((f, k) => { if (f[fi.yard + Math.max(0, me)] > fr[pk][fi.yard + Math.max(0, me)]) pk = k; });
        paintFrame(el, s, fr[pk], pk / Math.max(1, fr.length - 1));
        const rain = el.querySelector(".sn-rain"); if (rain) rain.style.opacity = 0;
      }
    }

    // ---------- events ----------
    const act = async (fn) => {
      if (busy) return; busy = true;
      try { await ctx.act(fn); } catch (e) { console.error(e); toast("⚠️ " + esc(e.message), "pink"); } finally { busy = false; }
    };
    el.querySelectorAll("[data-slot]").forEach((b) => b.addEventListener("click", () => {
      const k = +b.dataset.slot; sel = sel === k ? -1 : k; sfx.tap(); rerender();
    }));
    el.querySelector("#play")?.addEventListener("click", () => { const k = sel; sel = -1; act((st) => G.play(st, ctx.uid, k, null)); });
    el.querySelector("#swap")?.addEventListener("click", () => { const k = sel; sel = -1; act((st) => G.swap(st, ctx.uid, k)); });
    el.querySelectorAll("[data-target]").forEach((b) => b.addEventListener("click", () => {
      const k = sel, t = +b.dataset.target; sel = -1; act((st) => G.play(st, ctx.uid, k, t));
    }));
    svg.querySelectorAll("[data-lot]").forEach((g) => g.addEventListener("click", () => {
      const i = +g.dataset.lot;
      if (canAct && needsTarget && affordable && selTargets.includes(i)) { const k = sel; sel = -1; act((st) => G.play(st, ctx.uid, k, i)); }
    }));
    el.querySelector("#chart")?.addEventListener("click", () => {
      chartView = chartView === "hydro" ? "profile" : "hydro"; localStorage.setItem("sn:chart", chartView); rerender();
    });
    el.querySelector("#replay")?.addEventListener("click", () => { replay.start = performance.now(); replay.done = false; rerender(); });
    el.querySelector("#model")?.addEventListener("click", () => { modelView = !modelView; localStorage.setItem("sn:model", modelView ? "1" : "0"); rerender(); });
    el.querySelector("#inp")?.addEventListener("click", () => downloadInp(s));
    el.querySelector(".sn-more")?.addEventListener("toggle", (e) => { showMore = e.target.open; });
    el.querySelector(".sn-log")?.addEventListener("click", () => { showLog = !showLog; rerender(); });
    el.querySelector("#odds")?.addEventListener("click", () => modal(`<h2>⛈️ Storm odds</h2>
      <p class="muted">Each round stands for ${s.years} year${s.years > 1 ? "s" : ""}. The storm is the biggest one in that window:
      the chance it reaches a T-year storm is 1 − (1 − 1/T)<sup>${s.years}</sup>.</p>
      <table class="sn-odds">${odds.map((o) => `<tr><td>${G.storm(o.T).name}</td><td>${G.storm(o.T).depth}″</td><td>${(o.p * 100).toFixed(1)}%</td></tr>`).join("")}</table>
      <p class="muted small">2-hour rainfall depths, roughly NOAA Atlas 14 for the Philadelphia area.</p>
      ${s.history.length ? `<h3>So far</h3><p>${s.history.map((h) => `R${h.round}: ${h.T}-yr`).join(" · ")}</p>` : ""}`));
    el.querySelector("#again")?.addEventListener("click", () => ctx.restart(G.rematchPlayers(s)));
    el.querySelector("#lobby")?.addEventListener("click", () => ctx.backToLobby());
  },
});
