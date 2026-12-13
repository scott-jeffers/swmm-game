import { startRoom, esc } from "../shared/room.js";
import { sfx, toast, confetti, buzz, modal } from "../shared/fx.js";
import { loadSwmm } from "../engine/swmm.js";
import * as G from "./logic.js";
import { VERSION } from "../shared/version.js";
import { board, layout, lineGeom, pondOf, changes, COLORS, VW, CREEK_W, LW } from "./board.js";

const RULES = `<h2>⛈️ How to play Storm Neighbors</h2>
<p class="muted">Everyone owns a yard on the same block. Every storm is routed by the real EPA SWMM 5.2 engine.
Keep water off your lot, but every drop you send away goes somewhere.</p>
<ul>
  <li><b>Everyone picks at once</b>: play a card or swap one. Cards are things you build: a rain garden, a bigger pipe, a berm…
    You get one stormwater budget for the whole game and it never goes up, so choose what's worth building. Tap a card to see what it does to the water.</li>
  <li>Then the <b>storm is rolled</b>. A 2-year storm is the most likely, a 100-year storm the least. Watch where the water goes.</li>
  <li>Every yard has a <b>ruler</b> in its low spot. Water climbs it during the storm; the red line is how deep it got.</li>
  <li><b>Compete: stay dry.</b> After each storm you score the inches of water that stood in your yard at its deepest.
    Fewest inches at the end wins.</li>
  <li><b>Co-op: save the creek.</b> The creek starts with ${G.CREEK.start} ♥. When a storm's peak flow passes the point where its banks scour,
    it loses hearts. Finish with ${G.CREEK_GOAL} ♥ or more.</li>
</ul>
<h3>How the water moves</h3>
<ul>
  <li><b>Keep</b> cards 🌱 hold or soak water on your lot. Less runs off, and the peak downstream is lower.</li>
  <li><b>Send</b> cards 🔧 move water off your lot faster, into one street sewer that also carries the uphill neighbourhood, and on to the creek.</li>
  <li>Property lines are low ridges (${G.LINE_CREST} ft). Once a yard is deeper than that, it spills next door.</li>
  <li>Tap the 🏞️ creek to see how its health works, any house for its details, and 🔬 for the SWMM model.</li>
</ul>
<p class="muted small">Philadelphia's <a href="https://water.phila.gov/green-city/" target="_blank" rel="noopener">Green City, Clean Waters</a>
program builds rain gardens, tree trenches and green streets like these across the city.</p>`;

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
// plain-language units: a backyard pool holds about 20,000 gal (2,700 ft³), a bathtub about 40 gal; a garden hose runs ~5 gal/min
const POOL_FT3 = 2700, TUB_FT3 = 5.3;
const hoses = (cfs) => Math.round(cfs * 448.8 / 5).toLocaleString();
function plainVol(ft3) {
  const v = Math.abs(ft3);
  if (v >= POOL_FT3 * 0.5) return `${(v / POOL_FT3).toFixed(v >= POOL_FT3 * 10 ? 0 : 1)} backyard pools`;
  return `${Math.max(1, Math.round(v / TUB_FT3)).toLocaleString()} bathtubs`;
}
function plainDepth(d) {
  return d < 0.05 ? "dry" : d < 0.25 ? "ankle-deep" : d < 0.6 ? "shin-deep" : d < 1.0 ? "knee-deep" : d < 1.5 ? "thigh-deep" : "waist-deep";
}

/** Pond colour escalates with depth: puddle, soggy, flooded yard, water at the house. */
function depthColor(d) {
  if (d >= G.DEPTH.house) return "#e0463e";
  if (d >= G.DEPTH.flooded) return "#1f6fc4";
  if (d >= G.DEPTH.soggy) return "#3a94e6";
  return "#7cc6f5";
}
/** Pipe colour by how full it runs (flow / full-pipe capacity). */
function fullColor(r) {
  if (r >= 1) return "#e0574f";
  if (r >= 0.75) return "#f29a2e";
  if (r >= 0.3) return "#2f8fdf";
  return "#6cbcf2";
}

// ---------------------------------------------------------------- replay of the last storm
const REPLAY_MS = 15000;
const ROLL_MS = 2900;   // the storm roll before the rain
let replay = null;     // { key, start, pre, done }  pre = ms spent building the picks before the rain starts
let rerenderNow = null;
let raf = 0;
let pickTimer = 0;
let modelView = localStorage.getItem("sn:model") === "1";

/** Replay time warp: spend more of the replay where it's raining and the water is high, less on the dry tail.
 *  Maps replay fraction u (0–1) to storm-time fraction t (0–1). */
function warp(storm, u) {
  if (!storm._warp) {
    const fr = storm.frames, n = storm.yards.length, fi = G.frameIndex(n);
    const mx = (f) => Math.max(1e-6, ...fr.map(f));
    const rain = mx((f) => f[0]), yd = mx((f) => Math.max(...storm.yards.map((_, i) => f[fi.yard + i]))), ck = mx((f) => f[fi.creek]);
    const w = fr.slice(1).map((f) => 0.12 + f[0] / rain + Math.max(...storm.yards.map((_, i) => f[fi.yard + i])) / yd + f[fi.creek] / ck);
    const cum = [0]; w.forEach((x) => cum.push(cum[cum.length - 1] + x));
    storm._warp = cum.map((c) => c / cum[cum.length - 1]);
  }
  const c = storm._warp, N = c.length - 1;
  if (u <= 0) return 0; if (u >= 1) return 1;
  let k = 0; while (k < N - 1 && c[k + 1] < u) k++;
  return (k + (u - c[k]) / Math.max(1e-9, c[k + 1] - c[k])) / N;
}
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
  const peakRain = s.storm._peakRain || (s.storm._peakRain = Math.max(...s.storm.frames.map((x) => x[0])) || 1);
  const rf = Math.min(1, f[0] / peakRain);           // how hard it's raining right now, 0–1
  // roofs: a downspout stream into the yard (or through the air next door), thicker as it pours
  svg.querySelectorAll("[data-roof]").forEach((e) => {
    e.setAttribute("opacity", rf > 0.03 ? (0.45 + 0.55 * rf).toFixed(2) : 0);
    e.setAttribute("stroke-width", (1.2 + 3.5 * rf).toFixed(1));
  });
  s.order.forEach((_, i) => drawPond(svg, L.lots[i], f[fi.yard + i], i));
  s.order.forEach((_, i) => {
    const w = f[fi.inlet + i];
    const e = svg.querySelector(`[data-street="${i}"]`);
    const k = Math.max(0, Math.min(1, (w + 0.1) / 1.0));
    if (e) {
      e.setAttribute("rx", (8 + 46 * k).toFixed(1)); e.setAttribute("ry", (3 + 14 * k).toFixed(1));
      e.setAttribute("opacity", w > -0.05 ? (0.35 + 0.5 * k).toFixed(2) : 0);
    }
    // gutter: a thin sheet runs along the curb while it rains, and spreads into the street when the inlet backs up
    const gt = svg.querySelector(`[data-gutter="${i}"]`);
    if (gt) {
      const hh = 1.5 + 2.5 * rf + (w > -0.05 ? 16 * k : 0), gy = +gt.dataset.gy;
      gt.setAttribute("height", hh.toFixed(1));
      gt.setAttribute("y", (gt.dataset.top === "1" ? gy : gy - hh).toFixed(1));
      gt.setAttribute("opacity", rf > 0.03 || w > -0.05 ? (0.35 + 0.45 * Math.max(rf, k)).toFixed(2) : 0);
    }
    const q = f[fi.pipe + i], p = svg.querySelector(`[data-pipeflow="${i}"]`), dr = svg.querySelector(`[data-pipedrop="${i}"]`);
    const r = cap ? Math.abs(q) / cap.pipe[i] : 0, on = Math.abs(q) > 0.01;
    if (p) {
      // the water line: width shows how much flows, colour how full the pipe runs
      p.setAttribute("stroke", fullColor(r));
      p.setAttribute("stroke-width", (+p.dataset.w * (0.8 + 1.6 * Math.min(1.2, r))).toFixed(1));
      p.setAttribute("opacity", on ? 0.9 : 0);
    }
    if (dr) {
      dr.setAttribute("opacity", on ? 0.95 : 0);
      dr.style.animationDuration = `${Math.max(0.2, 1.2 - Math.abs(q) * 1.6).toFixed(2)}s`;
      dr.style.animationDirection = q < 0 ? "reverse" : "normal";
    }
    const lab = svg.querySelector(`[data-pipelbl="${i}"]`);
    if (lab) lab.textContent = `${q.toFixed(2)} cfs`;
    const jl = svg.querySelector(`[data-inletlbl="${i}"]`);
    if (jl) jl.textContent = w > -0.05 ? `J${i} street +${Math.max(0, w).toFixed(2)}′` : `J${i} HGL ${w.toFixed(1)}′`;
  });
  G.sewerLinks(n).forEach((m, k) => {
    const q = f[fi.sewer + k], e = svg.querySelector(`[data-sewer="${m.id}"]`), dr = svg.querySelector(`[data-sewerdrop="${m.id}"]`);
    if (!e) return;
    const r = cap ? q / cap.sewer[k] : 0;
    e.setAttribute("stroke", fullColor(r));
    e.setAttribute("stroke-width", (+e.dataset.w * (0.7 + 1.3 * Math.min(1.2, r))).toFixed(1));
    e.setAttribute("opacity", q > 0.02 ? 0.9 : 0);
    if (dr) {
      dr.setAttribute("opacity", q > 0.02 ? 0.95 : 0);
      dr.style.animationDuration = `${Math.max(0.15, 1.2 - q * 0.1).toFixed(2)}s`;
    }
    const lab = svg.querySelector(`[data-sewerlbl="${m.id}"]`);
    if (lab) lab.textContent = `${m.id} ${q.toFixed(1)}/${cap ? cap.sewer[k].toFixed(1) : "?"}`;
  });
  ls.forEach(([a, b], k) => {
    const q = f[fi.weir + k], arr = svg.querySelector(`[data-flow="${a}-${b}"]`);
    if (!arr) return;
    const g = lineGeom(L, a, b), sgn = q >= 0 ? 1 : -1;
    const mx = (g.x1 + g.x2) / 2, my = (g.y1 + g.y2) / 2;
    const ang = Math.atan2(g.dy * sgn, g.dx * sgn) * 180 / Math.PI;
    const sc = 0.55 + Math.min(1.3, Math.abs(q) / 0.6);   // chevrons grow with the spill
    arr.setAttribute("transform", `translate(${mx} ${my}) rotate(${ang}) scale(${sc.toFixed(2)})`);
    arr.setAttribute("opacity", Math.min(1, Math.abs(q) / 0.1).toFixed(2));
  });
  paintProfile(el, s, f, s.order.indexOf(paintFrame.me ?? ""));
  const cq = f[fi.creek], creek = svg.querySelector(".creekwater");
  if (creek) {
    const k = Math.min(1, cq / (G.creekErode(n) * 1.3));
    creek.setAttribute("width", (8 + (CREEK_W - 10) * k).toFixed(1));
    creek.setAttribute("x", (LW + (CREEK_W - (8 + (CREEK_W - 10) * k)) / 2).toFixed(1));
    const scour = cq > G.creekErode(n);
    creek.setAttribute("fill", scour ? "#b07a3a" : k > 0.5 ? "#2f86d0" : "#4fa9e6");
    const cf = svg.querySelector(".creekflow");
    if (cf) { cf.setAttribute("opacity", cq > 0.1 ? 0.8 : 0); cf.style.animationDuration = `${Math.max(0.25, 1.6 - k * 1.3).toFixed(2)}s`; }
    const sc = svg.querySelector(".scour");
    if (sc) sc.setAttribute("opacity", scour ? 1 : 0);
  }
  const cg = svg.querySelector("[data-cg]");
  if (cg) { const k = Math.min(1.5, cq / G.creekErode(n)); cg.setAttribute("width", (+cg.dataset.w * k / 1.5).toFixed(1)); cg.setAttribute("fill", k >= 1 ? "#c0392b" : k > 0.75 ? "#f29a2e" : "#3b8fe0"); }
  const cl = svg.querySelector(".creeklbl");
  if (cl) cl.textContent = `${cq.toFixed(1)} cfs${cq >= 0.5 ? ` ≈ ${hoses(cq)} hoses` : ""}`;
  const rain = el.querySelector(".sn-rain");
  if (rain) rain.style.opacity = (rf * 0.9).toFixed(2);
  el.querySelector(".sn-boardwrap")?.classList.toggle("pour", rf > 0.6);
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
  const u = Math.min(1, Math.max(0, (performance.now() - replay.start - replay.pre) / REPLAY_MS)), t = warp(s.storm, u);
  if (u > 0 && !replay.rained) { replay.rained = true; if (rerenderNow) { rerenderNow(); return; } }   // the roll is over: show the storm's name
  const f = frameAt(s.storm, t);
  paintFrame(el, s, f, t);
  liveTray(el, s, f);
  juice(el, s, f, t);
  if (u < 1) raf = requestAnimationFrame(() => tick(el, s));
  else { replay.done = true; if (rerenderNow) rerenderNow(); }
}

/** Thunder on big storms, a splash and a shake when water reaches a house, a cheer if your yard stays dry. */
function juice(el, s, f, t) {
  const wrap = el.querySelector(".sn-boardwrap"), fi = G.frameIndex(s.order.length), me = s.order.indexOf(paintFrame.me ?? "");
  if (!wrap || !replay) return;
  if (t > 0 && !replay.thunder) {
    replay.thunder = true;
    if (s.storm.T >= 10) {
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        wrap.classList.add("flash"); setTimeout(() => wrap.classList.remove("flash"), 800);
      }
      sfx.thunder(s.storm.T >= 50 ? 1 : 0.6); buzz(60);
    }
  }
  replay.hit = replay.hit || {};
  s.order.forEach((_, i) => {
    if (!replay.hit[i] && f[fi.yard + i] >= G.DEPTH.house) {
      replay.hit[i] = true; sfx.splash();
      wrap.classList.add("shake"); setTimeout(() => wrap.classList.remove("shake"), 500);
      if (i === me) buzz([40, 30, 40]);
    }
  });
  if (t >= 1 && !replay.cheered && me >= 0) { replay.cheered = true; if (s.storm.yards[me].depth < G.DEPTH.soggy) sfx.score(); }
}

function drawPond(svg, l, d, i) {
  const p = pondOf(l), e = svg.querySelector(`[data-pond="${i}"]`), tx = svg.querySelector(`[data-depth="${i}"]`);
  if (!e) return;
  const k = Math.min(1, d / G.DEPTH.max);
  e.setAttribute("rx", (p.rx * (0.12 + 0.88 * Math.sqrt(k))).toFixed(1));
  e.setAttribute("ry", (p.ry * 1.6 * (0.12 + 0.88 * Math.sqrt(k))).toFixed(1));
  e.setAttribute("fill", depthColor(d));
  e.setAttribute("opacity", d < 0.02 ? 0 : (0.55 + 0.4 * k).toFixed(2));
  if (tx) tx.textContent = d >= 0.04 ? `${Math.round(d * 12)}″` : "";
  const g = svg.querySelector(`[data-gauge="${i}"]`);
  if (g) { const inch = Math.min(18, d * 12), b = +g.dataset.base, k = +g.dataset.ppi; g.setAttribute("y", (b - inch * k).toFixed(1)); g.setAttribute("height", (inch * k).toFixed(1)); }
  const rp = svg.querySelector(`[data-ripple="${i}"]`);
  if (rp) rp.setAttribute("opacity", d >= G.DEPTH.flooded ? 1 : 0);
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
/** One line on what the card does to the water in a 10-year storm: your yard, the neighbours, the creek. */
function verdict(s, me, card, pvs) {
  const { before: b, after: a } = pvs[pvs.length - 1];
  const nbrs = s.order.map((_, i) => i).filter((i) => i !== me);
  const dMe = a.yards[me].depth - b.yards[me].depth;
  const dNb = nbrs.reduce((t, i) => t + a.yards[i].depth - b.yards[i].depth, 0);
  const dCk = a.creekPeak - b.creekPeak;
  const inch = (v) => `${Math.round(v * 12)}″`;
  const out = [];
  out.push(Math.abs(dMe) < 0.02 ? "Your yard: about the same" : `Your yard: ${inch(b.yards[me].depth)} → ${inch(a.yards[me].depth)} deep`);
  if (nbrs.length && Math.abs(dNb) >= 0.02) out.push(dNb > 0 ? `neighbours +${inch(dNb)}` : `neighbours −${inch(-dNb)}`);
  if (Math.abs(dCk) >= 0.1) out.push(dCk > 0 ? "creek peak up" : "creek peak down");
  const good = (s.mode === "coop" ? dCk <= 0.05 && dCk + dMe < 0 : dMe < -0.01), bad = s.mode === "coop" ? dCk > 0.1 : dMe > 0.01;
  return `<div class="pv-verdict ${good ? "good" : bad ? "bad" : "mixed"}">${out.join(" · ")}<span class="vk"> in a 10-yr storm</span></div>`;
}
function previewHtml(s, me, pvs, card) {
  if (!pvs) return "";
  const ft = (v) => v.toFixed(2), cfs = (v) => v.toFixed(1);
  const nbrs = s.order.map((_, i) => i).filter((i) => i !== me);
  const nbrDeep = (r) => Math.max(0, ...nbrs.map((i) => r.yards[i].depth));
  const streetTxt = (r) => (r.streets.some(Boolean) ? 1 : 0);
  const row = (label, f) => `<tr><td>${label}</td>${pvs.map(({ before: b, after: a }) => `<td>${f(b, a)}</td>`).join("")}</tr>`;
  return `<div class="pv">${verdict(s, me, card, pvs)}<details ${showNumbers ? "open" : ""} class="pv-more"><summary>SWMM numbers for a 2-yr and a 10-yr storm</summary>
    <table class="pv-tab"><tr><th></th>${PREVIEW_T.map((T) => `<th>${T}-yr storm</th>`).join("")}</tr>
    ${row("Your yard peak", (b, a) => delta(b.yards[me].depth, a.yards[me].depth, (v) => ft(v) + " ft", 0.005))}
    ${row("You pipe away", (b, a) => delta(b.yards[me].budget.piped, a.yards[me].budget.piped, (v) => Math.round(v).toLocaleString() + " ft³", 20))}
    ${row("Your score", (b, a) => delta(b.yards[me].pts, a.yards[me].pts, (v) => `${v} in`, 0.5))}
    ${nbrs.length ? row("Deepest neighbour", (b, a) => delta(nbrDeep(b), nbrDeep(a), (v) => ft(v) + " ft", 0.005)) : ""}
    ${row("Street", (b, a) => delta(streetTxt(b), streetTxt(a), (v) => (v ? "floods" : "dry"), 0.5))}
    ${row("Creek peak", (b, a) => delta(b.creekPeak, a.creekPeak, (v) => cfs(v) + " cfs", 0.05))}
    </table><p class="small muted">Lower is better. 1 cfs ≈ ${hoses(1)} garden hoses; 2,700 ft³ ≈ a backyard pool.</p></details></div>`;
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
function lessons(s, me) { return lessonLines(s, me).map((l) => `<p class="lesson">${l}</p>`).join(""); }
function lessonLines(s, me = -1) {
  const r = s.storm, n = s.order.length, out = [];
  const nm = (i) => esc(s.names[s.order[i]] || "?");
  // first, what happened to your own yard
  if (me >= 0) {
    const y = r.yards[me], g = r.ghost && r.ghost[me];
    if (g != null && g - y.depth >= 0.05) out.push(`🛡️ Your cards kept your yard at ${y.depth.toFixed(2)} ft (${plainDepth(y.depth)}). Without them it would have reached ${g.toFixed(2)} ft, the dashed red ring.`);
    else if (g != null && y.depth - g >= 0.05) out.push(`🤔 Your yard reached ${y.depth.toFixed(2)} ft, deeper than the ${g.toFixed(2)} ft it would have had without your cards. Something you built sends water back at you.`);
    else if (y.budget.toNbr < -300) out.push(`🌊 ${Math.round(-y.budget.toNbr).toLocaleString()} ft³ (${plainVol(y.budget.toNbr)}) came into your yard from next door.`);
  }
  const flooded = r.streets.map((f, k) => (f ? k : -1)).filter((k) => k >= 0);
  if (flooded.length) out.push(`🚧 The street sewer surcharged: the uphill neighbourhood plus every yard pipe sent more than the ${G.SEWER_SIZES[r.sewer ?? s.sewer]}″ pipe could carry, so water came up out of the inlets. Pipes upstream back up when that happens.`);
  if (r.creekLoss) out.push(`🏞️ The creek peaked at ${r.creekPeak} cfs, above the ${G.creekErode(n)} cfs where its banks scour, so it lost ${r.creekLoss} ♥. Faster drainage means a higher peak downstream.`);
  const spill = r.yards.map((y, i) => ({ i, v: y.budget.toNbr })).filter((x) => x.v > 150).sort((a, b) => b.v - a.v)[0];
  if (spill && out.length < 2) out.push(`🌊 ${nm(spill.i)}'s yard got deeper than the ${G.LINE_CREST} ft property line and spilled ${spill.v.toLocaleString()} ft³ next door.`);
  const best = r.yards.map((y, i) => ({ i, f: y.budget.soaked / y.budget.rain })).sort((a, b) => b.f - a.f)[0];
  if (out.length < 2 && best) out.push(`🌱 ${nm(best.i)}'s lot soaked or held ${Math.round(best.f * 100)}% of the rain that fell on it. Infiltration and storage cut both the runoff and the peak.`);
  if (!out.length) out.push(`☔ ${G.storm(r.T).name}: ${r.depth}″ in two hours.`);
  return out.slice(0, 2);
}

/** Tap a house: who lives there, what they've built, their score in inches, and their storms so far. */
function houseSheet(s, i, me, nm) {
  const y = s.yards[i], base = G.newYard(G.baseImperv(s)), c = G.credits(y), hist = s.history;
  const built = [];
  if (y.imperv < base.imperv) built.push(`🧱 Paving cut from ${base.imperv}% to ${y.imperv}% of the lot`);
  if (y.store > 1) built.push(`🏺 Yard holds ${Math.round((y.store - 1) * 100)}% more water`);
  if (y.seep) built.push(`🕳️ Low spot soaks ${y.seep} in/hr`);
  if (y.roofStore > 0.06) built.push(`${y.roofN > 0.05 ? "🌿 Green roof" : "🛢️ Rain barrels"}: roof holds ${y.roofStore.toFixed(1)}″`);
  if (y.drain) built.push(`🔧 Yard pipe ${G.PIPE_SIZES[y.drain]}″ (started at 4″)`);
  if (y.pumps) built.push(`⚡ ${y.pumps} sump pump${y.pumps > 1 ? "s" : ""}`);
  if (y.raise) built.push(`🚜 Low spot filled ${y.raise} ft`);
  if (y.roofTo >= 0) built.push(`😈 Roof and drive drain into ${nm(y.roofTo)}'s yard`);
  s.yards.forEach((o, j) => { if (o.roofTo === i) built.push(`😈 ${nm(j)}'s roof drains into this yard`); });
  G.neighbours(s.order.length, i).forEach((j) => { const cr = s.crest[G.lineKey(i, j)]; if (cr > G.LINE_CREST) built.push(`⛰️ Berm with ${nm(j)}: line at ${cr.toFixed(2)} ft`); });
  if (y.clogged) built.push("🍂 Pipe clogged with leaves for the next storm");
  const hill = G.hillOff(s, i);
  const maxD = Math.max(G.DEPTH.house, ...hist.map((h) => (h.depth ? h.depth[i] : 0)));
  modal(`<div class="sn-house">
    <h2><span class="dot" style="background:${COLORS[i]}"></span>${nm(i)}${i === me ? "" : "'s house"}</h2>
    <p>📏 <b>${s.wet[i]} in</b> of water so far · 💵 ${money(s.cash[i])} of budget left</p>
    ${hill ? `<p class="small muted">⛰️ This lot sits ${hill} ft above the bottom of the street.</p>` : ""}
    <h3>Built so far</h3>${built.length ? `<ul>${built.map((b) => `<li>${b}</li>`).join("")}</ul>` : `<p class="muted small">Nothing yet: a plain lawn, a ${base.imperv}% paved lot and a 4″ pipe.</p>`}
    ${hist.length ? `<h3>Storms</h3><div class="hist">${hist.map((h) => { const d = h.depth ? h.depth[i] : 0;
      return `<i class="${d >= G.DEPTH.flooded ? "bad" : ""}" style="height:${Math.max(4, d / maxD * 100)}%" title="R${h.round} ${h.T}-yr: ${d.toFixed(2)} ft"></i>`; }).join("")}</div>
      <p class="small muted">Deepest water each round (${hist.map((h) => `${h.T}-yr`).join(", ")}). Red means the yard flooded.</p>` : ""}
  </div>`, "Back to the block");
}

/** End of game: the story of the block in numbers, and a few awards. */
function recapHtml(s, nm) {
  const h = s.history.filter((x) => x.piped);
  if (!h.length) return "";
  const n = s.order.length, ids = s.order.map((_, i) => i);
  const sum = (key, i) => h.reduce((a, x) => a + (x[key] ? x[key][i] : 0), 0);
  const rain = h.reduce((a, x) => a + (x.rain || 0), 0) || 1;
  const best = (f, hi = true) => ids.reduce((a, b) => ((hi ? f(b) > f(a) : f(b) < f(a)) ? b : a));
  const sponge = best((i) => sum("soaked", i)), pipe = best((i) => sum("piped", i)), dry = best((i) => sum("depth", i), false);
  const spill = best((i) => sum("nbr", i)), guess = best((i) => sum("won", i));
  const cards = {}; h.forEach((x) => (x.cards || []).forEach((c, i) => { if (c) (cards[i] = cards[i] || []).push(c); }));
  const piped = ids.reduce((a, i) => a + sum("piped", i), 0);
  const aw = [
    ["🧽 Sponge of the year", sponge, `soaked or held ${Math.round(sum("soaked", sponge) / rain * 100)}% of the rain on the lot`],
    ["☀️ Driest yard", dry, `averaged ${Math.round(sum("depth", dry) / h.length * 12)} in at the peak`],
    ["🚿 Firehose", pipe, `piped ${plainVol(sum("piped", pipe))} to the street`],
  ];
  if (sum("nbr", spill) > 300) aw.push(["🌊 Worst neighbour", spill, `sent ${plainVol(sum("nbr", spill))} next door`]);
  if (sum("won", guess) > 0) aw.push(["🎯 Weather sense", guess, `guessed the worst flood ${sum("won", guess)} time${sum("won", guess) > 1 ? "s" : ""}`]);
  const floods = h.reduce((a, x) => a + x.depth.filter((d) => d >= G.DEPTH.house).length, 0);
  return `<div class="sn-recap">
    <p class="story">Over ${h.length} storms the block piped <b>${plainVol(piped)}</b> (${Math.round(piped).toLocaleString()} ft³) to the creek,
      water reached a house ${floods} time${floods === 1 ? "" : "s"}, and the creek ended at ${s.creek}/${G.CREEK.start}.</p>
    <div class="sn-awards">${aw.map(([t, i, why]) => `<div><b>${t}</b><span class="dot" style="background:${COLORS[i]}"></span>${nm(i)} ${why}</div>`).join("")}</div>
    <p class="small muted">${ids.map((i) => `${nm(i)}: ${(cards[i] || []).map((c) => G.CARDS[c].emoji).join("") || "no cards"}`).join(" · ")}</p>
  </div>`;
}

/** Which way a card tends to push: you, your neighbours, the creek. */
const FX = { keep: "🏠+ 🏘️+ 🏞️+", send: "🏠+ 🏘️− 🏞️−", foe: "🏠+ 🏘️−", block: "🏘️+ 🏞️−", line: "🏠+ 🏘️±" };
function fxRow(cid) {
  const c = G.CARDS[cid];
  const t = cid === "greenst" ? "🏘️+ 🏞️+" : cid === "forecast" || cid === "code" ? "🏠+" : cid === "leaves" ? "🏘️−" : FX[c.kind === "self" ? c.how : c.kind] || "";
  return t.replace(/\+/g, '<span class="p">+</span>').replace(/−/g, '<span class="m">−</span>');
}

// first-game coach: three short steps on round 1
const COACH = [
  "This is <b>your yard</b>. Rain runs off your roof and driveway into the low spot, where a <b>ruler</b> measures how deep it gets. In compete, those inches are your score: <b>fewest inches wins</b>. In co-op, protect the 🏞️ creek.",
  "Tap a card to see it <b>on the board</b> and in a quick SWMM what-if. Keep cards 🌱 hold water on your lot; send cards 🔧 push it down the pipe.",
  "Everyone picks at once. When the last pick is in, the storm hits and <b>SWMM routes every drop</b>. Watch where your water goes.",
];
let coachStep = localStorage.getItem("sn:coached") ? COACH.length : 0;

/** Tiny rain + your-yard sparkline for the storm bar; its cursor follows the replay. */
function spark(s, me) {
  const fr = s.storm.frames, fi = G.frameIndex(s.order.length), N = fr.length - 1 || 1, i = Math.max(0, me);
  const pr = Math.max(...fr.map((f) => f[0])) || 1, md = Math.max(G.DEPTH.flooded, ...fr.map((f) => f[fi.yard + i]));
  const bars = fr.map((f, k) => `<rect x="${(k / N * 100 - 1).toFixed(1)}" y="0" width="2" height="${(f[0] / pr * 9).toFixed(1)}" class="hg-rain"/>`).join("");
  const line = fr.map((f, k) => `${k ? "L" : "M"}${(k / N * 100).toFixed(1)} ${(24 - f[fi.yard + i] / md * 14).toFixed(1)}`).join("");
  return `<svg class="hud-spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">${bars}
    <path d="${line}" class="hg-y me" stroke="${COLORS[i]}"/><line class="hg-cursor" x1="0" x2="0" y1="0" y2="24"/></svg>`;
}

/** The storm report sheet: charts, the creek gauge, the yard table and the lessons, opened from the storm bar. */
function openReport(s, me, nm) {
  const r = s.storm, st = G.storm(r.T), n = s.order.length;
  const rows = r.yards.map((y, i) => `<tr class="${i === me ? "me" : ""}">
    <td><span class="dot" style="background:${COLORS[i]}"></span>${nm(i)}</td>
    <td>${y.depth.toFixed(2)} ft <span class="plain">${plainDepth(y.depth)}${y.streetFlooded ? ", street flooded" : ""}</span></td>
    <td class="pts">${y.pts ? `+${y.pts} in` : "dry"}</td>
    <td class="wbcell">${budgetBar(y.budget)}</td></tr>`).join("");
  const chart = chartView === "profile" && r.prof ? profileSvg(s, me) : hydrograph(s, me);
  modal(`<div class="sn-report">
    <h2>⛈️ ${esc(st.name)} <span class="muted small">${st.depth}″ of rain</span></h2>
    ${creekBox(r.creekPeak, n, r.creekLoss, s.creek)}
    <table class="sn-tab"><tr><th></th><th>deepest</th><th>score</th><th>where the rain went</th></tr>${rows}</table>
    <div class="wb-key small"><i class="wb-soaked"></i>soaked in <i class="wb-piped"></i>piped to the street <i class="wb-nbr"></i>spilled next door</div>
    ${lessons(s, me)}
    <details class="charts"><summary>📈 Charts</summary>
      <div class="seg" role="tablist">
        <button class="${chartView !== "profile" ? "on" : ""}" data-chart="hydro">Hydrograph</button>
        ${r.prof ? `<button class="${chartView === "profile" ? "on" : ""}" data-chart="profile">Pipe profile</button>` : ""}
      </div>${chart}</details>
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
    document.querySelector(".modal:last-of-type .charts")?.setAttribute("open", "");
  }));
}

/** The creek at a glance: how high the storm's peak got against the flow that scours its banks. */
function creekBox(peak, n, loss, hearts) {
  const e = G.creekErode(n), max = Math.max(e * 1.4, peak * 1.05), x = (v) => (v / max * 100).toFixed(1);
  return `<div class="creekbox"><div class="cb-h">🏞️ <b>Creek ${loss ? `lost ${loss} ♥` : "is fine"}</b> <span class="muted">♥ ${hearts}/${G.CREEK.start}</span></div>
    <div class="cb-bar"><i style="width:${x(peak)}%" class="${peak > e ? "over" : ""}"></i><b style="left:${x(e)}%"></b></div>
    <div class="cb-k small muted"><span>Peak flow ${peak.toFixed(1)} cfs</span><span>banks scour at ${e} cfs</span></div></div>`;
}
function creekHelp(s) {
  const n = s.order.length, e = G.creekErode(n);
  modal(`<h2>🏞️ How the creek's health works</h2>
    <p>Every pipe on the block, and the whole uphill neighbourhood, drains to this creek. During a storm they all arrive at once.</p>
    <ul><li>Below <b>${e} cfs</b> the creek carries it fine.</li>
      <li>Above ${e} cfs the fast water <b>scours its banks</b>: it loses 1 ♥ for every ${G.creekStep(n).toFixed(1)} cfs over, up to ${G.CREEK.maxLoss} ♥ a storm.</li>
      <li>Water you hold or soak on your lot 🌱 lowers that peak. Bigger pipes and pumps 🔧 raise it.</li></ul>
    <p>The creek has <b>♥ ${s.creek} of ${G.CREEK.start}</b>.${s.mode === "coop" ? ` In co-op the block wins if it ends with ${G.CREEK_GOAL} ♥ or more.` : ""}</p>`, "Back to the block");
}


// ---------------------------------------------------------------- v1.3 layout helpers
const SHADES = ["#9fd3f0", "#79bde8", "#4f9fd9", "#2f7dc2", "#245fa3", "#1d4580", "#172f5c"];
const shadeIdx = (T) => Math.max(0, Math.min(6, G.STORMS.findIndex((x) => x.T === T)));
const HOW = { keep: "Keeps water", send: "Sends water on", other: "Peeks ahead", foe: "Sneaky" };
const VERB = { forecast: "Use the", leaves: "Rake a", city: "Send the", regrade: "Do the" };
/** A row of creek hearts: full, cracking this storm, and already gone. */
function heartsHtml(have, losing = 0) {
  return Array.from({ length: G.CREEK.start }, (_, k) =>
    `<i class="hrt ${k < have - losing ? "" : k < have ? "lost" : "gone"}" aria-hidden="true">♥</i>`).join("")
    + `<span class="sr">${have} of ${G.CREEK.start} hearts</span>`;
}
/** While it rains: the buckets fill with each yard's deepest water so far, and the creek bar follows the creek. */
function liveTray(el, s, f) {
  const n = s.order.length, fi = G.frameIndex(n);
  replay.mx = replay.mx || s.order.map(() => 0);
  s.order.forEach((_, i) => {
    replay.mx[i] = Math.max(replay.mx[i], f[fi.yard + i]);
    const b = el.querySelector(`[data-bucket="${i}"]`);
    if (!b) return;
    const add = G.wetPoints(replay.mx[i]), tot = +b.dataset.base + add;
    b.querySelector(".bk-in i").style.height = `${Math.min(100, tot / +b.dataset.top * 100).toFixed(0)}%`;
    b.querySelector(".bk-n").textContent = `${tot}″`;
    b.querySelector(".bk-plus").textContent = add ? `+${add}″` : "";
  });
  const bar = el.querySelector("[data-cfmax]");
  if (bar) {
    const cq = f[fi.creek], e = G.creekErode(n), max = +bar.dataset.cfmax;
    replay.cq = Math.max(replay.cq || 0, cq);
    const i = bar.querySelector("[data-cf]");
    i.style.width = `${Math.min(100, cq / max * 100).toFixed(1)}%`;
    i.classList.toggle("over", cq > e);
    const h = el.querySelector("[data-cfh]");
    const loss = replay.cq > e ? Math.min(G.CREEK.maxLoss, Math.ceil((replay.cq - e) / G.creekStep(n))) : 0;
    if (h && h.dataset.loss !== String(loss)) { h.dataset.loss = loss; h.innerHTML = heartsHtml(+h.dataset.cfh, Math.min(loss, +h.dataset.cfh)); }
  }
}

// ---------------------------------------------------------------- UI state
let sel = -1;            // selected card slot
let busy = false;
let prev = null;
let showLog = false;
let chartView = localStorage.getItem("sn:chart") || "hydro";
let showMore = window.matchMedia("(min-width: 900px)").matches;
let showNumbers = false;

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
  version: "1.3",
  minPlayers: 2,
  maxPlayers: 4,
  rules: RULES,
  options: [
    { key: "mode", label: "Mode", help: "Compete: the driest yard wins. Co-op: keep the creek healthy together.",
      choices: [{ v: "compete", label: "Compete" }, { v: "coop", label: "Co-op" }] },
    { key: "years", label: "Storm odds", help: "Real: each round is one year, so a 1-year storm is the most likely. Wild: each round is five years of storms.",
      def: "1", choices: [{ v: "1", label: "Real (one year a round)" }, { v: "5", label: "Wild (five years a round)" }] },
    { key: "rounds", label: "Rounds", def: "8", choices: [{ v: "6", label: "6" }, { v: "8", label: "8" }, { v: "10", label: "10" }] },
    { key: "scene", label: "Neighbourhood", help: "Where the block is. Each one teaches a different problem.", def: "suburb",
      choices: Object.entries(G.SCENES).map(([v, x]) => ({ v, label: `${x.emoji} ${x.name}` })) },
    { key: "teach", label: "Teacher mode", help: "Choose each storm and event, model view on, coach on round 1.", def: "off",
      choices: [{ v: "off", label: "Off" }, { v: "on", label: "On" }] },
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
        const built = (s.last && s.last.shown || []).filter((x) => !x.swap).length;
        const build = same && built ? Math.min(5200, 1200 + built * 1000) : 0, pre = same ? build + ROLL_MS : 0;
        replay = { key, pre, build, start: same ? performance.now() : performance.now() - REPLAY_MS - pre, done: !same, sheet: same };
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
        else if (playing && st.rank[0].p === me) { toast("🏆 You stayed driest!", "gold"); confetti(220); sfx.win(); }
        else { toast(`🏆 ${nm(st.rank[0].p)} wins`, "gold"); }
      }, REPLAY_MS + (replay ? replay.pre : 0));
    }
    if (!same || !myTurn) sel = -1;
    prev = s;

    const replaying = !!(replay && !replay.done);
    const canAct = myTurn && !replaying;
    const selCard = sel >= 0 ? s.hands[me][sel] : null;
    const selTargets = selCard ? G.targets(s, me, selCard) : [];
    const affordable = selCard ? G.canAfford(s, me, selCard) : false;
    const needsTarget = selTargets.length && selTargets[0] !== null;
    if (s.teach && !modelView && localStorage.getItem("sn:model") == null) modelView = true;

    // ---------- board ----------
    const tall = window.innerWidth < 700 && window.innerHeight > window.innerWidth * 1.2;
    // the selected card, drawn on the board: the state shown already has it applied, with a label of what changed
    // during the storm replay, show scores from before this storm so the result isn't spoiled
    const lastH = s.history && s.history[s.history.length - 1];
    const sv = replaying && lastH && lastH.pts
      ? { ...s, wet: s.wet.map((w, i) => w - (lastH.pts[i] || 0)), creek: Math.min(G.CREEK.start, s.creek + (lastH.creek || 0)) } : s;
    let shownState = sv, preview = null;
    if (selCard && canAct && affordable && selTargets.length) {
      const t = needsTarget ? selTargets[0] : null;
      const after = G.applyCard(structuredClone(s), me, selCard, t);
      preview = { card: selCard, p: me, target: t, targets: needsTarget ? selTargets : null,
        text: needsTarget ? "tap a glowing yard" : (tall ? (changes(s, after, me) || "").split(" · ")[0] : changes(s, after, me)) || G.CARDS[selCard].name };
      if (!needsTarget) shownState = { ...after, picks: s.picks, cash: s.cash };
    }
    const building = replaying && s.last && s.last.n && performance.now() - replay.start < replay.pre;
    const B = board({ s: shownState, me, L, nm, online, modelView, badges, tall, preview, replaying,
      build: building ? s.last.shown : null, recent: !building && !s.finished && s.last ? s.last.shown : null,
      ghost: !replaying && s.storm && s.storm.ghost && !preview ? s.storm.ghost : null,
      targetable: (i) => canAct && needsTarget && affordable && selTargets.includes(i) });

    // ---------- sky: the round, and the storm odds (or the storm itself while it rains) ----------
    const odds = G.stormOdds(G.stormWindow(s, s.round));
    const nextKnown = playing && s.peek[me] && !s.finished;
    const finale = !s.finished && s.round === s.rounds;
    const ev = G.EVENTS[s.event] || G.EVENTS.none;
    const since = replay ? performance.now() - replay.start : 0;
    const rolling = replaying && since < replay.pre;
    const raining = replaying && !rolling;
    const shownRound = replaying && s.storm ? s.storm.round : Math.min(s.round, s.rounds);
    const pips = Array.from({ length: s.rounds }, (_, k) => {
      const r = k + 1, cls = s.finished || r < shownRound ? "done" : r === shownRound ? "now" : "";
      return `<i class="${cls}${r === s.rounds ? " last" : ""}"></i>`;
    }).join("");
    const known = !s.finished && (nextKnown || s.teach) ? s.next : null;
    const fcLabel = known ? `${s.teach ? "Teacher picked" : "Radio says"}: ${G.storm(known).name}`
      : finale ? `Finale: worst storm of ${G.stormWindow(s, s.round)} years` : s.years > 1 ? `Next storm: worst of ${s.years} years` : "Next storm";
    const fc = odds.filter((o) => o.p > 0.004);
    const forecast = s.finished ? "" : `<button class="sky-odds" id="odds" aria-label="Next storm odds">
      <span class="so-h"><b>${fcLabel}</b>${s.event !== "none" ? `<span class="so-ev">${ev.emoji} ${esc(ev.name)}</span>` : `<span class="so-k">years between storms this big</span>`}</span>
      <span class="so-strip">${fc.map((o) => `<span class="so-t ${shadeIdx(o.T) < 2 ? "lt" : ""} ${known === o.T ? "hit" : known ? "off" : ""}" style="--g:${(o.p * 100).toFixed(1)};--c:${SHADES[shadeIdx(o.T)]}"><b>${o.T}</b>${o.p >= 0.09 ? `<i>${Math.round(o.p * 100)}%</i>` : ""}</span>`).join("")}</span></button>`;
    const stNow = s.storm && G.storm(s.storm.T);
    const sky = `<header class="sn-sky">
      <div class="sky-row"><span class="sky-round">${s.finished && !replaying ? "Game over" : `Round ${shownRound} of ${s.rounds}`}</span><span class="sky-pips" aria-hidden="true">${pips}</span>
        <span class="sky-btns">${s.storm && !legacy && !replaying ? `<button class="sky-btn" id="report" aria-label="Last storm's report">📊</button>` : ""}<button class="sky-btn ${modelView ? "on" : ""}" id="model" aria-label="Model view">🔬</button>${modelView ? `<button class="sky-btn" id="inp" aria-label="Download the SWMM .inp">⬇</button>` : ""}</span></div>
      ${raining && stNow ? `<div class="sky-storm"><div><b>${esc(stNow.name)}</b><span>${stNow.depth}″ of rain</span></div>${spark(s, me)}<span class="sn-clock"></span></div>` : forecast}</header>`;

    // ---------- the storm roll: a die weighted by the odds, over the board ----------
    let overlay = "";
    if (rolling && s.storm) {
      const st = G.storm(s.storm.T);
      const win = G.stormWindow(s, s.storm.round), ro = G.stormOdds(win).filter((o) => o.p > 0.004), fl = ro.map((o) => Math.max(o.p, 0.09)), tot = fl.reduce((a, b) => a + b, 0);
      const hit = ro.findIndex((o) => o.T === s.storm.T), before = fl.slice(0, Math.max(0, hit)).reduce((a, b) => a + b, 0);
      const end = hit < 0 ? 50 : ((before + fl[hit] / 2) / tot) * 100, d = Math.round(replay.build - since);
      overlay = `<div class="sn-roll" style="animation-delay:${d}ms" aria-live="polite">
        <div class="rl-title">${win > s.years ? `🎲 The big one: the worst storm of the next ${win} years` : win > 1 ? `🎲 The worst storm of the next ${win} years` : "🎲 Rolling this year's biggest storm"} <span class="rl-unit">(years)</span></div>
        <div class="rl-strip">${ro.map((o, k) => `<span class="rl-seg" style="--f:${fl[k]};--c:${SHADES[shadeIdx(o.T)]};${k === hit ? `animation-delay:${d + 2100}ms` : ""}" ${k === hit ? "data-hit" : ""}><b>${o.T}</b><i>${Math.round(o.p * 100)}%</i></span>`).join("")}
          <span class="rl-drop" style="--end:${end.toFixed(1)}%;animation-delay:${d}ms">💧</span></div>
        <div class="rl-result" style="animation-delay:${d + 2150}ms">${esc(st.name)}: ${st.depth}″ of rain</div></div>`;
    }

    // ---------- standings: buckets that fill with each yard's water (compete), or the creek's hearts (co-op) ----------
    const rankNow = G.standings(sv).rank;
    let standings;
    if (s.mode === "coop") {
      standings = `<div class="sn-standings coop"><div class="sd-h"><b>Keep the creek at ${G.CREEK_GOAL} ♥ or more</b><button class="sd-k" id="creek">how it works</button></div>
        <div class="sd-hearts">${heartsHtml(sv.creek)}</div></div>`;
    } else {
      const top = Math.max(12, ...sv.wet) * 1.3, lead = sv.wet.some((w) => w > 0) ? rankNow[0].p : -1;
      standings = `<div class="sn-standings"><div class="sd-h"><b>Least water wins</b><span class="sd-k">${raining ? "filling now" : lead >= 0 ? "☀️ driest so far" : "inches of standing water"}</span></div>
        <div class="sd-row">${rankNow.map((r) => `<div class="bucket ${r.p === me ? "me" : ""}" style="--pc:${COLORS[r.p]}" data-bucket="${r.p}" data-base="${sv.wet[r.p]}" data-top="${top.toFixed(1)}">
          <span class="bk-pail"><span class="bk-in"><i style="height:${(sv.wet[r.p] / top * 100).toFixed(0)}%"></i></span>${r.p === lead && !raining ? `<span class="bk-sun" aria-label="driest">☀️</span>` : ""}<span class="bk-plus"></span></span>
          <b class="bk-n">${sv.wet[r.p]}″</b><span class="bk-who">${nm(r.p)}</span></div>`).join("")}</div></div>`;
    }

    // ---------- status ----------
    let status;
    if (s.finished && !replaying) {
      const st = G.standings(s);
      status = s.mode === "coop"
        ? (st.blockWins ? `🏞️ The creek made it with ♥ ${s.creek}!` : `🌊 The creek is down to ♥ ${s.creek}. The block needed ${G.CREEK_GOAL}.`)
        : `🏆 ${nm(st.rank[0].p)} stayed driest: ${st.rank[0].wet}″ of water`;
    } else if (myTurn) status = s.mode === "coop" ? "Tap a card to see how it helps the creek" : "Tap a card to try it on your yard";
    else if (myPick) status = `✓ Waiting for ${waitingOn.map(nm).join(", ")}`;
    else status = `Waiting for ${waitingOn.map(nm).join(", ")}…`;

    // ---------- the soil tray: budget, hand and the button (or the creek while it rains) ----------
    let tray = "";
    if (rolling) {
      const shown = (s.last && s.last.shown) || [];
      tray = `<div class="sd-h"><b>This round</b></div>
        <div class="sn-reveal-cards" style="--n:${n}">${s.order.map((_, i) => {
          const x = shown.find((y) => y.p === i), c = x && !x.swap && G.CARDS[x.card];
          const tg = c && x.target != null && x.target >= 0 && x.target !== i ? ` → ${nm(x.target)}` : "";
          return c ? `<div class="rv ${x.fizzle ? "fz" : ""}" style="--pc:${COLORS[i]}"><span class="rv-who">${nm(i)}</span><span class="e">${c.emoji}</span><span class="t">${esc(c.name)}${tg}</span></div>`
            : `<div class="rv sw" style="--pc:${COLORS[i]}"><span class="rv-who">${nm(i)}</span><span class="t">swapped</span></div>`;
        }).join("")}</div>
        <p class="cf-note">Each build grows in on its yard, then the storm is rolled.</p>
        <button class="sn-skipbtn" id="skip">Skip to the end</button>`;
    } else if (raining) {
      const e = G.creekErode(n), cmax = Math.max(e * 1.6, (s.storm.creekPeak || 0) * 1.08);
      tray = `<div class="sn-creek"><div class="sd-h"><b>Creek flow</b><span class="sd-k">past the line, the banks wash out</span></div>
        <div class="cf-bar" data-cfmax="${cmax.toFixed(2)}"><i data-cf style="width:0%"></i><b style="left:${(e / cmax * 100).toFixed(1)}%"></b></div>
        <div class="cf-hearts" data-cfh="${sv.creek}">${heartsHtml(sv.creek)}</div>
        <p class="cf-note">Every yard's piped water ends up here. Water kept on a lot keeps the creek below the line.</p></div>
        <button class="sn-skipbtn" id="skip">Skip to the end</button>`;
    } else if (playing && !s.finished) {
      const tot = G.budgetFor(s.rounds), cash = s.cash[me], spend = selCard && affordable && canAct ? G.cardCost(s, selCard) : 0;
      const budget = `<div class="sn-budget"><div class="sd-h"><b>Budget</b><span class="bg-n">${money(cash)} left${spend ? ` <span>→ ${money(cash - spend)}</span>` : ""}</span></div>
        <div class="bg-coins" aria-hidden="true">${Array.from({ length: Math.round(tot) }, (_, k) => `<i class="${k + 0.5 < cash - spend ? "on" : k + 0.5 < cash ? "spend" : ""}"></i>`).join("")}</div></div>`;
      const cnt = s.hands[me].length + (myPick ? 1 : 0);
      const hand = `<div class="sn-hand">${s.hands[me].map((cid, k) => {
        const c = G.CARDS[cid], ok = G.targets(s, me, cid).length > 0 && G.canAfford(s, me, cid), cost = G.cardCost(s, cid);
        return `<button class="sn-card h-${c.how} k-${c.kind} ${sel === k ? "sel" : sel >= 0 ? "dim" : ""} ${ok ? "" : "dead"}" data-slot="${k}" ${canAct ? "" : "disabled"} style="--r:${((k - (cnt - 1) / 2) * 3).toFixed(1)}">
          <span class="cost ${cost ? "" : "free"}">${cost ? "$" + cost + "k" : "free"}${cost < c.cost ? " 🎁" : ""}</span>
          <span class="e">${c.emoji}</span><span class="t">${esc(c.name)}</span><span class="how">${HOW[c.kind === "foe" ? "foe" : c.how]}</span></button>`;
      }).join("")}${myPick ? (() => {
        const c = myPick.card ? G.CARDS[myPick.card] : null;
        return `<button class="sn-card locked" id="unpick" aria-label="Take back your pick" style="--r:${((cnt - 1) / 2 * 3).toFixed(1)}">
          <span class="e">${c ? c.emoji : "♻️"}</span><span class="t">${c ? esc(c.name) : "Swapped"}${myPick.target >= 0 ? ` → ${nm(myPick.target)}` : ""}</span><span class="how">Picked: tap to undo</span></button>`;
      })() : ""}</div>`;
      let act;
      if (selCard && canAct) {
        const c = G.CARDS[selCard], cc = G.cardCost(s, selCard);
        const info = `<button class="sn-info" id="info" aria-label="What ${esc(c.name)} does">?</button>`, swap = `<button class="soft" id="swap">Swap</button>`;
        if (!selTargets.length) act = `<p class="sn-verdict">Can't use this right now.</p><div class="sn-act">${info}${swap}</div>`;
        else if (!affordable) act = `<p class="sn-verdict">Not enough budget left (you have ${money(s.cash[me])}).</p><div class="sn-act">${info}${swap}</div>`;
        else if (needsTarget) act = `<p class="sn-verdict">Pick a neighbour, here or on the board.</p><div class="sn-act targets">${info}${swap}${selTargets.map((t) => `<button class="go" data-target="${t}">${c.kind === "line" ? "With" : "On"} ${nm(t)}${cc ? `, ${money(cc)}` : ""}</button>`).join("")}</div>`;
        else {
          const v = selCard !== "forecast" ? previewMove(s, me, selCard, null) : null;
          act = `${v ? `<div class="sn-verdict">${verdict(s, me, selCard, v)}</div>` : ""}<div class="sn-act">${info}${swap}<button class="go" id="play">${VERB[selCard] || "Build"} ${esc(c.name.toLowerCase())}${cc ? `, ${money(cc)}` : ""}</button></div>`;
        }
      } else act = `<div class="sn-status">${status}<span class="sn-timer"></span></div>`;
      let guessRow = "";
      if (myPick) {
        const g = s.guess[me];
        guessRow = `<div class="sn-guess" role="group" aria-label="Guess whose yard floods worst"><span>🎯 Who floods worst?</span>
          ${s.order.map((_, i) => `<button class="${g === i ? "on" : ""}" data-guess="${i}"><i class="dot" style="background:${COLORS[i]}"></i>${nm(i)}</button>`).join("")}
          <button class="${g === -1 ? "on" : ""}" data-guess="-1">Nobody</button></div>`;
      }
      tray = budget + hand + guessRow + act;
    } else if (s.finished) {
      const st = G.standings(s);
      tray = `<div class="sn-status done">${status}</div>
        ${s.mode === "coop" ? "" : `<ol class="sn-final">${st.rank.map((r) => `<li>${nm(r.p)}: ${r.wet}″ of water</li>`).join("")}</ol>`}
        ${recapHtml(s, nm)}
        ${ctx.spectator ? "" : `<div class="sn-act"><button id="again" class="go">Play again</button><button id="lobby" class="soft">Lobby</button></div>`}`;
    } else tray = `<div class="sn-status">${status}<span class="sn-timer"></span></div>`;

    // ---------- after the storm: one sheet with who stayed driest and where your rain went ----------
    let after = "";
    if (replay && replay.done && replay.sheet && s.storm && !legacy && !s.finished) {
      const r = s.storm, st = G.storm(r.T), pts = r.yards.map((y) => y.pts), best = Math.min(...pts);
      const dri = s.order.map((_, i) => i).filter((i) => pts[i] === best);
      const head = s.mode === "coop" ? (r.creekLoss ? `The creek lost ${r.creekLoss} ♥` : "The creek held")
        : dri.length === n ? (best ? "Everyone got wet" : "Everyone stayed dry") : `${dri.map(nm).join(" and ")} stayed driest`;
      const rows = G.standings(s).rank.map((x, k) => `<tr class="${x.p === me ? "me" : ""}"><td class="rk">${k + 1}</td>
        <td class="who"><i class="dot" style="background:${COLORS[x.p]}"></i>${nm(x.p)}</td>
        <td class="bar"><span><i style="width:${Math.min(100, pts[x.p] / 18 * 100).toFixed(0)}%"></i></span></td>
        <td class="pl">${pts[x.p] ? `+${pts[x.p]}″` : "dry"}</td><td class="tot">${s.wet[x.p]}″</td></tr>`).join("");
      after = `<div class="sn-after" role="dialog" aria-label="After the storm"><span class="grab"></span>
        <div><h2>${head}</h2><p class="sub">${esc(st.name)}, ${st.depth}″ of rain. ${r.creekLoss ? `Creek lost ${r.creekLoss} ♥.` : "The creek held."}</p></div>
        <table class="af-tab"><tr><th colspan="3">Deepest water this storm</th><th></th><th>Total</th></tr>${rows}</table>
        ${me >= 0 ? `<div class="af-split"><b>Where the rain on your yard went</b>${budgetBar(r.yards[me].budget)}
          <div class="wb-key small"><i class="wb-soaked"></i>soaked in <i class="wb-piped"></i>piped to the street <i class="wb-nbr"></i>spilled next door</div></div>` : ""}
        <div class="af-btns"><button id="report2" class="ghost-s">Charts</button><button id="afterok" class="dark">${myTurn ? "Next round" : "Back to the block"}</button></div></div>`;
    }

    const coach = (s.teach || coachStep < COACH.length) && myTurn && !replaying && s.round === 1 && coachStep < COACH.length && !selCard
      ? `<div class="coach" role="dialog" aria-label="How to play">${COACH[coachStep]}<br><button id="coachnext">${coachStep < COACH.length - 1 ? "Next" : "Got it"}</button></div>` : "";
    el.innerHTML = `
      <div class="screen sn ${modelView ? "model" : ""} ${replaying ? "replaying" : ""} ${raining ? "raining" : ""}">
        ${sky}
        <div class="sn-boardwrap">
          <svg class="sn-board ${tall ? "tall" : ""}" viewBox="${B.viewBox}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="The block: ${n} yards, a street and the creek">${B.svg}</svg>
          <div class="sn-rain" style="opacity:0"></div>
          ${overlay}
          ${coach}
        </div>
        <div class="sn-rail">${standings}<div class="sn-soil">${tray}</div></div>
        ${after}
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
      const startAt = s.roundAt + (s.storm && !legacy ? REPLAY_MS + 3000 : 0);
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
    const lotTap = (i) => {
      if (canAct && needsTarget && affordable && selTargets.includes(i)) { const k = sel; sel = -1; act((st) => G.play(st, ctx.uid, k, i)); }
      else houseSheet(s, i, me, nm);
    };
    svg.querySelectorAll("[data-lot]").forEach((g) => {
      g.addEventListener("click", () => lotTap(+g.dataset.lot));
      g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); lotTap(+g.dataset.lot); } });
    });
    el.querySelectorAll("[data-guess]").forEach((b) => b.addEventListener("click", () => { sfx.tap(); act((st) => G.guess(st, ctx.uid, +b.dataset.guess)); }));
    el.querySelector("#coachnext")?.addEventListener("click", () => { coachStep++; if (coachStep >= COACH.length) localStorage.setItem("sn:coached", "1"); rerender(); });
    el.querySelector("#creek")?.addEventListener("click", () => creekHelp(s));
    svg.querySelector("[data-creekchip]")?.addEventListener("click", () => creekHelp(s));
    el.querySelector("#event")?.addEventListener("click", () => modal(`<h2>${ev.emoji} ${esc(ev.name)}</h2><p>${esc(ev.text)}</p><p class="muted small">Each round brings an event for that round's storm. The last round has none: it's the finale.</p>`));
    el.querySelector(".pv-more")?.addEventListener("toggle", (e) => { showNumbers = e.target.open; });
    el.querySelector("#report")?.addEventListener("click", () => openReport(s, me, nm));
    el.querySelector("#report2")?.addEventListener("click", () => openReport(s, me, nm));
    el.querySelector("#close")?.addEventListener("click", () => { sel = -1; rerender(); });
    el.querySelector("#replay")?.addEventListener("click", () => { replay.start = performance.now(); replay.done = false; rerender(); });
    el.querySelector("#skip")?.addEventListener("click", () => { replay.start = performance.now() - REPLAY_MS - replay.pre; });
    el.querySelector("#afterok")?.addEventListener("click", () => { replay.sheet = false; rerender(); });
    el.querySelector("#info")?.addEventListener("click", () => {
      const c = G.CARDS[selCard];
      modal(`<h2>${c.emoji} ${esc(c.name)}</h2><p>${esc(c.text)}</p><p class="learn">📘 ${esc(c.learn)}</p>
        ${selTargets.length && !needsTarget && selCard !== "forecast" ? previewHtml(s, me, previewMove(s, me, selCard, null), selCard) : ""}`, "Back");
    });
    el.querySelector("#unpick")?.addEventListener("click", () => act((st) => G.unpick(st, ctx.uid)));
    el.querySelector("#model")?.addEventListener("click", () => { modelView = !modelView; localStorage.setItem("sn:model", modelView ? "1" : "0"); rerender(); });
    el.querySelector("#inp")?.addEventListener("click", () => downloadInp(s));
    el.querySelector(".sn-more")?.addEventListener("toggle", (e) => { showMore = e.target.open; });
    el.querySelector(".sn-log")?.addEventListener("click", () => { showLog = !showLog; rerender(); });
    el.querySelector("#odds")?.addEventListener("click", () => { modal(`${!s.finished && s.event !== "none" ? `<h2>${ev.emoji} ${esc(ev.name)}</h2><p>${esc(ev.text)}</p>` : ""}<h2>⛈️ Storm odds</h2>
      <p class="muted">Each round stands for ${s.years} year${s.years > 1 ? "s" : ""}, and the last round for the next ${G.FINALE_YEARS}. The storm is the biggest one in that time.
      A T-year storm has a 1-in-T chance in any year, so over Y years the chance of at least that storm is 1 − (1 − 1/T)<sup>Y</sup>.</p>
      <table class="sn-odds">${odds.map((o) => `<tr><td>${G.storm(o.T).name}</td><td>${G.storm(o.T).depth}″</td><td>${(o.p * 100).toFixed(1)}%</td></tr>`).join("")}</table>
      <p class="muted small">2-hour rainfall depths, roughly NOAA Atlas 14 for the Philadelphia area.</p>
      ${s.history.length ? `<h3>So far</h3><p>${s.history.map((h) => `R${h.round}: ${h.T}-yr`).join(" · ")}</p>` : ""}
      ${s.teach && playing && !s.finished ? `<h3>🧑‍🏫 Teacher: choose the next storm</h3><div class="teach-row">${G.STORMS.map((x) => `<button class="${x.T === s.next ? "on" : ""}" data-teachT="${x.T}">${x.T}-yr</button>`).join("")}</div>
        <h3>…and this round's event</h3><div class="teach-row">${Object.entries(G.EVENTS).map(([k, x]) => `<button class="${k === s.event ? "on" : ""}" data-teachE="${k}">${x.emoji} ${esc(x.name)}</button>`).join("")}</div>` : ""}`);
      document.querySelectorAll("[data-teacht]").forEach((b) => b.addEventListener("click", () => { act((st) => G.setNext(st, ctx.uid, +b.dataset.teacht)); b.closest(".modal")?.remove(); }));
      document.querySelectorAll("[data-teache]").forEach((b) => b.addEventListener("click", () => { act((st) => G.setNext(st, ctx.uid, null, b.dataset.teache)); b.closest(".modal")?.remove(); }));
    });
    el.querySelector("#again")?.addEventListener("click", () => ctx.restart(G.rematchPlayers(s)));
    el.querySelector("#lobby")?.addEventListener("click", () => ctx.backToLobby());
  },
});

// ---------------------------------------------------------------- stale copies
// Browsers and the Pages CDN cache the game for a few minutes; check for a newer version and offer a reload.
async function checkVersion() {
  try {
    const r = await fetch(new URL("../shared/version.js", import.meta.url).href + "?t=" + Date.now(), { cache: "no-store" });
    const v = (await r.text()).match(/VERSION = "([^"]+)"/);
    if (v && v[1] !== VERSION && !document.querySelector(".sn-update")) {
      const b = document.createElement("button");
      b.className = "sn-update"; b.textContent = `New version ${v[1]} is ready. Tap to reload.`;
      b.onclick = () => location.reload();
      document.body.appendChild(b);
    }
  } catch (e) { /* offline: keep playing */ }
}
checkVersion(); setInterval(checkVersion, 5 * 60 * 1000);
