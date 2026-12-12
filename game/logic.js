// Pure rules for Storm Neighbors + computer players. No DOM, no Firebase.
//
// Each player owns a yard on one block. A yard is a small EPA SWMM model:
//   roof  R<i>  (subcatchment, 100% impervious) ──► yard pond Y<i> (storage node)
//   lot   L<i>  (subcatchment)                    ──► yard pond Y<i>
//   yard drain D<i> (conduit)  Y<i> ──► street inlet S ──► sewer MAIN ──► creek O
//   property lines W<i>_<j> (weirs, both ways) between neighbouring yards
// Cards change those parameters. After everyone has played, a storm is rolled by return period
// and the real SWMM engine routes it. Water in your yard costs you home value.

// ---------------------------------------------------------------- constants
export const START_VALUE = 30;
export const HAND = 3;
export const PIPE_SIZES = [6, 8, 10, 12, 15];          // yard drain, inches
export const SEWER_SIZES = [12, 15, 18, 21, 24];       // street sewer, inches
const ROOF_AC = 0.08, LOT_AC = 0.32;                   // a 0.4 ac suburban lot
const BASE_INV = 100, STREET_INV = 95, OUT_INV = 92;
const LINE_CREST = 0.9;                                // property line grade above a yard, ft
export const DEPTH = { soggy: 0.3, flooded: 0.7, house: 1.2, max: 1.8 };

/** Neighbours by player count: which yards share a property line. */
export function lines(n) {
  if (n === 2) return [[0, 1]];
  if (n === 3) return [[0, 1], [1, 2]];
  return [[0, 1], [2, 3], [0, 2], [1, 3]];
}
export const lineKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
export function neighbours(n, i) {
  return lines(n).filter(([a, b]) => a === i || b === i).map(([a, b]) => (a === i ? b : a));
}

// ---------------------------------------------------------------- storms
// 2-hour design storms, depths in inches — roughly NOAA Atlas 14 for the Philadelphia area.
export const STORMS = [
  { T: 1, depth: 1.4, name: "Summer shower" },
  { T: 2, depth: 1.7, name: "2-year storm" },
  { T: 5, depth: 2.1, name: "5-year storm" },
  { T: 10, depth: 2.45, name: "10-year storm" },
  { T: 25, depth: 2.9, name: "25-year storm" },
  { T: 50, depth: 3.3, name: "50-year storm" },
  { T: 100, depth: 3.7, name: "100-year storm" },
];
export const storm = (T) => STORMS.find((s) => s.T === T) || STORMS[0];

/**
 * Each round stands for `years` years; the storm is the biggest one in that window.
 * P(biggest ≥ T-year) = 1 − (1 − 1/T)^years.  Returns [{T, p}] for each bin.
 */
export function stormOdds(years) {
  const atLeast = (T) => (T <= 1 ? 1 : 1 - Math.pow(1 - 1 / T, years));
  return STORMS.map((s, i) => {
    const next = STORMS[i + 1];
    return { T: s.T, p: atLeast(s.T) - (next ? atLeast(next.T) : 0) };
  });
}
export function rollStorm(years, rng = Math.random) {
  let r = rng();
  for (const o of stormOdds(years)) { if ((r -= o.p) < 0) return o.T; }
  return 1;
}

/** 5-minute rainfall intensities (in/hr) for a 2-hour storm peaking a third of the way in. */
export function hyetograph(depth) {
  const n = 24, peak = 8;
  const w = Array.from({ length: n }, (_, k) => 1 / Math.pow(Math.abs(k - peak) + 1, 1.1));
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => +((x / sum) * depth * 12).toFixed(3));
}

// ---------------------------------------------------------------- cards
// kind: self = your yard, line = a property line you share, foe = a neighbour, block = the street
export const CARDS = {
  garden:   { emoji: "🌱", name: "Rain garden", kind: "self", w: 3, text: "Pave less, soak more: lot impervious −10% and a bigger dip to hold water." },
  drain:    { emoji: "🔧", name: "Bigger yard drain", kind: "self", w: 3, text: "Upsize your drain to the street one size (6″ → 8″ → 10″ → 12″ → 15″)." },
  pavers:   { emoji: "🧱", name: "Permeable pavers", kind: "self", w: 3, text: "Swap the driveway: lot impervious −15%." },
  barrels:  { emoji: "🛢️", name: "Rain barrels", kind: "self", w: 3, text: "Your roof holds +0.25″ before it runs off." },
  berm:     { emoji: "⛰️", name: "Berm", kind: "line", w: 3, text: "Raise a property line you share by 0.5 ft. Keeps water on both sides of it." },
  regrade:  { emoji: "🚜", name: "Regrade", kind: "self", w: 2, text: "Fill your yard 0.5 ft. Your water runs off faster — maybe onto the neighbours." },
  pump:     { emoji: "⚡", name: "Sump pump", kind: "self", w: 2, text: "Pump 0.3 cfs from your yard to the street once it ponds." },
  drywell:  { emoji: "🕳️", name: "Dry well", kind: "self", w: 2, text: "Your yard pond soaks 1.5 in/hr into the ground." },
  leaves:   { emoji: "🍂", name: "Leaf pile", kind: "foe", w: 2, text: "Rake your leaves onto a neighbour's drain. It runs at half size next storm." },
  downspout:{ emoji: "😈", name: "Aim the downspouts", kind: "foe", w: 2, text: "Point your roof leaders at a neighbour. Your roof now drains to their yard." },
  forecast: { emoji: "📻", name: "Weather radio", kind: "self", w: 2, text: "See the next storm before it hits, so you know what to brace for." },
  cistern:  { emoji: "🏺", name: "Underground cistern", kind: "self", w: 1, text: "Your yard holds a lot more water (+80% storage)." },
  greenroof:{ emoji: "🌿", name: "Green roof", kind: "self", w: 1, text: "Your roof holds +1″ and drains slower." },
  city:     { emoji: "🏛️", name: "Petition the city", kind: "block", w: 1, text: "Upsize the street sewer for the whole block." },
  code:     { emoji: "📋", name: "Code enforcement", kind: "self", w: 1, text: "Undo every neighbour's downspout aimed at you and clear your drain." },
};

function drawCard(rng = Math.random) {
  const ids = Object.keys(CARDS);
  let r = rng() * ids.reduce((a, id) => a + CARDS[id].w, 0);
  for (const id of ids) { if ((r -= CARDS[id].w) < 0) return id; }
  return ids[0];
}

// ---------------------------------------------------------------- state
export function newYard() {
  return { raise: 0, imperv: 45, roofStore: 0.05, roofN: 0.012, drain: 0, store: 1, pumps: 0, seep: 0, roofTo: -1, clogged: false };
}

/**
 * players: [{uid, name}] (2–4). options: { rounds, years, mode: "compete" | "coop" }
 */
export function newState(players, options = {}, rng = Math.random) {
  const ps = players.slice(0, 4);
  const order = ps.map((p) => p.uid);
  const n = order.length;
  const years = +options.years || 5;
  const s = {
    order,
    names: Object.fromEntries(ps.map((p) => [p.uid, p.name])),
    mode: options.mode === "coop" ? "coop" : "compete",
    rounds: +options.rounds || 8,
    years,
    round: 1, turn: 0, n: 0,
    yards: order.map(() => newYard()),
    crest: Object.fromEntries(lines(n).map(([a, b]) => [lineKey(a, b), LINE_CREST])),
    sewer: 0,
    value: order.map(() => START_VALUE),
    hands: order.map(() => Array.from({ length: HAND }, () => drawCard(rng))),
    next: rollStorm(years, rng),
    peek: order.map(() => false),
    history: [],
    last: null,          // last card played {n, p, card, target}
    storm: null,         // last storm result
    log: [],
    finished: false,
  };
  return s;
}

/** Firebase drops empty arrays and nulls; put them back. */
export function normalize(s) {
  const n = s.order.length;
  s.names = s.names || {};
  s.yards = (s.yards || []).map((y) => ({ ...newYard(), ...y }));
  s.crest = s.crest || {};
  for (const [a, b] of lines(n)) if (s.crest[lineKey(a, b)] == null) s.crest[lineKey(a, b)] = LINE_CREST;
  s.sewer = s.sewer || 0;
  s.value = s.value || s.order.map(() => START_VALUE);
  s.hands = s.order.map((_, i) => ((s.hands && s.hands[i]) || []).filter(Boolean));
  s.peek = s.order.map((_, i) => !!(s.peek && s.peek[i]));
  s.history = s.history || [];
  s.log = s.log || [];
  s.last = s.last || null;
  s.storm = s.storm || null;
  s.turn = s.turn || 0;
  s.n = s.n || 0;
  s.finished = !!s.finished;
  return s;
}

// ---------------------------------------------------------------- playing cards
/** Targets a card can take for player p: [] = not playable, [null] = no target needed. */
export function targets(s, p, card) {
  const y = s.yards[p], n = s.order.length, c = CARDS[card];
  if (!c) return [];
  switch (card) {
    case "garden": return y.imperv > 5 || y.store < 1.6 ? [null] : [];
    case "pavers": return y.imperv > 5 ? [null] : [];
    case "drain": return y.drain < PIPE_SIZES.length - 1 ? [null] : [];
    case "barrels": return y.roofStore < 1.0 ? [null] : [];
    case "regrade": return y.raise < 1 ? [null] : [];
    case "pump": return y.pumps < 3 ? [null] : [];
    case "drywell": return y.seep < 4.5 ? [null] : [];
    case "cistern": return y.store < 3 ? [null] : [];
    case "greenroof": return y.roofStore < 1.5 ? [null] : [];
    case "city": return s.sewer < SEWER_SIZES.length - 1 ? [null] : [];
    case "forecast": return [null];
    case "code": return s.yards.some((o) => o.roofTo === p) || y.clogged ? [null] : [];
    case "berm": return neighbours(n, p).filter((q) => s.crest[lineKey(p, q)] < 1.9);
    case "leaves": return neighbours(n, p).filter((q) => !s.yards[q].clogged);
    case "downspout": return neighbours(n, p).filter((q) => y.roofTo !== q);
  }
  return [];
}

const pName = (s, i) => s.names[s.order[i]] || "?";

function apply(s, p, card, t) {
  const y = s.yards[p];
  switch (card) {
    case "garden": y.imperv = Math.max(5, y.imperv - 10); y.store = Math.min(1.6, +(y.store + 0.15).toFixed(2)); break;
    case "pavers": y.imperv = Math.max(5, y.imperv - 15); break;
    case "drain": y.drain++; break;
    case "barrels": y.roofStore = Math.min(1.0, +(y.roofStore + 0.25).toFixed(2)); break;
    case "regrade": y.raise = +(y.raise + 0.5).toFixed(2); break;
    case "pump": y.pumps++; break;
    case "drywell": y.seep = +(y.seep + 1.5).toFixed(2); break;
    case "cistern": y.store = +(y.store + 0.8).toFixed(2); break;
    case "greenroof": y.roofStore = +(y.roofStore + 1).toFixed(2); y.roofN = 0.1; break;
    case "city": s.sewer++; break;
    case "forecast": s.peek[p] = true; break;
    case "code": s.yards.forEach((o) => { if (o.roofTo === p) o.roofTo = -1; }); y.clogged = false; break;
    case "berm": s.crest[lineKey(p, t)] = +(s.crest[lineKey(p, t)] + 0.5).toFixed(2); break;
    case "leaves": s.yards[t].clogged = true; break;
    case "downspout": y.roofTo = t; break;
  }
}

/** Play a card. Returns the new state, or undefined if the move isn't legal. */
export function play(s, uid, slot, target = null, sim = simulator) {
  s = normalize(s);
  const p = s.order.indexOf(uid);
  if (s.finished || p < 0 || s.turn !== p) return undefined;
  const card = s.hands[p][slot];
  if (!card) return undefined;
  const ts = targets(s, p, card);
  if (!ts.length || !ts.includes(target)) return undefined;
  s.hands[p].splice(slot, 1);
  apply(s, p, card, target);
  s.last = { n: ++s.n, p, card, target };
  const c = CARDS[card];
  s.log.unshift(`${c.emoji} ${pName(s, p)} played ${c.name}${target != null ? ` on ${pName(s, target)}` : ""}`);
  return endTurn(s, p, sim);
}

/** Throw a card away and draw a new one (when nothing in your hand is any use). */
export function swap(s, uid, slot, sim = simulator) {
  s = normalize(s);
  const p = s.order.indexOf(uid);
  if (s.finished || p < 0 || s.turn !== p || !s.hands[p][slot]) return undefined;
  const card = s.hands[p].splice(slot, 1)[0];
  s.last = { n: ++s.n, p, card, swap: true };
  s.log.unshift(`♻️ ${pName(s, p)} swapped a card`);
  return endTurn(s, p, sim);
}

function endTurn(s, p, sim) {
  while (s.hands[p].length < HAND) s.hands[p].push(drawCard());
  s.log = s.log.slice(0, 20);
  s.turn = (p + 1) % s.order.length;
  if (s.turn === 0) resolveStorm(s, sim);
  return s;
}

// ---------------------------------------------------------------- the storm
let simulator = null;
/** game.js / tests hand in the SWMM runner: (inp, watch) => result of engine/swmm.js run(). */
export function setSimulator(fn) { simulator = fn; }

/** Damage to home value from the deepest water a yard saw. */
export function damage(depth, overflow) {
  if (overflow > 1 || depth >= DEPTH.max - 0.01) return 8;
  if (depth >= DEPTH.house) return 5;
  if (depth >= DEPTH.flooded) return 3;
  if (depth >= DEPTH.soggy) return 1;
  return 0;
}
export function damageLabel(d) {
  return d >= 8 ? "Flooded out" : d >= 5 ? "Water in the house" : d >= 3 ? "Yard flooded" : d >= 1 ? "Soggy lawn" : "Dry";
}

/** Run the storm in s.next through SWMM, score it, roll the one after. */
export function resolveStorm(s, sim = simulator, T = s.next) {
  if (!sim) throw new Error("No SWMM simulator loaded");
  const n = s.order.length;
  const st = storm(T);
  const { inp, watch } = buildInp(s, st.depth, { clearClogs: false });
  const r = sim(inp, { watch, every: 300 });
  if (!r.ok) throw new Error(r.error || "SWMM failed");
  const ls = lines(n);
  const yards = s.order.map((_, i) => {
    const pk = r.peak.node[`Y${i}`];
    const d = damage(pk.depth, r.total.flood[`Y${i}`]);
    return { depth: +pk.depth.toFixed(2), flood: Math.round(r.total.flood[`Y${i}`]), damage: d };
  });
  // net water that crossed each property line (ft3, + means from the lower-numbered yard)
  const cross = {};
  for (const [a, b] of ls) {
    const k = `W${a}_${b}`;
    let v = 0, prev = 0;
    for (const f of r.frames) { v += f.link[k].flow * (f.t - prev); prev = f.t; }
    cross[lineKey(a, b)] = Math.round(v);
  }
  const frames = r.frames.map((f) => [
    +(f.sub.L0.rain).toFixed(2),
    ...s.order.map((_, i) => +f.node[`Y${i}`].depth.toFixed(2)),
    +f.node.S.depth.toFixed(2),
    ...ls.map(([a, b]) => +f.link[`W${a}_${b}`].flow.toFixed(2)),
  ]);
  yards.forEach((y, i) => { s.value[i] = Math.max(0, s.value[i] - y.damage); });
  s.storm = { round: s.round, T, depth: st.depth, yards, cross, frames, street: +r.peak.node.S.depth.toFixed(2) };
  s.history.push({ round: s.round, T, dmg: yards.map((y) => y.damage) });
  const hurt = yards.map((y, i) => (y.damage ? `${pName(s, i)} −${y.damage}` : "")).filter(Boolean);
  s.log.unshift(`⛈️ Round ${s.round}: ${st.name} (${st.depth}″) — ${hurt.length ? hurt.join(", ") : "everyone stayed dry"}`);
  s.yards.forEach((y) => { y.clogged = false; });
  s.peek = s.order.map(() => false);
  s.round++;
  if (s.round > s.rounds) s.finished = true;
  else s.next = rollStorm(s.years);
  return s;
}

/** Final standings: [{p, value}] best first, plus whether the block won (co-op). */
export function standings(s) {
  const rank = s.value.map((v, p) => ({ p, value: v })).sort((a, b) => b.value - a.value);
  const avg = s.value.reduce((a, b) => a + b, 0) / s.value.length;
  return { rank, avg, blockWins: avg >= START_VALUE * 0.7 };
}

// ---------------------------------------------------------------- SWMM model
const f3 = (x) => (+x).toFixed(3);

/** Write the block as a SWMM .inp. Returns { inp, watch } (watch = objects to record). */
export function buildInp(s, depthIn) {
  const n = s.order.length, ls = lines(n);
  const rain = hyetograph(depthIn);
  const inv = s.yards.map((y) => BASE_INV + y.raise);
  const L = [];
  const sec = (name, rows) => { L.push(`[${name}]`, ...rows, ""); };
  sec("TITLE", ["Storm Neighbors block"]);
  sec("OPTIONS", [
    "FLOW_UNITS CFS", "INFILTRATION HORTON", "FLOW_ROUTING DYNWAVE", "LINK_OFFSETS DEPTH",
    "ALLOW_PONDING YES", "SKIP_STEADY_STATE NO",
    "START_DATE 06/01/2026", "START_TIME 00:00:00", "REPORT_START_DATE 06/01/2026", "REPORT_START_TIME 00:00:00",
    "END_DATE 06/01/2026", "END_TIME 04:00:00",
    "REPORT_STEP 00:05:00", "WET_STEP 00:01:00", "DRY_STEP 00:05:00", "ROUTING_STEP 0:00:05",
    "INERTIAL_DAMPING PARTIAL", "NORMAL_FLOW_LIMITED BOTH", "MIN_SURFAREA 12.557",
  ]);
  sec("EVAPORATION", ["CONSTANT 0.0"]);
  sec("RAINGAGES", ["G1 INTENSITY 0:05 1.0 TIMESERIES STORM"]);
  sec("SUBCATCHMENTS", s.yards.flatMap((y, i) => [
    `R${i} G1 Y${y.roofTo >= 0 ? y.roofTo : i} ${ROOF_AC} 100 60 25 0`,
    `L${i} G1 Y${i} ${LOT_AC} ${y.imperv} 120 2 0`,
  ]));
  sec("SUBAREAS", s.yards.flatMap((y, i) => [
    `R${i} ${y.roofN} 0.1 ${f3(y.roofStore)} 0.1 0 OUTLET`,
    `L${i} 0.015 0.24 0.05 0.2 25 OUTLET`,
  ]));
  sec("INFILTRATION", s.yards.flatMap((_, i) => [`R${i} 3 0.3 4 7 0`, `L${i} 2.5 0.25 4 7 0`]));
  sec("JUNCTIONS", [`S ${STREET_INV} 4.5 0 0 3000`]);
  sec("OUTFALLS", [`O ${OUT_INV} FREE NO`]);
  sec("STORAGE", s.yards.map((y, i) => `Y${i} ${inv[i]} ${DEPTH.max} 0 TABULAR YC${i} 0 0${y.seep ? ` ${y.seep}` : ""}`));
  const conduits = s.yards.map((y, i) => `D${i} Y${i} S 60 0.013 0 ${(inv[i] - STREET_INV - 0.5).toFixed(2)} 0 0`);
  conduits.push(`MAIN S O 300 0.013 0 0 0 0`);
  sec("CONDUITS", conduits);
  const pumps = s.yards.map((y, i) => (y.pumps ? `P${i} Y${i} S PC${i} ON 0.3 0.05` : "")).filter(Boolean);
  if (pumps.length) sec("PUMPS", pumps);
  // property lines: crest sits LINE_CREST (+berms) above the lower yard, never below either yard
  sec("WEIRS", ls.map(([a, b]) => {
    const crestElev = Math.max(Math.min(inv[a], inv[b]) + s.crest[lineKey(a, b)], inv[a], inv[b]);
    return `W${a}_${b} Y${a} Y${b} TRANSVERSE ${(crestElev - inv[a]).toFixed(2)} 3.0 NO 0 0 YES`;
  }));
  sec("XSECTIONS", [
    ...s.yards.map((y, i) => `D${i} CIRCULAR ${f3(PIPE_SIZES[y.drain] / 12 / (y.clogged ? 2 : 1))} 0 0 0 1`),
    `MAIN CIRCULAR ${f3(SEWER_SIZES[s.sewer] / 12)} 0 0 0 1`,
    ...ls.map(([a, b]) => `W${a}_${b} RECT_OPEN 6 25 0 0`),
  ]);
  const curves = [];
  s.yards.forEach((y, i) => {
    // a shallow backyard dip; storage cards scale it up
    [[0, 200], [0.5, 1200], [1, 2000], [2, 2800]].forEach(([d, a], k) =>
      curves.push(`YC${i} ${k ? "" : "STORAGE "}${d} ${Math.round(a * y.store)}`.replace("  ", " ")));
    if (y.pumps) curves.push(`PC${i} PUMP2 0.05 0`, `PC${i} 0.3 ${f3(0.3 * y.pumps)}`, `PC${i} 10 ${f3(0.3 * y.pumps)}`);
  });
  sec("CURVES", curves);
  sec("TIMESERIES", [...rain.map((v, k) => `STORM ${Math.floor((k * 5) / 60)}:${String((k * 5) % 60).padStart(2, "0")} ${v}`),
    `STORM 2:00 0`]);
  sec("REPORT", ["INPUT NO", "CONTROLS NO", "SUBCATCHMENTS NONE", "NODES NONE", "LINKS NONE"]);
  const watch = {
    subcatch: ["L0"],
    node: [...s.order.map((_, i) => `Y${i}`), "S"],
    link: ls.map(([a, b]) => `W${a}_${b}`),
  };
  return { inp: L.join("\n"), watch };
}

// ---------------------------------------------------------------- computer players
/** All legal moves for player p: [{slot, target}] plus swaps. */
export function moves(s, p) {
  const out = [];
  s.hands[p].forEach((card, slot) => targets(s, p, card).forEach((t) => out.push({ slot, target: t, card })));
  return out;
}

const VALUE = { garden: 5, drain: 6, pavers: 4, barrels: 2, berm: 3, regrade: 3, pump: 6, drywell: 5,
  leaves: 2, downspout: 2, forecast: 2, cistern: 7, greenroof: 4, city: 5, code: 6 };

export function botMove(s, uid, level = "medium", sim = simulator) {
  s = normalize(s);
  const p = s.order.indexOf(uid);
  if (s.finished || p < 0 || s.turn !== p) return undefined;
  const ms = moves(s, p);
  const coop = s.mode === "coop";
  if (!ms.length) return swap(s, uid, 0, sim);
  let pick;
  if (level === "easy") pick = ms[Math.floor(Math.random() * ms.length)];
  else if (level === "hard" && sim) pick = bestBySim(s, p, ms, sim, coop);
  else {
    const score = (m) => {
      let v = VALUE[m.card] || 1;
      const nasty = m.card === "leaves" || m.card === "downspout" || m.card === "regrade";
      if (coop && nasty) v -= 6;
      if (!coop && nasty && s.value[p] < Math.max(...s.value)) v += 3;
      if (m.card === "city") v += coop ? 3 : -1;
      if (m.target != null && !coop) v += (s.value[m.target] - s.value[p]) / 4;
      return v + Math.random() * 2;
    };
    pick = ms.reduce((a, b) => (score(b) > score(a) ? b : a));
  }
  return play(s, uid, pick.slot, pick.target, sim);
}

/** Hard bot: try each move against a 10-year storm in SWMM and keep the best one. */
function bestBySim(s, p, ms, sim, coop) {
  let best = null, bestScore = -Infinity;
  for (const m of ms) {
    const t = structuredClone(s);
    apply(t, p, t.hands[p][m.slot], m.target);
    const { inp, watch } = buildInp(t, storm(10).depth);
    const r = sim(inp, { watch, every: 3600 });
    if (!r.ok) continue;
    const dmg = t.order.map((_, i) => damage(r.peak.node[`Y${i}`].depth, r.total.flood[`Y${i}`]) + r.peak.node[`Y${i}`].depth);
    const others = dmg.reduce((a, b) => a + b, 0) - dmg[p];
    const sc = coop ? -(dmg[p] + others) : -dmg[p] + others * 0.3;
    if (sc + Math.random() * 0.01 > bestScore) { bestScore = sc; best = m; }
  }
  return best || ms[0];
}

/** "Play again": same seats and options, fresh block. */
export function rematchPlayers(s) {
  return s.order.map((uid) => ({ uid, name: s.names[uid] }));
}
