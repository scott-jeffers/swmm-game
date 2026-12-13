import { startRoom, esc } from "../shared/room.js";
import { sfx, toast, confetti, buzz, modal } from "../shared/fx.js";
import { loadSwmm } from "../engine/swmm.js";
import * as G from "./logic.js";
import { board, layout, lineGeom, pondOf, COLORS, VW, CREEK_W, LW } from "./board.js";

const RULES = `<h2>⛈️ How to play Storm Neighbors</h2>
<p class="muted">Everyone owns a yard on the same block. Every storm is routed by the real EPA SWMM 5.2 engine.
Keep water off your lot — but every drop you send away goes somewhere.</p>
<ul>
  <li>You hold <b>4 cards</b>. <b>Everyone picks at the same time</b>: play one (it costs $k from your savings) or swap one and save up. Picks stay face down until the last player picks, and anyone who hasn't picked after ${G.PICK_SECS} seconds saves up automatically. Tap a card to see a <b>what-if</b>: SWMM runs a 2-year and a 10-year storm with and without it.</li>
  <li>When the picks flip, a <b>storm</b> hits. Each round stands for several years, and you get the biggest storm of those years.</li>
  <li>Your <b>home value</b> drops with the deepest water in your yard ($5k per foot, more if it reaches the house), when your <b>street floods</b> (−$${G.STREET_DAMAGE}k), and by $${G.CREEK_VIEW}k for every point the <b>creek</b> loses. <b>Keep</b> cards are real improvements: they add half their cost to your home value. If water gets into your house, you get $${G.AID}k of <b>disaster aid</b>.</li>
  <li>Your <b>savings</b> grow $${G.INCOME}k a round. Each storm the city bills a <b>parcel fee</b> on your impervious area, like Philadelphia's, with <b>credits</b> for storing or soaking water on your lot. It also charges $1k per ${G.FEE_FT3.toLocaleString()} ft³ you pipe to the street, and splits the <b>creek repair</b> by each yard's share of the peak flow it sent.</li>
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

const money = (x) => `$${(+x).toFixed(1).replace(/\.0$/, "")}k`;

function depthColor(d) {
  if (d >= G.DEPTH.house) return "#e0574f";
  if (d >= G.DEPTH.flooded) return "#2f8fdf";
  return "#5ab4f2";
}
/** Pipe colour by how full it runs (flow / full-pipe capacity). */
function fullColor(r) {
  if (r >= 1) return "#e0574f";
  if (r >= 0.75) return "#f29a2e";
  if (r >= 0.3) return "#2f8fdf";
  return "#6cbcf2";
}

// ---------------------------------------------------------------- replay of the last storm
const REPLAY_MS = 9000;
let replay = null;     // { key, start, done }
let rerenderNow = null;
let raf = 0;
let pickTimer = 0;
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
    clock.textContent = `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`;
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
  e.setAttribute("ry", (p.ry * 1.6 * (0.12 + 0.88 * Math.sqrt(k))).toFixed(1));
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
function lessons(s) { return lessonLines(s).map((l) => `<p class="lesson">${l}</p>`).join(""); }
function lessonLines(s) {
  const r = s.storm, n = s.order.length, out = [];
  const nm = (i) => esc(s.names[s.order[i]] || "?");
  const flooded = r.streets.map((f, k) => (f ? k : -1)).filter((k) => k >= 0);
  if (flooded.length) out.push(`🚧 The street sewer surcharged: the uphill neighbourhood plus every yard pipe sent more than the ${G.SEWER_SIZES[r.sewer ?? s.sewer]}″ pipe could carry, so water came up out of the inlets. Pipes upstream back up when that happens.`);
  if (r.creekLoss) out.push(`🏞️ The creek peaked at ${r.creekPeak} cfs, above the ${G.creekErode(n)} cfs that scours its banks. Faster drainage = higher peak downstream. The repair bill is split by each yard's share of the peak flow.`);
  const spill = r.yards.map((y, i) => ({ i, v: y.budget.toNbr })).filter((x) => x.v > 150).sort((a, b) => b.v - a.v)[0];
  if (spill && out.length < 2) out.push(`🌊 ${nm(spill.i)}'s yard got deeper than the ${G.LINE_CREST} ft property line and spilled ${spill.v.toLocaleString()} ft³ next door.`);
  const best = r.yards.map((y, i) => ({ i, f: y.budget.soaked / y.budget.rain })).sort((a, b) => b.f - a.f)[0];
  if (out.length < 2 && best) out.push(`🌱 ${nm(best.i)}'s lot soaked or held ${Math.round(best.f * 100)}% of the rain that fell on it. Infiltration and storage cut both the fee and the peak.`);
  const fees = r.yards.map((y, i) => ({ i, f: y.parcel })).filter((x) => x.f != null).sort((a, b) => a.f - b.f);
  if (out.length < 2 && fees.length > 1 && fees[fees.length - 1].f - fees[0].f >= 0.3)
    out.push(`💳 ${nm(fees[0].i)} paid a parcel fee of ${money(fees[0].f)} against ${nm(fees[fees.length - 1].i)}'s ${money(fees[fees.length - 1].f)}. Cities like Philadelphia bill by impervious area and give credits for managing rain on your own lot.`);
  if (!out.length) out.push(`☔ ${G.storm(r.T).name}: ${r.depth}″ in two hours.`);
  return out.slice(0, 2);
}

/** Tiny rain + your-yard sparkline for the storm bar; its cursor follows the replay. */
function spark(s, me) {
  const fr = s.storm.frames, fi = G.frameIndex(s.order.length), N = fr.length - 1 || 1, i = Math.max(0, me);
  const pr = Math.max(...fr.map((f) => f[0])) || 1, md = Math.max(G.DEPTH.flooded, ...fr.map((f) => f[fi.yard + i]));
  const bars = fr.map((f, k) => `<rect x="${(k / N * 100 - 1).toFixed(1)}" y="0" width="2" height="${(f[0] / pr * 9).toFixed(1)}" class="hg-rain"/>`).join("");
  const line = fr.map((f, k) => `${k ? "L" : "M"}${(k / N * 100).toFixed(1)} ${(24 - f[fi.yard + i] / md * 14).toFixed(1)}`).join("");
  return `<svg class="hud-spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">${bars}
    <path d="${line}" class="hg-y me" stroke="${COLORS[i]}"/><line class="hg-cursor" x1="0" x2="0" y1="0" y2="24"/></svg>`;
}

/** The storm report sheet: charts, the bill table and the lessons, opened from the storm bar. */
function openReport(s, me, nm) {
  const r = s.storm, st = G.storm(r.T), n = s.order.length;
  const rows = r.yards.map((y, i) => `<tr class="${i === me ? "me" : ""}">
    <td><span class="dot" style="background:${COLORS[i]}"></span>${nm(i)}</td>
    <td>${y.depth.toFixed(2)} ft<br><span class="small muted">${G.damageLabel(y.depth)}${y.dmgStreet ? " · street flooded" : ""}</span></td>
    <td class="neg">${y.damage ? "−" + money(y.damage) : "—"}</td>
    <td class="neg">${y.bill ? "−" + money(y.bill) : "—"}<br><span class="small muted">${y.parcel != null ? `parcel ${money(y.parcel)}` : ""}${y.creekBill ? ` · creek ${money(y.creekBill)}` : ""}</span></td>
    <td class="wbcell">${budgetBar(y.budget)}</td></tr>`).join("");
  const chart = chartView === "profile" && r.prof
    ? `${profileSvg(s, me)}<p class="small muted">Long profile of your street at the storm's peak: yards, yard pipes, inlets, the shared sewer and the creek outfall. The blue line is the water surface (HGL).</p>`
    : `${hydrograph(s, me)}`;
  modal(`<div class="sn-report">
    <h2>⛈️ ${esc(st.name)} <span class="muted small">${st.depth}″ in 2 hours · round ${r.round}</span></h2>
    ${lessons(s)}
    <div class="seg" role="tablist">
      <button class="${chartView !== "profile" ? "on" : ""}" data-chart="hydro">📈 Hydrograph</button>
      ${r.prof ? `<button class="${chartView === "profile" ? "on" : ""}" data-chart="profile">📐 Pipe profile</button>` : ""}
    </div>
    ${chart}
    <table class="sn-tab"><tr><th></th><th>peak</th><th>home</th><th>bills</th><th>where the rain went</th></tr>${rows}</table>
    <div class="wb-key small"><i class="wb-soaked"></i>soaked or held <i class="wb-piped"></i>piped <i class="wb-nbr"></i>to neighbours <i class="wb-flood"></i>left in yard</div>
    <p class="small muted">Creek peaked at ${r.creekPeak} cfs (it scours above ${G.creekErode(n)} cfs)${r.creekLoss ? `, and lost <b class="neg">${r.creekLoss}♥</b>` : ", no damage"}.</p>
  </div>`, "Back to the block");
  const m = document.querySelector(".modal:last-of-type");
  if (!m) return;
  if (chartView === "profile" && r.prof) {
    const fi = G.frameIndex(n), fr = r.frames, i = Math.max(0, me);
    let pk = 0; fr.forEach((f, k) => { if (f[fi.yard + i] > fr[pk][fi.yard + i]) pk = k; });
    paintProfile(m, s, fr[pk], me);
  }
  m.querySelectorAll("[data-chart]").forEach((b) => b.addEventListener("click", () => {
    chartView = b.dataset.chart; localStorage.setItem("sn:chart", chartView); m.remove(); openReport(s, me, nm);
  }));
}

// ---------------------------------------------------------------- UI state
let sel = -1;            // selected card slot
let busy = false;
let prev = null;
let showLog = false;
let chartView = localStorage.getItem("sn:chart") || "hydro";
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
  version: "0.7",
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
    // everyone picks at once: bots think while the storm replays, then pick a beat apart
    const just = st.storm && st.storm.round === (st.round || 1) - 1 && !(st.picks || []).some(Boolean);
    return just ? REPLAY_MS * 0.6 : 900 + Math.random() * 700;
  },
  render(el, ctx) {
    const s = G.normalize(structuredClone(ctx.state));
    const n = s.order.length, ls = G.lines(n), L = layout(n);
    const me = s.order.indexOf(ctx.uid), playing = me >= 0;
    const myPick = playing ? s.picks[me] : null;
    const myTurn = playing && !s.finished && !myPick;
    const waitingOn = s.order.map((_, i) => i).filter((i) => !s.picks[i]);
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
      if (s.last && s.last.shown && (!prev.last || s.last.n !== prev.last.n)) {
        // the reveal: call out anything a neighbour aimed at you
        s.last.shown.filter((x) => x.p !== me && x.target === me && G.CARDS[x.card]?.kind === "foe" && !x.fizzle)
          .forEach((x, k) => setTimeout(() => { toast(`${G.CARDS[x.card].emoji} ${nm(x.p)} ${x.card === "leaves" ? "raked leaves onto your pipe" : "aimed their downspouts at you"}!`, "pink"); sfx.zero(); }, 400 + k * 900));
      } else if (s.picks.filter(Boolean).length > prev.picks.filter(Boolean).length) sfx.card();
      if (myTurn && s.last?.n !== prev.last?.n) setTimeout(() => sfx.turn(), replay && !replay.done ? REPLAY_MS : 200);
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
    const tall = window.innerWidth < 700 && window.innerHeight > window.innerWidth * 1.2;
    const B = board({ s, me, L, nm, online, modelView, badges, tall,
      targetable: (i) => canAct && needsTarget && affordable && selTargets.includes(i) });

    // ---------- storm banner ----------
    const odds = G.stormOdds(s.years);
    const nextKnown = playing && s.peek[me] && !s.finished;
    const big = odds.filter((o) => o.T >= 25).reduce((a, o) => a + o.p, 0);
    const stormLine = s.finished ? "Game over" : nextKnown
      ? `📻 Next: <b>${G.storm(s.next).name}</b>`
      : `Next: <b>${Math.round(big * 100)}%</b> big`;

    // ---------- storm bar (the board stays the hero; the charts live in the Storm report sheet) ----------
    const wide = window.matchMedia("(min-width: 900px) and (min-aspect-ratio: 1/1)").matches;
    let stormBar = "", overlay = "";
    if (s.storm && !legacy) {
      const st = G.storm(s.storm.T);
      stormBar = `<button class="hud-storm" id="report" aria-label="Open the storm report">
          <span class="hud-name">⛈️ <b>${esc(st.name)}</b> <span class="muted">${st.depth}″</span></span>
          ${spark(s, me)}<span class="sn-clock"></span>${replaying ? "" : `<span class="hud-more">Report</span>`}</button>`;
      if (replaying) {
        if (s.last && s.last.shown) overlay += `<div class="sn-reveal">${s.last.shown.map((x) => `<span class="${x.fizzle ? "fizzle" : ""}"><i class="dot" style="background:${COLORS[x.p]}"></i>${nm(x.p)} ${x.swap ? "♻️ saved" : `${G.CARDS[x.card].emoji} ${esc(G.CARDS[x.card].name)}${x.target != null ? ` → ${nm(x.target)}` : ""}`}</span>`).join("")}</div>`;
        overlay += `<button class="sn-skip" id="skip">⏭ Skip</button>`;
      } else if (!selCard || wide) {
        const l = lessonLines(s)[0];
        if (l) overlay += `<button class="sn-caption" id="report2"><span>${l}</span><b>Storm report</b></button>`;
      }
    }

    // ---------- status ----------
    let status, sub = `Round ${Math.min(s.round, s.rounds)} of ${s.rounds}${s.mode === "coop" ? ` · co-op, goal avg ${money(G.COOP_GOAL)}` : ""}`;
    if (playing) sub += ` · 🏠 ${money(s.value[me])} · 💵 ${money(s.cash[me])}`;
    if (s.finished) {
      const st = G.standings(s);
      status = s.mode === "coop"
        ? (st.blockWins ? `🏘️ The block made it! Avg net worth ${money(st.avg)}` : `🌊 The block went under (avg ${money(st.avg)}${st.creekOk ? "" : ", creek destroyed"})`)
        : `🏆 ${nm(st.rank[0].p)} ${st.rank[0].p === me ? "win" : "wins"} with ${money(st.rank[0].worth)}`;
    } else if (replaying) status = "⛈️ Here comes the storm…";
    else if (myTurn) status = selCard ? (needsTarget ? "Pick a neighbour" : "Play it?") : "Pick a card — everyone picks at once";
    else if (myPick) status = `✓ Locked in · waiting for ${waitingOn.map(nm).join(", ")}`;
    else status = `Waiting for ${waitingOn.map(nm).join(", ")}…`;

    // ---------- hand ----------
    let hand = "", detail = "";
    if (playing && !s.finished) {
      hand = `<div class="sn-hand">${s.hands[me].map((cid, k) => {
        const c = G.CARDS[cid], ok = G.targets(s, me, cid).length > 0 && G.canAfford(s, me, cid);
        return `<button class="sn-card k-${c.kind} h-${c.how} ${sel === k ? "sel" : ""} ${ok ? "" : "dead"}" data-slot="${k}" ${canAct ? "" : "disabled"}>
          <span class="cost">${c.cost ? "$" + c.cost + "k" : "free"}</span>
          <span class="e">${c.emoji}</span><span class="t">${esc(c.name)}</span>
          <span class="how">${c.how === "keep" ? "keep" : c.how === "send" ? "send" : ""}</span>
        </button>`;
      }).join("")}${myPick ? (() => {
        const c = myPick.card ? G.CARDS[myPick.card] : null;
        return `<button class="sn-card locked" id="unpick" aria-label="Take back your pick">
          <span class="e">${c ? c.emoji : "♻️"}</span><span class="t">${c ? esc(c.name) : "Saving up"}${myPick.target >= 0 ? ` → ${nm(myPick.target)}` : ""}</span>
          <span class="how">tap to take back</span></button>`;
      })() : ""}</div>`;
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
        detail = `<div class="sn-detail"><button class="sn-close" id="close" aria-label="Close">✕</button><p><b>${c.emoji} ${esc(c.name)}</b> <span class="pill">${c.cost ? money(c.cost) : "free"}</span> — ${esc(c.text)}</p>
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
      <div class="screen sn ${modelView ? "model" : ""} ${replaying ? "replaying" : ""}">
        <div class="sn-hud">
          ${stormBar}
          <button class="hud-next" id="odds" title="Chance the next storm is a 25-year storm or bigger">${stormLine}</button>
          <button class="hud-icon ${modelView ? "on" : ""}" id="model" aria-label="Model view">🔬</button>
          ${modelView ? `<button class="hud-icon" id="inp" aria-label="Download the SWMM .inp">⬇</button>` : ""}
        </div>
        <div class="sn-main">
          <div class="sn-boardwrap">
            <svg class="sn-board" viewBox="${B.viewBox}" preserveAspectRatio="xMidYMid meet">${B.svg}</svg>
            <div class="sn-rain" style="opacity:0"></div>
            ${overlay}
            ${wide ? "" : detail}
          </div>
          <div class="sn-side">
            <div class="statusbar">${status}<span class="sn-timer"></span><span class="sub">${sub}</span></div>
            ${wide ? detail : ""}${hand}${end}
            <div class="sn-log ${showLog ? "open" : ""}">${s.log.slice(0, showLog ? 24 : 1).map((l) => `<div>${esc(l)}</div>`).join("")}</div>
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

    // ---------- pick timer: an absent or stalled player saves up, so the round goes on ----------
    clearTimeout(pickTimer);
    if (!s.finished && waitingOn.length && s.roundAt) {
      const humans = ctx.players.filter((p) => !p.bot);
      const runner = humans.find((p) => p.online);
      const startAt = s.roundAt + (s.storm && !legacy ? REPLAY_MS : 0);
      const tickTimer = () => {
        const now = Date.now(), left = Math.ceil((startAt + G.PICK_SECS * 1000 - now) / 1000);
        const t = el.querySelector(".sn-timer");
        if (t) t.textContent = left <= 30 && left > 0 ? ` · ⏰ ${left}s` : "";
        const late = s.order.filter((uid, i) => !s.picks[i] && humans.some((h) => h.uid === uid)
          && (left <= 0 || (online[uid] === false && now - startAt > G.AWAY_SECS * 1000)));
        if (late.length && runner && runner.uid === ctx.uid) { act((st) => G.timeOut(st, late)); return; }
        pickTimer = setTimeout(tickTimer, 1000);
      };
      pickTimer = setTimeout(tickTimer, 1000);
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
    el.querySelector("#report")?.addEventListener("click", () => openReport(s, me, nm));
    el.querySelector("#report2")?.addEventListener("click", () => openReport(s, me, nm));
    el.querySelector("#close")?.addEventListener("click", () => { sel = -1; rerender(); });
    el.querySelector("#replay")?.addEventListener("click", () => { replay.start = performance.now(); replay.done = false; rerender(); });
    el.querySelector("#skip")?.addEventListener("click", () => { replay.start = performance.now() - REPLAY_MS; });
    el.querySelector("#unpick")?.addEventListener("click", () => act((st) => G.unpick(st, ctx.uid)));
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
