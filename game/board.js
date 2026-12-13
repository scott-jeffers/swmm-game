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
/** Pond ellipse radii at depth d (plan units), shared by the replay and the ghost ring. */
export function pondSize(l, d) {
  const p = pondOf(l), k = Math.min(1, Math.max(0, d) / G.DEPTH.max), f = 0.12 + 0.88 * Math.sqrt(k);
  return { rx: p.rx * f, ry: p.ry * 1.6 * f };
}
const pipePath = (L, l, i) => { const p = pondOf(l), inl = inletOf(L, l, i); return { p, inl, d: `M${p.cx + p.rx * 0.6} ${p.cy} L${inl.x} ${p.cy} L${inl.x} ${inl.y}` }; };
/** Where on the board a card does its work (plan units): {x, y} for player p, target t. */
export function spot(L, n, card, p, t) {
  const l = L.lots[p], h = houseOf(l), pd = pondOf(l);
  switch (card) {
    case "garden": case "drywell": case "cistern": case "regrade": return { x: pd.cx, y: pd.cy };
    case "pavers": return { x: h.x + h.w * 0.4, y: l.front === "bottom" ? h.y + h.h + 14 : h.y - 14 };
    case "drain": case "pump": { const inl = inletOf(L, l, p); return { x: inl.x, y: (pd.cy + inl.y) / 2 }; }
    case "berm": { const g = lineGeom(L, p, t); return { x: (g.x1 + g.x2) / 2, y: (g.y1 + g.y2) / 2 }; }
    case "leaves": { const inl = inletOf(L, L.lots[t], t); return { x: inl.x, y: (pondOf(L.lots[t]).cy + inl.y) / 2 }; }
    case "downspout": { const q = pondOf(L.lots[t]); return { x: q.cx, y: q.cy }; }
    case "city": case "greenst": { const st = streetFor(L, p); return { x: card === "city" ? LW * 0.5 : 30, y: st.y + st.h / 2 }; }
    default: return { x: h.x + h.w / 2, y: h.y + h.h / 2 };
  }
}
/** Plain words for what changed between two states, for the card preview label. */
export function changes(a, b, p) {
  const out = [], y = a.yards[p], z = b.yards[p];
  if (z.imperv !== y.imperv) out.push(`paved ${y.imperv}% → ${z.imperv}%`);
  if (z.store !== y.store) out.push(`holds +${Math.round((z.store / y.store - 1) * 100)}%`);
  if (z.seep !== y.seep) out.push(`soaks +${+(z.seep - y.seep).toFixed(1)} in/hr`);
  if (z.roofStore !== y.roofStore) out.push(`roof holds +${+(z.roofStore - y.roofStore).toFixed(1)}″`);
  if (z.drain !== y.drain) out.push(`pipe ${G.PIPE_SIZES[y.drain]}″ → ${G.PIPE_SIZES[z.drain]}″`);
  if (z.pumps !== y.pumps) out.push(`pump +0.3 cfs`);
  if (z.raise !== y.raise) out.push(`low spot filled ${z.raise} ft`);
  if (b.sewer !== a.sewer) out.push(`sewer ${G.SEWER_SIZES[a.sewer]}″ → ${G.SEWER_SIZES[b.sewer]}″`);
  (b.uphill || []).forEach((u, k) => { if (u !== a.uphill[k]) out.push(`uphill paved ${a.uphill[k]}% → ${u}%`); });
  Object.keys(b.crest).forEach((k) => { if (b.crest[k] !== a.crest[k]) out.push(`line ${a.crest[k]} → ${b.crest[k]} ft`); });
  b.yards.forEach((o, i) => { if (o.clogged && !a.yards[i].clogged) out.push("pipe 60% for a storm"); });
  if (z.roofTo !== y.roofTo && z.roofTo >= 0) out.push("roof + drive go next door");
  return out.slice(0, 3).join(" · ");
}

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
function barrel(P, x, y, c = "#4d8fd6", s = 1) {
  const [X, Y] = P(x, y);
  return `<ellipse cx="${X + 1}" cy="${Y}" rx="${4.4 * s}" ry="${2.2 * s}" fill="#0002"/><rect x="${X - 3.5 * s}" y="${Y - 9 * s}" width="${7 * s}" height="${9 * s}" rx="${1 * s}" fill="${c}"/>
    <rect x="${X - 3.5 * s}" y="${Y - 6 * s}" width="${7 * s}" height="${0.9 * s}" fill="#0002"/>
    <ellipse cx="${X}" cy="${Y - 9 * s}" rx="${3.5 * s}" ry="${1.7 * s}" fill="#9cc8f2"/>`;
}
/** Plants in a ring: the planted edge of a rain garden. */
function plantRing(P, cx, cy, rx, ry, n, seed) {
  const f = rng(seed), cols = ["#ff7aa8", "#ffd34d", "#b48cff", "#ff9a5a", "#ffffff", "#7fd0ff"];
  return Array.from({ length: n }, (_, k) => {
    const a = (k / n) * Math.PI * 2 + f() * 0.3, [X, Y] = P(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
    const tall = 5 + f() * 4;
    return `<g><line x1="${X}" y1="${Y}" x2="${X - 2}" y2="${Y - tall * 0.8}" class="stem"/><line x1="${X}" y1="${Y}" x2="${X + 2}" y2="${Y - tall * 0.7}" class="stem"/>
      <line x1="${X}" y1="${Y}" x2="${X}" y2="${Y - tall}" class="stem"/><circle cx="${X}" cy="${Y - tall - 0.8}" r="2.2" fill="${cols[k % cols.length]}"/></g>`;
  }).join("");
}
/** A small 3D box (pump house, cistern hatch). */
function box(P, x, y, w, d, hgt, top, side, front) {
  const a = (xx, yy, z) => pt(P(xx, yy, z));
  return `<polygon points="${a(x, y + d, 0)} ${a(x + w, y + d, 0)} ${a(x + w, y + d, hgt)} ${a(x, y + d, hgt)}" fill="${front}"/>
    <polygon points="${a(x + w, y + d, 0)} ${a(x + w, y, 0)} ${a(x + w, y, hgt)} ${a(x + w, y + d, hgt)}" fill="${side}"/>
    <polygon points="${a(x, y, hgt)} ${a(x + w, y, hgt)} ${a(x + w, y + d, hgt)} ${a(x, y + d, hgt)}" fill="${top}"/>`;
}
function house(P, h, y, i) {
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
    ${green ? [0.25, 0.5, 0.75].flatMap((u) => [[D, C], [C, B]].map(([a, b]) => {
      const e = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], q = P(e[0], e[1], z), m = [(q[0] * 2 + apex[0]) / 3, (q[1] * 2 + apex[1]) / 3];
      return `<circle cx="${m[0]}" cy="${m[1] - 1}" r="2.6" class="leaf lt"/><circle cx="${m[0] + 1.5}" cy="${m[1] - 2}" r="1.1" fill="#ffd34d"/>`;
    })).join("") : ""}
  </g>`;
}
function fence(P, g, lift, cls = "") {
  const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1), n = Math.max(2, Math.round(len / 14));
  const hgt = 5 + lift * 12;
  const pts = Array.from({ length: n + 1 }, (_, k) => [g.x1 + (g.x2 - g.x1) * k / n, g.y1 + (g.y2 - g.y1) * k / n]);
  const posts = pts.map(([x, y]) => { const a = P(x, y), b = P(x, y, hgt); return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" class="post"/>`; }).join("");
  const rail = (zz) => `<polyline points="${pts.map(([x, y]) => pt(P(x, y, zz))).join(" ")}" class="rail"/>`;
  const bank = (zz, cl, w) => `<polyline points="${pts.map(([x, y]) => pt(P(x, y, zz))).join(" ")}" class="${cl}" stroke-width="${w}"/>`;
  return `<g class="fence ${cls}">${lift > 0 ? bank(0, "bermbase", 8 + lift * 22) + bank(lift * 6, "bermline", 5 + lift * 14) : ""}${posts}${rail(hgt * 0.45)}${rail(hgt)}</g>`;
}

/**
 * The whole board. o = { s, me, L, nm, online, modelView, targetable(i), badges(y) }
 * Returns svg inner markup and its viewBox.
 */
export function board(o) {
  const { s, me, L, nm, online, modelView } = o;
  const n = s.order.length, ls = G.lines(n), segs = G.sewerLinks(n);
  const pr = projector(L, o.tall), P = pr.P;
  const coop = s.mode === "coop";
  // what was just built: grows in while picks are revealed (and in a card preview), then glows until the next reveal
  const reveals = (o.build || []).filter((x) => !x.swap && G.CARDS[x.card]);
  const fresh = o.preview && !o.preview.targets ? [{ p: o.preview.p, card: o.preview.card, target: o.preview.target, d: 0, grow: true }]
    : o.build ? reveals.map((x, k) => ({ ...x, d: k * 1.0 + 0.2, grow: true }))
    : (o.recent || []).filter((x) => !x.swap && !x.fizzle).map((x) => ({ ...x, d: 0, grow: false }));
  const F = (i, card, svg) => {
    const f = fresh.find((x) => x.p === i && x.card === card);
    if (!f) return svg;
    return f.grow ? `<g class="grow" style="animation-delay:${f.d.toFixed(1)}s">${svg}</g>` : `<g class="newbuild" style="--pc:${COLORS[i]}">${svg}</g>`;
  };
  // the same for things that aren't on the player's own lot (leaf piles, green streets, the city sewer)
  const FM = (pred, svg) => {
    const f = fresh.find(pred);
    if (!f) return svg;
    return f.grow ? `<g class="grow" style="animation-delay:${f.d.toFixed(1)}s">${svg}</g>` : `<g class="newbuild" style="--pc:${COLORS[f.p]}">${svg}</g>`;
  };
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
      const l = L.lots[i], gy = l.front === "bottom" ? st.y + 3 : st.y + st.h - 3;
      ground.push(`<rect data-gutter="${i}" data-gy="${gy}" x="${l.x + 4}" y="${gy}" width="${a.x - l.x - 4}" height="0" class="gutter" data-top="${l.front === "bottom" ? 1 : 0}" opacity="0"/>
        ${FM((x) => x.card === "city", `<line x1="${a.x}" y1="${sy}" x2="${to}" y2="${sy}" class="sewer ${s.sewer ? "big" : ""}" stroke-width="${sw}"/>`)}
        <line x1="${a.x}" y1="${sy}" x2="${to}" y2="${sy}" class="sewerflow" data-sewer="${m.id}" data-w="${sw}" stroke-width="${sw}" opacity="0"/>
        <line x1="${a.x}" y1="${sy}" x2="${to}" y2="${sy}" class="drops" data-sewerdrop="${m.id}" opacity="0"/>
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
    if (modelView) labels.push(`<text x="${up[0]}" y="${up[1] - 6}" class="sign">⬅ uphill · ${s.uphill ? s.uphill[k] : 50}% paved U${k}</text>`);
    // green street: street trees in the curb strip, one row per project
    const greens = Math.round((G.scene(s).upImperv - (s.uphill ? s.uphill[k] : G.scene(s).upImperv)) / 15);
    const gsFresh = (x) => x.card === "greenst" && G.streetOf(n, x.p) === k;
    if (greens) {
      const ty = st.y > 0 ? st.y - 6 : st.y + st.h + 1;
      ground.push(FM(gsFresh, `<rect x="6" y="${st.y > 0 ? st.y - 9 : st.y + st.h + 1}" width="${LW - 12}" height="8" rx="4" class="swale"/>`));
    }
    for (let g = 0; g < greens * 4; g++) {
      const tx = 16 + g * (LW - 30) / Math.max(1, greens * 4 - 1), ty = st.y > 0 ? st.y - 3.5 : st.y + st.h + 3.5;
      prop(tx, ty, FM(gsFresh, tree(P, tx, ty, 0.85, 0)));
    }
    // a parked car for scale
    const cx = 40 + 70 * k, cy = st.y + st.h * 0.3;
    const cp = P(cx, cy);
    prop(cx, cy, `<g class="car"><ellipse cx="${cp[0] + 2}" cy="${cp[1] + 2}" rx="10" ry="4" class="shadow"/>
      <polygon points="${pt(P(cx - 8, cy - 3, 0))} ${pt(P(cx + 8, cy - 3, 0))} ${pt(P(cx + 8, cy + 3, 0))} ${pt(P(cx + 8, cy + 3, 5))} ${pt(P(cx - 8, cy + 3, 5))} ${pt(P(cx - 8, cy - 3, 5))}" fill="${["#e86a5a", "#5aa0e8"][k % 2]}"/>
      <polygon points="${pt(P(cx - 4, cy - 3, 5))} ${pt(P(cx + 4, cy - 3, 5))} ${pt(P(cx + 4, cy + 3, 5))} ${pt(P(cx + 4, cy + 3, 9))} ${pt(P(cx - 4, cy + 3, 9))} ${pt(P(cx - 4, cy - 3, 9))}" fill="#dbeefd"/></g>`);
  });

  // ---- creek
  ground.push(`<rect x="${LW}" y="0" width="${CREEK_W}" height="${L.H}" class="bank"/>
    <rect x="${LW + 12}" y="0" width="10" height="${L.H}" class="creekwater" fill="#5bb7e8"/>
    <line x1="${LW + CREEK_W / 2}" y1="0" x2="${LW + CREEK_W / 2}" y2="${L.H}" class="creekflow" opacity="0"/>`);
  const rk = rng(7);
  for (let k = 0; k < 6; k++) {
    const y = 20 + k * (L.H - 40) / 5 + rk() * 10, x = LW + (k % 2 ? 6 : CREEK_W - 6);
    const q = P(x, y);
    prop(x, y, k % 3 === 0 ? `<ellipse cx="${q[0]}" cy="${q[1] - 2}" rx="4" ry="2.6" class="rock"/>`
      : `<g class="reeds">${[-2, 0, 2].map((d) => `<line x1="${q[0] + d}" y1="${q[1]}" x2="${q[0] + d * 1.6}" y2="${q[1] - 8 - Math.abs(d)}"/>`).join("")}</g>`);
  }
  const ct = o.tall ? P(LW - 44, 14) : P(LW + CREEK_W / 2, 6);
  const CK = o.tall ? 1.7 : 1.1;
  // phones in co-op already show the hearts under the board
  if (!(o.tall && s.mode === "coop")) labels.push(`<g transform="translate(${ct[0]} ${ct[1]}) scale(${CK}) translate(${-ct[0]} ${-ct[1]})"><g class="chip creek" data-creekchip role="button" tabindex="0" aria-label="Creek health: ${s.creek} of ${G.CREEK.start} hearts"><rect x="${ct[0] - 30}" y="${ct[1] - 30}" width="60" height="28" rx="9"/>
    <text x="${ct[0]}" y="${ct[1] - 17.5}"><tspan class="cr-l">Creek</tspan> <tspan class="cr-h">♥</tspan>${s.creek}</text>
    <rect x="${ct[0] - 22}" y="${ct[1] - 12}" width="44" height="5" rx="2.5" class="cg-bg"/>
    <rect data-cg data-w="44" x="${ct[0] - 22}" y="${ct[1] - 12}" width="0" height="5" rx="2.5" fill="#3b8fe0"/>
    <line x1="${ct[0] - 22 + 44 / 1.5}" x2="${ct[0] - 22 + 44 / 1.5}" y1="${ct[1] - 14}" y2="${ct[1] - 5}" class="cg-line"/></g></g>`);
  const cb = P(LW + CREEK_W / 2, L.H - 4);
  if (modelView) labels.push(`<text x="${cb[0] + 6}" y="${cb[1] + 4}" class="creeklbl"></text>`);
  const cs = P(LW + CREEK_W / 2, L.H * 0.45);
  labels.push(`<g class="scour" opacity="0"><rect x="${cs[0] - 4}" y="${cs[1] - 12}" width="74" height="16" rx="8"/><text x="${cs[0] + 33}" y="${cs[1] - 1}">⚠️ scouring</text></g>`);
  if (modelView) labels.push(`<text x="${P(LW + CREEK_W / 2, L.H / 2)[0] + 8}" y="${P(LW + CREEK_W / 2, L.H / 2)[1]}" class="mdl">O</text>`);

  // ---- lots
  s.order.forEach((uid, i) => {
    const l = L.lots[i], y = s.yards[i], h = houseOf(l), p = pondOf(l), inl = inletOf(L, l, i);
    const tg = o.targetable(i);
    const dw = Math.max(4, (h.w * 0.5) * (y.imperv / G.baseImperv(s)));
    const drY = l.front === "bottom" ? h.y + h.h : l.y, drH = l.front === "bottom" ? l.y + l.h - (h.y + h.h) : h.y - l.y;
    const pipe = pipePath(L, l, i).d;
    const roofX = h.x + h.w, roofY = l.front === "bottom" ? h.y : h.y + h.h;
    const roofRun = y.roofTo >= 0 ? "" : `M${roofX} ${roofY} Q${roofX + 6} ${(roofY + p.cy) / 2} ${p.cx - p.rx * 0.3} ${p.cy}`;
    const gd = o.ghost && o.ghost[i] != null ? pondSize(l, o.ghost[i]) : null;
    const pw = 1.5 + y.drain * 1.8, sc = Math.min(1.25, Math.sqrt(y.store));
    // what the cards built, drawn on the ground (plan units) under and over the low spot
    const b = y.built || {}, PX = p.rx * sc, PY = p.ry * sc * 1.6, under = [], over = [];
    const gx = Math.min(2, b.garden || 0), GR = { rx: Math.min(PX + 3 + 2 * gx, l.x + l.w - 3 - p.cx), ry: Math.min(PY + 3 + 1.5 * gx, p.cy - l.y - 3, l.y + l.h - 3 - p.cy) };
    const TK = { x: p.cx - PX * 0.2, y: (p.cy + h.y + h.h / 2) / 2 };   // the cistern sits between the house and the low spot
    if (b.cistern) under.push(F(i, "cistern", `<rect x="${TK.x - 20}" y="${TK.y - 10}" width="40" height="20" rx="4" class="tank"/>
      <rect x="${TK.x - 17}" y="${TK.y - 2}" width="34" height="9" rx="2" class="tankwater"/>
      ${[-12, -4, 4, 12].map((dx) => `<line x1="${TK.x + dx}" y1="${TK.y - 10}" x2="${TK.x + dx}" y2="${TK.y + 10}" class="tankrib"/>`).join("")}`));
    if (b.garden) under.push(F(i, "garden", `<ellipse cx="${p.cx}" cy="${p.cy}" rx="${GR.rx}" ry="${GR.ry}" class="mulch"/>`));
    if (b.regrade) under.push(F(i, "regrade", `<ellipse cx="${p.cx}" cy="${p.cy}" rx="${PX * 1.1}" ry="${PY * 1.1}" class="soil"/>`
      + [-6, 0, 6].map((dy) => `<line x1="${p.cx - PX}" y1="${p.cy + dy}" x2="${p.cx + PX}" y2="${p.cy + dy}" class="tread"/>`).join("")));
    if (b.pavers) {
      const x0 = h.x + h.w * 0.3, rows = Math.max(2, Math.round(drH / 4)), cols = Math.max(2, Math.round(dw / 5));
      under.push(F(i, "pavers", `<g class="paverbed"><rect x="${x0}" y="${drY}" width="${dw}" height="${drH}"/>${
        Array.from({ length: rows - 1 }, (_, r) => `<line x1="${x0}" x2="${x0 + dw}" y1="${drY + (r + 1) * drH / rows}" y2="${drY + (r + 1) * drH / rows}"/>`).join("")}${
        Array.from({ length: cols - 1 }, (_, c) => `<line y1="${drY}" y2="${drY + drH}" x1="${x0 + (c + 1) * dw / cols}" x2="${x0 + (c + 1) * dw / cols}"/>`).join("")}</g>`));
    }
    if (b.drywell) over.push(F(i, "drywell", `<circle cx="${p.cx}" cy="${p.cy}" r="${5 + b.drywell}" class="wellhole"/>`
      + Array.from({ length: 12 }, (_, k) => { const a = k / 12 * Math.PI * 2, r0 = 7.5 + b.drywell; return `<circle cx="${(p.cx + Math.cos(a) * r0).toFixed(1)}" cy="${(p.cy + Math.sin(a) * r0).toFixed(1)}" r="2" class="stone"/>`; }).join("")));
    ground.push(`<g class="sn-lot ${tg ? "tgt" : ""} ${i === me ? "mine" : ""} ${o.preview && o.preview.p === i ? "pv" : ""}" data-lot="${i}" tabindex="0" role="button" aria-label="${esc(nm(i))}'s house: ${(s.wet || [])[i] || 0} inches of water so far, $${Math.round(s.cash[i])}k budget left${tg ? ". Tap to target" : ""}">
      <rect x="${l.x + 1}" y="${l.y + 1}" width="${l.w - 2}" height="${l.h - 2}" rx="4" class="grass ${y.raise ? "raised" : ""}"/>
      <rect x="${l.x + 3}" y="${l.y + 3}" width="${l.w - 6}" height="${l.h - 6}" rx="3" class="lotline" style="stroke:${COLORS[i]}"/>
      <rect x="${h.x + h.w * 0.3}" y="${drY}" width="${dw}" height="${drH}" class="pave ${y.imperv < G.baseImperv(s) ? "pavers" : ""}"/>
      <rect x="${h.x - 4}" y="${h.y - 4}" width="${h.w + 8}" height="${h.h + 8}" rx="2" class="patio"/>
      ${under.join("")}
      <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx * sc}" ry="${p.ry * sc * 1.6}" class="dip ${b.garden ? "planted" : ""}"/>
      ${y.seep && !b.drywell && !b.garden ? `<ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx * sc * 0.35}" ry="${p.ry * sc * 0.55}" class="gravel"/>` : ""}
      ${over.join("")}
      ${F(i, "drain", `<path d="${pipe}" class="pipe ${y.drain ? "big" : ""} ${y.clogged ? "clog" : ""}" stroke-width="${pw}"/>`)}
      ${roofRun ? `<path d="${roofRun}" class="roofrun" data-roof="${i}" opacity="0"/>` : ""}
      <path d="${pipe}" class="pipeflow" data-pipeflow="${i}" data-w="${pw}" stroke-width="${pw}" opacity="0"/>
      <path d="${pipe}" class="drops" data-pipedrop="${i}" opacity="0"/>
      <ellipse data-pond="${i}" cx="${p.cx}" cy="${p.cy}" rx="0" ry="0" class="water" opacity="0"/>
      <ellipse data-ripple="${i}" cx="${p.cx}" cy="${p.cy}" rx="${p.rx * 0.5}" ry="${p.ry * 0.8}" class="ripple" opacity="0"/>
      ${gd ? `<ellipse cx="${p.cx}" cy="${p.cy}" rx="${gd.rx.toFixed(1)}" ry="${gd.ry.toFixed(1)}" class="ghostpond"/>` : ""}
      ${tg ? `<rect x="${l.x + 4}" y="${l.y + 4}" width="${l.w - 8}" height="${l.h - 8}" rx="4" class="tgtring"/>` : ""}
    </g>`);
    // house
    prop(h.x + h.w, h.y + h.h, F(i, "greenroof", house(P, h, y, i)));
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
    if (b.garden) prop(p.cx, p.cy + PY, F(i, "garden", plantRing(P, p.cx, p.cy, GR.rx, GR.ry, 12 + 6 * Math.min(3, b.garden), i * 31 + 5)));
    if (b.barrels) prop(h.x + h.w + 4, h.y + h.h + 4, F(i, "barrels", Array.from({ length: Math.min(3, b.barrels + 1) }, (_, k) =>
      barrel(P, h.x + h.w + 5, h.y + h.h - 2 - k * 8, "#4d8fd6", 1.5)).reverse().join("")));
    if (b.cistern) { const x0 = TK.x, y0 = TK.y; prop(x0, y0, F(i, "cistern", box(P, x0 - 5, y0 - 5, 10, 10, 4, "#a9b4bd", "#7e8a94", "#909ca6")
      + (() => { const q = P(x0, y0, 3); return `<line x1="${q[0]}" y1="${q[1]}" x2="${q[0]}" y2="${q[1] - 9}" class="vent"/><circle cx="${q[0]}" cy="${q[1] - 9}" r="1.6" fill="#7e8a94"/>`; })())); }
    if (b.pump) { const x0 = p.cx + PX * 0.7, y0 = (p.cy + inl.y) / 2; prop(x0, y0, F(i, "pump", box(P, x0 - 4, y0 - 3, 8, 6, 7, "#ffd34d", "#c7952a", "#e3ad3a")
      + (() => { const q = P(x0, y0, 7); return `<text x="${q[0]}" y="${q[1] - 1}" class="gi">⚡</text>`; })())); }
    if (y.clogged) {   // a leaf pile heaped on this yard's pipe, where it meets the street inlet
      const f = rng(i + 9), q = { x: inl.x, y: (inl.y * 2 + p.cy) / 3 };
      const pile = Array.from({ length: 34 }, (_, k) => {
        const a = f() * Math.PI * 2, r = f() * (1 - k / 40), [X, Y] = P(q.x + Math.cos(a) * r * 17, q.y + Math.sin(a) * r * 11, (1 - r) * 11);
        return `<ellipse cx="${X.toFixed(1)}" cy="${(Y - 1).toFixed(1)}" rx="4.6" ry="2.6" transform="rotate(${Math.round(f() * 60 - 30)} ${X.toFixed(1)} ${(Y - 1).toFixed(1)})" fill="${["#d9822b", "#b8551f", "#e6b13a", "#c96a2a"][Math.floor(f() * 4)]}"/>`;
      }).join("");
      const [SX, SY] = P(q.x, q.y);
      prop(q.x, q.y, FM((x) => x.card === "leaves" && x.target === i, `<ellipse cx="${SX + 2}" cy="${SY + 1}" rx="19" ry="7" class="shadow"/>${pile}`));
    }
    // depth readout over the pond
    const dp = P(p.cx, p.cy);
    depths.push(`<text data-depth="${i}" x="${dp[0]}" y="${dp[1] + 3}" class="depth"></text>`);
    // the yard ruler: water climbs it during the storm, and the red line is the last storm's high water = your score
    {
      const gx = p.cx - p.rx * 0.7, gy = p.cy - p.ry * 0.2, [GX, GY] = P(gx, gy), PPI = o.tall ? 2.2 : 1.9, H = 18 * PPI;
      const last = !o.replaying && s.storm && s.storm.yards && s.storm.yards[i];
      const tick = (inch, w, cls) => `<line x1="${GX - 3}" x2="${GX - 3 + w}" y1="${(GY - inch * PPI).toFixed(1)}" y2="${(GY - inch * PPI).toFixed(1)}" class="${cls}"/>`;
      prop(gx, gy, `<g class="gauge">
        <rect x="${GX - 3}" y="${GY - H - 2}" width="6" height="${H + 2}" rx="1.2" class="gpost"/>
        ${[3, 6, 12, 15, 18].map((k) => tick(k, k % 6 ? 2.5 : 4.5, "gtick")).join("")}
        ${tick(9, 9, "gspill")}
        <rect data-gauge="${i}" data-base="${GY}" data-ppi="${PPI}" x="${GX - 2}" y="${GY}" width="4" height="0" class="gfill"/>
        ${last && last.depth > 0.01 ? tick(Math.min(18, last.depth * 12), 10, "ghw") : ""}
        <ellipse cx="${GX}" cy="${GY}" rx="4" ry="1.6" fill="#0002"/></g>`);
    }
    const hill = G.hillOff(s, i);
    if (hill) { const q = P(l.x + 8, l.front === "bottom" ? l.y + 12 : l.y + l.h - 8); labels.push(`<text x="${q[0]}" y="${q[1]}" class="sign">⛰️ +${hill} ft</text>`); }
    // name chip floating over the house: who, and (compete) inches of water so far
    const turn = !s.finished && !s.picks[i];          // still picking this round
    const top = P(h.x + h.w / 2, h.y + h.h / 2, 44);
    const K = o.tall ? 2 : 1.15;                         // phones: bigger chips, details live in the house sheet
    const bd = modelView && !o.tall ? o.badges(y).filter(Boolean).join("  ") : "";
    const label = `${nm(i).replace(/^🤖 /, "")}${s.finished ? "" : turn ? " …" : " ✓"}`;
    // a name flag on a stake: the score lives in the buckets, so the flag just says whose yard it is
    const wch = K * Math.min(170, Math.max(40, 22 + label.length * 5.3, bd ? 16 + bd.length * 5.2 : 0));
    const ch = (bd ? 28 : 17) * K, cx0 = top[0] - wch / 2, cy0 = top[1] - ch;
    labels.push(`<g class="chip who ${turn ? "turn" : ""} ${i === me ? "me" : ""} ${online[uid] === false ? "off" : ""}" data-chip="${i}" style="font-size:${10 * K}px;--pc:${COLORS[i]}">
      <rect x="${cx0}" y="${cy0}" width="${wch}" height="${ch}" rx="${bd ? 7 : ch / 2}"/>
      <circle cx="${cx0 + 9 * K}" cy="${cy0 + 8.5 * K}" r="${4.6 * K}" fill="${COLORS[i]}"/>
      <text x="${cx0 + 16 * K}" y="${cy0 + 12 * K}" class="nm" style="font-size:${10 * K}px">${label}</text>
      ${bd ? `<text x="${cx0 + 8}" y="${cy0 + 23.5}" class="bdg">${esc(bd)}</text>` : ""}
      <line x1="${top[0]}" x2="${top[0]}" y1="${top[1]}" y2="${top[1] + 7 * K}" stroke="${COLORS[i]}" stroke-width="${1.6 * K}" class="stake"/>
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
    const fb = fresh.find((x) => x.card === "berm" && ((x.p === a && x.target === b) || (x.p === b && x.target === a)));
    const fsvg = fence(P, g, lift);
    prop((g.x1 + g.x2) / 2, (g.y1 + g.y2) / 2, !fb ? fsvg : fb.grow ? `<g class="grow" style="animation-delay:${fb.d.toFixed(1)}s">${fsvg}</g>` : `<g class="newbuild" style="--pc:${COLORS[fb.p]}">${fsvg}</g>`);
    ground.push(`<g data-flow="${a}-${b}" opacity="0"><g class="chevs">${[-18, -4, 10].map((x) => `<polyline points="${x - 7},-11 ${x + 4},0 ${x - 7},11" class="flow"/>`).join("")}</g></g>`);
    if (lift > 0 && modelView) { const q = P((g.x1 + g.x2) / 2, (g.y1 + g.y2) / 2, 6 + lift * 12); labels.push(`<text x="${q[0]}" y="${q[1] - 4}" class="berm">⛰️+${lift}′</text>`); }
    if (modelView) { const q = P((g.x1 + g.x2) / 2 + (g.dx ? 0 : 30), (g.y1 + g.y2) / 2 + (g.dx ? 40 : 0)); labels.push(`<text x="${q[0]}" y="${q[1]}" class="mdl mid">W${a}_${b} ${c.toFixed(2)}′</text>`); }
  });
  // ---- downspouts aimed next door: an arc through the air
  s.yards.forEach((y, i) => {
    if (y.roofTo < 0) return;
    const h = houseOf(L.lots[i]), p = pondOf(L.lots[y.roofTo]);
    const a = P(h.x + h.w / 2, h.y + h.h / 2, 26), b = P(p.cx, p.cy), m = [(a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 40];
    labels.push(`<path d="M${pt(a)} Q${pt(m)} ${pt(b)}" class="spout"/><path d="M${pt(a)} Q${pt(m)} ${pt(b)}" class="spoutwater" data-roof="${i}" opacity="0"/><text x="${m[0]}" y="${m[1] + 18}" class="spoutlbl">😈</text>`);
  });

  // ---- the card you're looking at, drawn where it works (the state passed in already has it applied)
  const fx = [];
  if (o.preview) {
    const { card, p: pp, target, text } = o.preview, c = G.CARDS[card], q = o.preview.targets ? (() => { const hh = houseOf(L.lots[pp]); return { x: hh.x + hh.w / 2, y: hh.y }; })() : spot(L, n, card, pp, target), sp = P(q.x, q.y);
    if (o.preview.targets) o.preview.targets.forEach((tt) => {
      const hh = houseOf(L.lots[pp]), a = P(hh.x + hh.w / 2, hh.y + hh.h / 2, 26), z = spot(L, n, card, pp, tt), e = P(z.x, z.y);
      const m = [(a[0] + e[0]) / 2, Math.min(a[1], e[1]) - 34];
      fx.push(`<path d="M${pt(a)} Q${pt(m)} ${pt(e)}" class="pv-arc"/>`);
    });
    fx.push(`<g class="pv-spot"><ellipse cx="${sp[0]}" cy="${sp[1]}" rx="22" ry="11" class="pv-ring"/>
      <g class="pv-tag" transform="translate(${sp[0]} ${sp[1]}) scale(${o.tall ? 1.8 : 1.15}) translate(${-sp[0]} ${-sp[1]})"><rect x="${sp[0] - 4 - (text.length * 2.9 + 14)}" y="${sp[1] - 40}" width="${text.length * 5.8 + 36}" height="20" rx="10"/>
      <text x="${sp[0] + 4}" y="${sp[1] - 26}">${c.emoji} ${esc(text)}</text></g></g>`);
  }
  // ---- picks flipping over: each one pops in where it works, one player after another; nasty cards fly over
  reveals.forEach((x, k) => {
    const c = G.CARDS[x.card], q = spot(L, n, x.card, x.p, x.target), sp = P(q.x, q.y), d = (k * 1.0).toFixed(1);
    if (c.kind === "foe") {
      const hh = houseOf(L.lots[x.p]), a = P(hh.x + hh.w / 2, hh.y + hh.h / 2, 26), m = [(a[0] + sp[0]) / 2, Math.min(a[1], sp[1]) - 40];
      fx.push(`<text class="fly" style="offset-path:path('M${pt(a)} Q${pt(m)} ${pt(sp)}');animation-delay:${d}s">${c.emoji}</text>`);
    }
    fx.push(`<g class="build ${x.fizzle ? "fizzle" : ""}" style="animation-delay:${(+d + (c.kind === "foe" ? 0.6 : 0)).toFixed(1)}s">
      <ellipse cx="${sp[0]}" cy="${sp[1]}" rx="18" ry="9" class="burst" stroke="${COLORS[x.p]}"/>
      <text x="${sp[0]}" y="${sp[1] - 14}" class="buildlbl">${c.emoji} ${esc(c.name)}${x.fizzle ? " ✗" : ""}</text></g>`);
  });

  props.sort((x, y) => x.d - y.d);
  return {
    viewBox: `0 0 ${pr.W.toFixed(0)} ${pr.H.toFixed(0)}`,
    svg: `${slab}<g class="ground" transform="${pr.matrix}">${ground.join("")}</g>${props.map((x) => x.svg).join("")}${labels.join("")}${depths.join("")}${fx.join("")}`,
  };
}
