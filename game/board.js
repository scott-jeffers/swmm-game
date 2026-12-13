// The block as a cozy isometric diorama. Everything that lies on the ground (lots, streets, ponds, pipes,
// the sewer, the creek, flow arrows) is drawn in plan coordinates inside one group with an isometric matrix,
// so the replay code can keep animating it in plan units. Things that stand up (houses, trees, fences,
// labels) are drawn outside that group at projected points and sorted back to front.
import { esc } from "../shared/room.js";
import * as G from "./logic.js";

export const COLORS = ["#f2a93b", "#e8638b", "#3fb27f", "#8f6fe0"];
export const VW = 400, CREEK_W = 34, LW = VW - CREEK_W;
const SLAB = 16, PAD = 10, TOP = 56;

export function layout(n) {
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
export function lineGeom(L, a, b) {
  const A = L.lots[a], B = L.lots[b];
  if (A.y === B.y) { const x = Math.max(A.x, B.x); return { x1: x, y1: A.y, x2: x, y2: A.y + A.h, dx: B.x > A.x ? 1 : -1, dy: 0 }; }
  const y = Math.max(A.y, B.y); return { x1: A.x, y1: y, x2: A.x + A.w, y2: y, dx: 0, dy: B.y > A.y ? 1 : -1 };
}
const streetFor = (L, i) => L.streets.find((st) => st.lots.includes(i));
export const pondOf = (l) => ({ cx: l.x + l.w * 0.62, cy: l.front === "bottom" ? l.y + l.h * 0.3 : l.y + l.h * 0.7, rx: l.w * 0.3, ry: l.h * 0.15 });
export const houseOf = (l) => {
  const w = l.w * 0.4, h = l.h * 0.24;
  return { x: l.x + l.w * 0.12, y: l.front === "bottom" ? l.y + l.h - h - 30 : l.y + 30, w, h };
};
export const inletOf = (L, l, i) => {
  const st = streetFor(L, i);
  return { x: l.x + l.w * 0.8, y: l.front === "bottom" ? st.y + 6 : st.y + st.h - 6 };
};
const sewerY = (st) => st.y + st.h / 2 + 6;

/** Projection: plan (x, y) and height z → screen, a tilted three-quarter view. Landscape: the street runs
 *  across the screen. Portrait (phones): the block is turned so the street runs down the screen and the board
 *  fills the width. Both are plain affine maps, so ground drawn in plan units just gets one matrix. */
const VIEWS = { wide: [1, 0.3, 0.5, 0.46], tall: [0.46, 0.6, 0.86, 0.34] };
export function projector(L, tall = false) {
  const [AX, AY, BX, BY] = VIEWS[tall ? "tall" : "wide"];
  const OX = BX * L.H + PAD, OY = TOP;
  const P = (x, y, z = 0) => [x * AX - y * BX + OX, x * AY + y * BY + OY - z];
  return { P, depth: (x, y) => x * AY + y * BY, OX, OY, W: AX * VW + BX * L.H + PAD * 2, H: AY * VW + BY * L.H + TOP + SLAB + PAD,
    matrix: `matrix(${AX} ${AY} ${-BX} ${BY} ${OX} ${OY})` };
}
const pt = (p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;

// small deterministic random, so trees stay put between renders
function rng(seed) { let x = seed * 9301 + 49297; return () => ((x = (x * 9301 + 49297) % 233280) / 233280); }

// ---------------------------------------------------------------- props (screen space)
function tree(P, x, y, s = 1, kind = 0) {
  const [X, Y] = P(x, y);
  const sh = `<ellipse cx="${X + 3 * s}" cy="${Y + 1}" rx="${9 * s}" ry="${4 * s}" class="shadow"/>`;
  if (kind === 2) {   // pine
    return sh + `<rect x="${X - 1.2 * s}" y="${Y - 6 * s}" width="${2.4 * s}" height="${6 * s}" class="trunk"/>
      <polygon points="${X},${Y - 30 * s} ${X - 8 * s},${Y - 6 * s} ${X + 8 * s},${Y - 6 * s}" class="pine"/>
      <polygon points="${X},${Y - 30 * s} ${X + 8 * s},${Y - 6 * s} ${X + 1 * s},${Y - 6 * s}" class="pine dk"/>`;
  }
  const c = kind === 1 ? "leaf2" : "leaf";
  return sh + `<rect x="${X - 1.5 * s}" y="${Y - 10 * s}" width="${3 * s}" height="${10 * s}" class="trunk"/>
    <circle cx="${X - 4 * s}" cy="${Y - 14 * s}" r="${6 * s}" class="${c} dk"/>
    <circle cx="${X + 4 * s}" cy="${Y - 15 * s}" r="${6.5 * s}" class="${c}"/>
    <circle cx="${X}" cy="${Y - 21 * s}" r="${7 * s}" class="${c} lt"/>`;
}
function bush(P, x, y, s = 1) {
  const [X, Y] = P(x, y);
  return `<ellipse cx="${X + 2}" cy="${Y + 1}" rx="${5 * s}" ry="${2.2 * s}" class="shadow"/>
    <circle cx="${X}" cy="${Y - 3.5 * s}" r="${4.2 * s}" class="leaf dk"/><circle cx="${X + 1.5 * s}" cy="${Y - 5 * s}" r="${2.6 * s}" class="leaf lt"/>`;
}
function flowers(P, x, y, r) {
  const f = rng(Math.round(x * 7 + y * 13)), cols = ["#ff7aa8", "#ffd34d", "#b48cff", "#ff9a5a", "#ffffff"];
  return Array.from({ length: 9 }, (_, k) => {
    const [X, Y] = P(x + (f() - 0.5) * r * 2, y + (f() - 0.5) * r);
    return `<line x1="${X}" y1="${Y}" x2="${X}" y2="${Y - 4}" class="stem"/><circle cx="${X}" cy="${Y - 4.5}" r="1.7" fill="${cols[k % 5]}"/>`;
  }).join("");
}
function barrel(P, x, y, c = "#4d8fd6") {
  const [X, Y] = P(x, y);
  return `<ellipse cx="${X}" cy="${Y}" rx="3.6" ry="1.8" fill="#0002"/><rect x="${X - 3.5}" y="${Y - 8}" width="7" height="8" fill="${c}"/>
    <ellipse cx="${X}" cy="${Y - 8}" rx="3.5" ry="1.7" fill="#9cc8f2"/>`;
}
function house(P, h, y, i, value) {
  const z = 16, A = [h.x, h.y], B = [h.x + h.w, h.y], C = [h.x + h.w, h.y + h.h], D = [h.x, h.y + h.h];
  const g = (q, zz = 0) => P(q[0], q[1], zz);
  const apex = P(h.x + h.w / 2, h.y + h.h / 2, z + 13);
  const green = y.roofN > 0.05;
  const roof = (a, b, cls) => `<polygon points="${pt(g(a, z))} ${pt(g(b, z))} ${pt(apex)}" class="roof ${cls} ${green ? "green" : ""}"/>`;
  const wall = (a, b, cls) => `<polygon points="${pt(g(a))} ${pt(g(b))} ${pt(g(b, z))} ${pt(g(a, z))}" class="wall ${cls}"/>`;
  // door on the side that faces the street
  const front = h.y + h.h / 2 > 0 && y !== null;
  const dm = P(h.x + h.w * 0.55, h.y + h.h, 0), dr = P(h.x + h.w * 0.55, h.y + h.h, 9);
  return `<g class="house3d">
    <ellipse cx="${(g(C)[0] + g(A)[0]) / 2 + 6}" cy="${(g(C)[1] + g(A)[1]) / 2 + 2}" rx="${h.w * 0.62}" ry="${h.w * 0.26}" class="shadow"/>
    ${wall(D, C, "l")}${wall(C, B, "r")}
    <polygon data-housewater="${i}" points="${pt(g(D))} ${pt(g(C))} ${pt(g(B))} ${pt(g(B, 6))} ${pt(g(C, 6))} ${pt(g(D, 6))}" fill="#4da3ff" opacity="0"/>
    ${front ? `<line x1="${dm[0]}" y1="${dm[1]}" x2="${dr[0]}" y2="${dr[1]}" class="door"/>` : ""}
    ${roof(A, B, "b")}${roof(D, A, "b")}${roof(C, B, "r")}${roof(D, C, "l")}
  </g>`;
}
function fence(P, g, lift, cls = "") {
  const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1), n = Math.max(2, Math.round(len / 14));
  const hgt = 5 + lift * 12;
  const pts = Array.from({ length: n + 1 }, (_, k) => [g.x1 + (g.x2 - g.x1) * k / n, g.y1 + (g.y2 - g.y1) * k / n]);
  const posts = pts.map(([x, y]) => { const a = P(x, y), b = P(x, y, hgt); return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" class="post"/>`; }).join("");
  const rail = (zz) => `<polyline points="${pts.map(([x, y]) => pt(P(x, y, zz))).join(" ")}" class="rail"/>`;
  return `<g class="fence ${cls}">${lift > 0 ? `<polyline points="${pts.map(([x, y]) => pt(P(x, y, 0))).join(" ")}" class="bermline" stroke-width="${3 + lift * 8}"/>` : ""}${posts}${rail(hgt * 0.45)}${rail(hgt)}</g>`;
}

/**
 * The whole board. o = { s, me, L, nm, online, modelView, targetable(i), badges(y) }
 * Returns svg inner markup and its viewBox.
 */
export function board(o) {
  const { s, me, L, nm, online, modelView } = o;
  const n = s.order.length, ls = G.lines(n), segs = G.sewerLinks(n);
  const pr = projector(L, o.tall), P = pr.P;
  // what the last storm cost each house (damage + bills), shown on its chip so the board tells the story
  const hit = (i) => { const y = s.storm && s.storm.yards && s.storm.yards[i]; const v = y ? y.damage + y.bill : 0;
    return v >= 0.1 ? ` <tspan class="hit">⛈−${v.toFixed(1)}</tspan>` : ""; };
  const ground = [], props = [], labels = [], depths = [];   // depth readouts go on top of everything
  const prop = (x, y, svg) => props.push({ d: pr.depth(x, y), svg });

  // ---- slab edges
  const c00 = P(0, 0), cW0 = P(VW, 0), cWH = P(VW, L.H), c0H = P(0, L.H);
  const down = (p) => [p[0], p[1] + SLAB];
  const slab = `<polygon points="${pt(c0H)} ${pt(cWH)} ${pt(down(cWH))} ${pt(down(c0H))}" class="slab l"/>
    <polygon points="${pt(cWH)} ${pt(cW0)} ${pt(down(cW0))} ${pt(down(cWH))}" class="slab r"/>
    <polyline points="${pt(down(c0H))} ${pt(down(cWH))} ${pt(down(cW0))}" class="slabedge"/>`;
  ground.push(`<rect x="0" y="0" width="${VW}" height="${L.H}" class="base"/>`);

  // ---- streets and the sewer under them
  L.streets.forEach((st, k) => {
    const sy = sewerY(st), inlets = st.lots.map((i) => inletOf(L, L.lots[i], i));
    ground.push(`<rect x="0" y="${st.y}" width="${LW}" height="${st.h}" class="street"/>
      <rect x="0" y="${st.y}" width="${LW}" height="3" class="curb"/><rect x="0" y="${st.y + st.h - 3}" width="${LW}" height="3" class="curb"/>
      <line x1="0" y1="${st.y + st.h / 2 - 6}" x2="${LW}" y2="${st.y + st.h / 2 - 6}" class="lane"/>
      <line x1="2" y1="${sy}" x2="${inlets[0].x}" y2="${sy}" class="sewer up" stroke-width="3"/>`);
    st.lots.forEach((i, j) => {
      const a = inlets[j], to = j < st.lots.length - 1 ? inlets[j + 1].x : LW + CREEK_W / 2;
      const m = segs.find((x) => x.id === `M${i}`), sw = 3 + (G.sewerSize(s, m) - 12) / 4;
      ground.push(`<line x1="${a.x}" y1="${sy}" x2="${to}" y2="${sy}" class="sewer" stroke-width="${sw}"/>
        <line x1="${a.x}" y1="${sy}" x2="${to}" y2="${sy}" class="sewerflow" data-sewer="${m.id}" stroke-width="${sw}" opacity="0.25"/>
        <line x1="${a.x}" y1="${a.y}" x2="${a.x}" y2="${sy}" class="riser"/>
        <rect x="${a.x - 6}" y="${a.y - 3}" width="12" height="6" class="grate"/>
        <ellipse data-street="${i}" cx="${a.x}" cy="${a.y}" rx="8" ry="3" class="streetwater" opacity="0"/>`);
      if (modelView) {
        const q = P((a.x + to) / 2, sy);
        labels.push(`<text x="${q[0]}" y="${q[1] + 10}" class="mdl mid num" data-sewerlbl="${m.id}">${m.id} ${G.sewerSize(s, m)}″</text>`);
        const ji = P(a.x, a.y);
        labels.push(`<text x="${ji[0] - 8}" y="${ji[1] - 4}" class="mdl end num" data-inletlbl="${i}">J${i}</text>`);
      }
    });
    const up = P(6, st.y + st.h / 2);
    labels.push(`<text x="${up[0]}" y="${up[1] - 6}" class="sign">⬅ uphill${modelView ? ` U${k}` : ""}</text>`);
    // a parked car for scale
    const cx = 40 + 70 * k, cy = st.y + st.h * 0.3;
    const cp = P(cx, cy);
    prop(cx, cy, `<g class="car"><ellipse cx="${cp[0] + 2}" cy="${cp[1] + 2}" rx="10" ry="4" class="shadow"/>
      <polygon points="${pt(P(cx - 8, cy - 3, 0))} ${pt(P(cx + 8, cy - 3, 0))} ${pt(P(cx + 8, cy + 3, 0))} ${pt(P(cx + 8, cy + 3, 5))} ${pt(P(cx - 8, cy + 3, 5))} ${pt(P(cx - 8, cy - 3, 5))}" fill="${["#e86a5a", "#5aa0e8"][k % 2]}"/>
      <polygon points="${pt(P(cx - 4, cy - 3, 5))} ${pt(P(cx + 4, cy - 3, 5))} ${pt(P(cx + 4, cy + 3, 5))} ${pt(P(cx + 4, cy + 3, 9))} ${pt(P(cx - 4, cy + 3, 9))} ${pt(P(cx - 4, cy - 3, 9))}" fill="#dbeefd"/></g>`);
  });

  // ---- creek
  ground.push(`<rect x="${LW}" y="0" width="${CREEK_W}" height="${L.H}" class="bank"/>
    <rect x="${LW + 12}" y="0" width="10" height="${L.H}" class="creekwater" fill="#5bb7e8"/>`);
  const rk = rng(7);
  for (let k = 0; k < 6; k++) {
    const y = 20 + k * (L.H - 40) / 5 + rk() * 10, x = LW + (k % 2 ? 6 : CREEK_W - 6);
    const q = P(x, y);
    prop(x, y, k % 3 === 0 ? `<ellipse cx="${q[0]}" cy="${q[1] - 2}" rx="4" ry="2.6" class="rock"/>`
      : `<g class="reeds">${[-2, 0, 2].map((d) => `<line x1="${q[0] + d}" y1="${q[1]}" x2="${q[0] + d * 1.6}" y2="${q[1] - 8 - Math.abs(d)}"/>`).join("")}</g>`);
  }
  const ct = P(LW + CREEK_W / 2, 6);
  labels.push(`<g class="chip creek"><rect x="${ct[0] - 26}" y="${ct[1] - 26}" width="52" height="24" rx="4"/>
    <text x="${ct[0]}" y="${ct[1] - 15}">🏞️ creek</text><text x="${ct[0]}" y="${ct[1] - 5}" class="hp">${"♥".repeat(Math.ceil(s.creek / 2)) || "—"}</text></g>`);
  const cb = P(LW + CREEK_W / 2, L.H - 4);
  labels.push(`<text x="${cb[0] + 6}" y="${cb[1] + 4}" class="creeklbl"></text>`);
  if (modelView) labels.push(`<text x="${P(LW + CREEK_W / 2, L.H / 2)[0] + 8}" y="${P(LW + CREEK_W / 2, L.H / 2)[1]}" class="mdl">O</text>`);

  // ---- lots
  s.order.forEach((uid, i) => {
    const l = L.lots[i], y = s.yards[i], h = houseOf(l), p = pondOf(l), inl = inletOf(L, l, i);
    const tg = o.targetable(i);
    const dw = Math.max(4, (h.w * 0.5) * (y.imperv / 45));
    const drY = l.front === "bottom" ? h.y + h.h : l.y, drH = l.front === "bottom" ? l.y + l.h - (h.y + h.h) : h.y - l.y;
    const pipe = `M${p.cx + p.rx * 0.6} ${p.cy} L${inl.x} ${p.cy} L${inl.x} ${inl.y}`;
    const pw = 1.5 + y.drain * 1.1, sc = Math.min(1.25, Math.sqrt(y.store));
    ground.push(`<g class="sn-lot ${tg ? "tgt" : ""} ${i === me ? "mine" : ""}" data-lot="${i}">
      <rect x="${l.x + 1}" y="${l.y + 1}" width="${l.w - 2}" height="${l.h - 2}" rx="4" class="grass ${y.raise ? "raised" : ""}"/>
      <rect x="${l.x + 3}" y="${l.y + 3}" width="${l.w - 6}" height="${l.h - 6}" rx="3" class="lotline" style="stroke:${COLORS[i]}"/>
      <rect x="${h.x + h.w * 0.3}" y="${drY}" width="${dw}" height="${drH}" class="pave ${y.imperv < 45 ? "pavers" : ""}"/>
      <rect x="${h.x - 4}" y="${h.y - 4}" width="${h.w + 8}" height="${h.h + 8}" rx="2" class="patio"/>
      <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx * sc}" ry="${p.ry * sc * 1.6}" class="dip"/>
      ${y.seep ? `<ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx * sc * 0.35}" ry="${p.ry * sc * 0.55}" class="gravel"/>` : ""}
      <path d="${pipe}" class="pipe ${y.clogged ? "clog" : ""}" stroke-width="${pw}"/>
      <path d="${pipe}" class="pipeflow" data-pipeflow="${i}" stroke-width="${pw}" opacity="0"/>
      <ellipse data-pond="${i}" cx="${p.cx}" cy="${p.cy}" rx="0" ry="0" class="water" opacity="0"/>
      ${tg ? `<rect x="${l.x + 4}" y="${l.y + 4}" width="${l.w - 8}" height="${l.h - 8}" rx="4" class="tgtring"/>` : ""}
    </g>`);
    // house
    prop(h.x + h.w, h.y + h.h, house(P, h, y, i, s.value[i]));
    // trees and bushes in the open corners of the lot
    const r = rng(i + 3), spots = [];
    for (let k = 0; k < 14 && spots.length < 5; k++) {
      const x = l.x + 10 + r() * (l.w - 20), yy = l.y + 10 + r() * (l.h - 20);
      const nearPond = ((x - p.cx) / (p.rx + 10)) ** 2 + ((yy - p.cy) / (p.ry * 1.6 + 10)) ** 2 < 1;
      const nearHouse = x > h.x - 12 && x < h.x + h.w + 12 && yy > h.y - 14 && yy < h.y + h.h + 14;
      const nearDrive = x > h.x + h.w * 0.3 - 6 && x < h.x + h.w * 0.3 + dw + 6 && yy > Math.min(drY, drY + drH) - 4 && yy < drY + drH + 4;
      const nearPipe = Math.abs(x - inl.x) < 8 || Math.abs(yy - p.cy) < 6 && x > p.cx;
      if (!nearPond && !nearHouse && !nearDrive && !nearPipe && spots.every(([a, b]) => Math.hypot(a - x, b - yy) > 22)) spots.push([x, yy]);
    }
    spots.forEach(([x, yy], k) => prop(x, yy, k < 2 ? tree(P, x, yy, 0.9 + r() * 0.3, (i + k) % 3) : bush(P, x, yy, 1 + r() * 0.4)));
    // what the cards built
    const gardens = Math.min(4, Math.round((45 - y.imperv) / 10));
    if (gardens > 0) prop(p.cx - p.rx * 0.9, p.cy + p.ry, flowers(P, p.cx - p.rx * 0.9, p.cy + p.ry * 1.2, 6 + gardens * 3));
    if (y.roofStore > 0.06 && y.roofN < 0.05) prop(h.x + h.w + 3, h.y + h.h + 3, barrel(P, h.x + h.w + 4, h.y + h.h + 2));
    if (y.store > 1) prop(p.cx + p.rx, p.cy - p.ry, barrel(P, p.cx + p.rx * 0.9, p.cy - p.ry * 1.2, "#8a7f72"));
    if (y.pumps) { const q = P(p.cx + p.rx * 0.6, p.cy); labels.push(`<text x="${q[0]}" y="${q[1] - 3}" class="gi">⚡</text>`); }
    if (y.clogged) { const q = P(inl.x, inl.y); labels.push(`<text x="${q[0]}" y="${q[1] - 2}" class="gi">🍂</text>`); }
    // depth readout over the pond
    const dp = P(p.cx, p.cy);
    depths.push(`<text data-depth="${i}" x="${dp[0]}" y="${dp[1] + 3}" class="depth"></text>`);
    // name chip floating over the house: who, home value, savings, what they've built
    const turn = !s.finished && !s.picks[i];          // still picking this round
    const top = P(h.x + h.w / 2, h.y + h.h / 2, 44);
    const bd = o.badges(y).filter(Boolean).join("  ");
    const label = `${s.finished ? "" : turn ? "🤔 " : "✓ "}${nm(i)}`;
    const wch = Math.min(170, Math.max(84, 16 + label.length * 5.8 + 50 + (hit(i) ? 34 : 0), bd ? 16 + bd.length * 5.2 : 0));
    const ch = bd ? 28 : 17, cx0 = top[0] - wch / 2, cy0 = top[1] - ch;
    labels.push(`<g class="chip who ${turn ? "turn" : ""} ${online[uid] === false ? "off" : ""}">
      <rect x="${cx0}" y="${cy0}" width="${wch}" height="${ch}" rx="5"/>
      <rect x="${cx0}" y="${cy0 + 3}" width="3.5" height="${ch - 6}" rx="1.5" fill="${COLORS[i]}"/>
      <text x="${cx0 + 8}" y="${cy0 + 12}" class="nm">${label} <tspan class="val">🏠${Math.round(s.value[i])}</tspan> <tspan class="cash">💵${Math.round(s.cash[i])}</tspan>${hit(i)}</text>
      ${bd ? `<text x="${cx0 + 8}" y="${cy0 + 23.5}" class="bdg">${esc(bd)}</text>` : ""}
      <polygon points="${top[0] - 4},${top[1]} ${top[0] + 4},${top[1]} ${top[0]},${top[1] + 4}" class="tail"/>
    </g>`);
    if (modelView) {
      const m = (x, yy, t, cls = "", attr = "") => { const q = P(x, yy); labels.push(`<text x="${q[0]}" y="${q[1]}" class="mdl ${cls}" ${attr}>${t}</text>`); };
      m(h.x + h.w + 6, h.y, `R${i}${y.roofTo >= 0 ? `→Y${y.roofTo}` : ""}`);
      m(h.x + h.w * 0.3 + dw + 4, l.front === "bottom" ? h.y + h.h + 16 : h.y - 10, `L${i} ${y.imperv}% imp`);
      m(p.cx, p.cy - p.ry * 1.7, `Y${i} storage`, "mid");
      m(inl.x + 4, (p.cy + inl.y) / 2, `D${i} ${G.PIPE_SIZES[y.drain]}″`);
      m(inl.x + 4, (p.cy + inl.y) / 2 + 12, "", "num", `data-pipelbl="${i}"`);
    }
  });

  // ---- property lines: fences, taller with berms; flow arrows lie on the ground
  ls.forEach(([a, b]) => {
    const g = lineGeom(L, a, b), c = s.crest[G.lineKey(a, b)];
    const lift = Math.round((c - G.LINE_CREST) * 10) / 10;
    prop((g.x1 + g.x2) / 2, (g.y1 + g.y2) / 2, fence(P, g, lift));
    ground.push(`<g data-flow="${a}-${b}" opacity="0"><polygon points="-14,-10 14,0 -14,10" class="flow"/></g>`);
    if (lift > 0) { const q = P((g.x1 + g.x2) / 2, (g.y1 + g.y2) / 2, 6 + lift * 12); labels.push(`<text x="${q[0]}" y="${q[1] - 4}" class="berm">⛰️+${lift}′</text>`); }
    if (modelView) { const q = P((g.x1 + g.x2) / 2 + (g.dx ? 0 : 30), (g.y1 + g.y2) / 2 + (g.dx ? 40 : 0)); labels.push(`<text x="${q[0]}" y="${q[1]}" class="mdl mid">W${a}_${b} ${c.toFixed(2)}′</text>`); }
  });
  // ---- downspouts aimed next door: an arc through the air
  s.yards.forEach((y, i) => {
    if (y.roofTo < 0) return;
    const h = houseOf(L.lots[i]), p = pondOf(L.lots[y.roofTo]);
    const a = P(h.x + h.w / 2, h.y + h.h / 2, 26), b = P(p.cx, p.cy), m = [(a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 40];
    labels.push(`<path d="M${pt(a)} Q${pt(m)} ${pt(b)}" class="spout"/><text x="${m[0]}" y="${m[1] + 18}" class="spoutlbl">😈</text>`);
  });

  props.sort((x, y) => x.d - y.d);
  return {
    viewBox: `0 0 ${pr.W.toFixed(0)} ${pr.H.toFixed(0)}`,
    svg: `${slab}<g class="ground" transform="${pr.matrix}">${ground.join("")}</g>${props.map((x) => x.svg).join("")}${labels.join("")}${depths.join("")}`,
  };
}
