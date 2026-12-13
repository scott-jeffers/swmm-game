// Pure rules for Storm Neighbors + computer players. No DOM, no Firebase.
//
// Each player owns a yard on one block. The block is one EPA SWMM model:
//   roof  R<i>  (subcatchment, 100% impervious) ──► yard pond Y<i> (storage node, the backyard low spot)
//   lot   L<i>  (subcatchment)                    ──► yard pond Y<i>
//   yard pipe D<i> (conduit, + sump pump P<i>)  Y<i> ──► street inlet J<i>
//   street sewer M<i> (conduits)  J<i> ──► next inlet down the street … ──► creek outfall O
//   uphill neighbourhood U<k> (subcatchment) ──► the first inlet of street k
//   property lines W<a>_<b> (weirs, flow both ways) between neighbouring yards
//
// The yard pipes tie into the inlets low enough that a full sewer backs water up the pipes, and the
// inlets pond onto the street when the sewer surcharges. So piping water away helps you only while the
// sewer has room — after that it floods the street and slows everyone's drain.
// Cards change the model. After everyone has played, a storm is rolled by return period and SWMM routes it.

// ---------------------------------------------------------------- constants
export const r1 = (x) => Math.round(x * 10) / 10;
export const START_VALUE = 40;      // home value, $k
export const START_CASH = 20;       // the stormwater budget for an 8-round game, $k. It never goes up.
export const INCOME = 0;            // no income: every card spends the budget down
/** The budget for a game of this many rounds: $2.5k a round, all up front. */
export const budgetFor = (rounds) => Math.round((+rounds || 8) * 2.5);
export const HAND = 4;
export const COOP_GOAL = START_VALUE + 5;   // co-op: the block's average net worth (home + savings) at the end
export const PIPE_SIZES = [4, 6, 8, 10, 12];        // yard pipe, inches
export const SEWER_SIZES = [15, 18, 21, 24, 30];    // street sewer, inches
export const FEE_FT3 = 6000;                       // stormwater fee: $1k per this many ft³ piped to the sewer
const ROOF_AC = 0.08, LOT_AC = 0.32;               // a 0.4 ac suburban lot
export const LOT_FT2 = (ROOF_AC + LOT_AC) * 43560;
const GROUND = 99.2;                               // yard low spot elevation, ft
export const LINE_CREST = 0.75;                    // property line ridge above the yards, ft
const INLET_INV = 93.5, INLET_DEPTH = 4.5, UPHILL_DEPTH = 5.5;  // street inlet invert; depth to the gutter at the sag / uphill
const PIPE_IN = 2.0;                               // yard pipe enters the inlet this far above its invert
const SEG_LEN = 150, SEG_DROP = 0.6;               // street sewer between inlets
const UP_AC = 1.5, UP_IMPERV = 50;                 // uphill neighbourhood draining into each street
export const DEPTH = { soggy: 0.35, flooded: 0.75, house: 1.2, max: 1.8 };
export const STREET_FLOOD = 0.1;                   // ft of water over the inlet rim that counts as a flooded street
export const CREEK = { start: 10, maxLoss: 5 };   // creek health points; most it can lose in one storm
/** Erosive flow at the outfall (cfs) — just above what a fresh block sends in a 10-year storm. Loses a point per step above it. */
// The creek starts to scour at about a fresh block's 5-year peak (real channels erode from "bankfull", a 1–2 year flow,
// up; we start a little higher so a game isn't lost to ordinary rain), and loses about 2 hearts in a fresh 10-year storm.
export const creekErode = (n) => ({ 2: 5.7, 3: 5.85, 4: 11.3 }[n] || 11.3);
export const creekStep = (n) => ({ 2: 0.67, 3: 0.78, 4: 1.5 }[n] || 1.5);
/**
 * Parcel stormwater fee, charged every round like Philadelphia's: by the lot's impervious area, less credits for
 * managing runoff on the lot. Roof storage (barrels, green roof) credits the roof; yard storage and soakage credit the lot.
 */
export const PARCEL_FEE = 2.4;                   // $k a round for a fully impervious, unmanaged lot
export const IMPROVE = 0.5;                      // home value added per $k spent on a keep card (it's a real improvement)
export function credits(y) {
  return {
    roof: Math.min(1, Math.max(0, (y.roofStore - 0.05) / 0.75)),
    lot: Math.min(1, Math.max(0, (y.store - 1) / 1.5 + y.seep / 3)),
  };
}
export function parcelFee(y) {
  const c = credits(y), a = ROOF_AC + LOT_AC;
  const billable = (ROOF_AC / a) * (1 - c.roof) + (LOT_AC / a) * (y.imperv / 100) * (1 - c.lot);
  return r1(PARCEL_FEE * billable);
}
export const AID = 3;                            // $k disaster aid to a household whose house took water
export const CREEK_VIEW = 0.4;                   // $k off every home per creek point lost: a scoured creek drags the whole block's value
export const CREEK_BILL = 1;                      // $k per creek point lost, billed by each yard's share of the piped water
export const GUESS = 0;                          // a right flood guess just earns a 🎯 (no money: the budget never goes up)

// ---------------------------------------------------------------- score: water, not money
// Compete: each storm scores the inches of water that stood in your yard at its deepest (fewest inches wins).
// Co-op: the block's score is the creek's health; it loses hearts when a storm's peak flow scours its banks.
export const WET = [
  { at: DEPTH.house, pts: 4, label: "Water in the house" },
  { at: DEPTH.flooded, pts: 2, label: "Yard flooded" },
  { at: DEPTH.soggy, pts: 1, label: "Soggy lawn" },
];
/** A storm's score for one yard: inches of water at its deepest (rounded). */
export function wetPoints(depth) {
  return Math.max(0, Math.round(depth * 12));
}
export const CREEK_GOAL = 6;                     // co-op: the block wins if the creek ends with at least this many hearts

// ---------------------------------------------------------------- scenarios (lobby option)
// imperv: each lot's paved share at the start; upAc/upImperv: the uphill neighbourhood draining into each street;
// hill: ft each lot sits above the next one down the street; dwf: sanitary flow in a combined sewer (cfs per street)
export const SCENES = {
  suburb: { emoji: "🏡", name: "Suburban block", imperv: 45, upAc: 1.5, upImperv: 50, hill: 0, dwf: 0,
    text: "Detached houses, lawns, a separate storm sewer to the creek." },
  hill: { emoji: "⛰️", name: "Hillside", imperv: 45, upAc: 1.5, upImperv: 50, hill: 0.3, dwf: 0,
    text: "Each lot sits 0.3 ft above the next one down the street, so spills run downhill to the last house." },
  uphill: { emoji: "🏗️", name: "New development uphill", imperv: 45, upAc: 2.2, upImperv: 75, hill: 0, dwf: 0,
    text: "A big new subdivision uphill pours much more water into your street sewer." },
  cso: { emoji: "🏘️", name: "Rowhomes, combined sewer", imperv: 65, upAc: 1.5, upImperv: 60, hill: 0, dwf: 0.6,
    text: "Older rowhomes, more paving, and one pipe that carries sewage and rain together, so the sewer is never empty." },
};
export const scene = (s) => SCENES[s && s.scene] || SCENES.suburb;
export const baseImperv = (s) => scene(s).imperv;

// ---------------------------------------------------------------- round events: one per round, for that round's storm
export const EVENTS = {
  none: { emoji: "🌤️", name: "Ordinary weather", text: "Nothing unusual this round.", w: 5 },
  frozen: { emoji: "🧊", name: "Frozen ground", text: "The soil is frozen: lawns and gardens soak in less than half as much this storm.", w: 1 },
  drought: { emoji: "🌵", name: "Dry spell", text: "Weeks without rain: the thirsty soil soaks in 50% more this storm.", w: 1 },
  autumn: { emoji: "🍁", name: "Leafy autumn", text: "Leaves on every grate: all yard pipes run at 80% size this storm.", w: 1 },
  grant: { emoji: "🎁", name: "Green grant", text: "The city pays $1k of any keep card played this round.", w: 1 },
};
export function rollEvent(rng = Math.random) {
  const ids = Object.keys(EVENTS);
  let r = rng() * ids.reduce((a, id) => a + EVENTS[id].w, 0);
  for (const id of ids) { if ((r -= EVENTS[id].w) < 0) return id; }
  return "none";
}
const soakK = (s) => (s.event === "frozen" ? 0.4 : s.event === "drought" ? 1.5 : 1);
const pipeK = (s, y) => (y.clogged ? 0.6 : 1) * (s.event === "autumn" ? 0.8 : 1);
/** What a card costs this round (a green grant takes $1k off keep cards). */
export function cardCost(s, card) {
  const c = CARDS[card];
  if (!c) return 0;
  return Math.max(0, c.cost - (s.event === "grant" && c.how === "keep" && c.cost ? 1 : 0));
}

/** Neighbours by player count: which yards share a property line. */
export function lines(n) {
  if (n === 2) return [[0, 1]];
  if (n === 3) return [[0, 1], [1, 2]];
  return [[0, 1], [2, 3], [0, 2], [1, 3]];
}
/** Streets by player count: yards on each street, in the direction the sewer flows (towards the creek). */
export function streets(n) {
  if (n === 4) return [[0, 1], [2, 3]];
  return [Array.from({ length: n }, (_, i) => i)];
}
export const streetOf = (n, i) => streets(n).findIndex((st) => st.includes(i));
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
/** Years the storm for a round stands for: each round is `s.years`, and the last round is the biggest storm of a decade. */
export const FINALE_YEARS = 10;
export const stormWindow = (s, round) => (round >= s.rounds ? Math.max(FINALE_YEARS, s.years) : s.years);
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
// how: keep = hold or soak water on your lot, send = move it off your lot faster, other
// cost: $k from your savings
export const CARDS = {
  garden:   { emoji: "🌱", name: "Rain garden", kind: "self", how: "keep", cost: 3, w: 3,
    text: "Lot impervious −10%, a deeper dip, and the dip soaks +0.5 in/hr.",
    learn: "Infiltration: plants and loose soil let water soak in, so less of the storm ever runs off. Cuts volume, not just the peak." },
  pavers:   { emoji: "🧱", name: "Permeable pavers", kind: "self", how: "keep", cost: 3, w: 3,
    text: "Swap the driveway: lot impervious −15%.",
    learn: "Impervious area drives runoff. Rain on pavement runs off almost all of it; rain on lawn mostly soaks in until the soil fills up." },
  barrels:  { emoji: "🛢️", name: "Rain barrels", kind: "self", how: "keep", cost: 1, w: 2,
    text: "Your roof holds +0.5″ before it runs off.",
    learn: "Depression storage: the first part of every storm fills barrels and puddles before anything runs off. Great for small storms, gone in big ones." },
  cistern:  { emoji: "🏺", name: "Underground cistern", kind: "self", how: "keep", cost: 4, w: 2,
    text: "Your yard holds +60% more water before it gets deep.",
    learn: "Detention storage: holding water and letting it out slowly flattens the peak of the hydrograph." },
  drywell:  { emoji: "🕳️", name: "Dry well", kind: "self", how: "keep", cost: 2, w: 2,
    text: "Your low spot soaks +1.5 in/hr into the ground.",
    learn: "Exfiltration: stored water seeps into the soil below, so the storage is empty again for the next burst." },
  greenroof:{ emoji: "🌿", name: "Green roof", kind: "self", how: "keep", cost: 4, w: 1,
    text: "Your roof holds +1″ and drains slower.",
    learn: "A rough, deep surface (high Manning's n, more storage) delays and spreads out runoff, lowering the peak." },
  drain:    { emoji: "🔧", name: "Bigger yard pipe", kind: "self", how: "send", cost: 2, w: 3,
    text: "Upsize your pipe to the street one size (4″ → 6″ → 8″ → 10″ → 12″).",
    learn: "Conveyance: a bigger pipe empties your yard faster — straight into the shared sewer, where it adds to everyone's peak." },
  pump:     { emoji: "⚡", name: "Sump pump", kind: "self", how: "send", cost: 2, w: 2,
    text: "Pump up to 0.3 cfs from your yard to the street, even against a full sewer.",
    learn: "Pumps add head: they push water into a surcharged sewer that a gravity pipe can't drain into." },
  regrade:  { emoji: "🚜", name: "Regrade", kind: "self", how: "send", cost: 2, w: 2,
    text: "Fill your low spot 0.2 ft (once). Less room for water: it spills over the property line onto your neighbours sooner.",
    learn: "Grading decides where water goes. Filling your low spot doesn't make water disappear; it moves to whoever is lower." },
  berm:     { emoji: "⛰️", name: "Berm", kind: "line", how: "keep", cost: 1, w: 3,
    text: "Raise a property line you share by 0.4 ft and dig out your side: your yard holds +25% more, and less spills in from next door.",
    learn: "A weir only passes water once the water is higher than its crest. Raise the crest and the water stays put — and gets deeper." },
  greenst:  { emoji: "🌳", name: "Green street", kind: "block", how: "keep", cost: 3, w: 2,
    text: "Tree trenches and bump-outs on your street: the uphill neighbourhood that drains into your street is 15% less paved.",
    learn: "Green streets catch runoff before it reaches the inlet. Philadelphia's Green City, Clean Waters program builds them all over the city." },
  city:     { emoji: "🏛️", name: "Petition the city", kind: "block", how: "send", cost: 4, w: 1,
    text: "Upsize the street sewer for the whole block, one size.",
    learn: "Public conveyance: a bigger trunk sewer gives every yard room to drain — and sends a bigger peak to the creek." },
  forecast: { emoji: "📻", name: "Weather radio", kind: "self", how: "other", cost: 0, w: 2,
    text: "See next round's storm before you pick again.",
    learn: "Return periods: a 10-year storm has a 10% chance each year. Over 5 years that's a 41% chance of at least one." },
  leaves:   { emoji: "🍂", name: "Leaf pile", kind: "foe", how: "other", cost: 0, w: 2,
    text: "Rake your leaves onto a neighbour's pipe: it runs at 60% size next storm, carrying about a quarter of the flow. Careful: if their yard overflows, it spills back to you.",
    learn: "Clogging: a pipe's capacity drops fast with its diameter (roughly D^2.67 by Manning). Half the size carries about a sixth of the flow." },
};

function drawCard(rng = Math.random, hand = []) {
  const ids = Object.keys(CARDS);
  const one = () => {
    let r = rng() * ids.reduce((a, id) => a + CARDS[id].w, 0);
    for (const id of ids) { if ((r -= CARDS[id].w) < 0) return id; }
    return ids[0];
  };
  // never more than two of the same card in a hand
  for (let k = 0; k < 8; k++) { const c = one(); if (hand.filter((x) => x === c).length < 2) return c; }
  return ids.find((c) => hand.filter((x) => x === c).length < 2) || ids[0];
}
const dealHand = (rng) => { const h = []; while (h.length < HAND) h.push(drawCard(rng, h)); return h; };

// ---------------------------------------------------------------- state
export function newYard(imperv = 45) {
  return { raise: 0, imperv, roofStore: 0.05, roofN: 0.012, drain: 0, store: 1, pumps: 0, seep: 0,
    roofTo: -1, clogged: false, built: {} };
}

/**
 * players: [{uid, name}] (2–4). options: { rounds, years, mode: "compete" | "coop" }
 */
export function newState(players, options = {}, rng = Math.random) {
  const ps = players.slice(0, 4);
  const order = ps.map((p) => p.uid);
  const n = order.length;
  const years = +options.years || 1;
  const sc = SCENES[options.scene] ? options.scene : "suburb";
  const rounds = +options.rounds || 8;
  return {
    v: 2,
    order,
    names: Object.fromEntries(ps.map((p) => [p.uid, p.name])),
    mode: options.mode === "coop" ? "coop" : "compete",
    rounds,
    years,
    scene: sc,
    teach: options.teach === "on",
    uphill: streets(n).map(() => SCENES[sc].upImperv),
    event: "none",
    guess: order.map(() => -2),
    round: 1, turn: 0, n: 0,
    yards: order.map(() => newYard(SCENES[sc].imperv)),
    crest: Object.fromEntries(lines(n).map(([a, b]) => [lineKey(a, b), LINE_CREST])),
    sewer: 0,
    cash: order.map(() => budgetFor(options.rounds)),
    wet: order.map(() => 0),             // wet points so far (compete score, lower is better)
    dsum: order.map(() => 0),            // sum of peak depths, the tiebreak
    creek: CREEK.start,
    hands: order.map(() => dealHand(rng)),
    picks: order.map(() => null),
    roundAt: Date.now(),
    next: rollStorm(rounds === 1 ? Math.max(FINALE_YEARS, years) : years, rng),
    peek: order.map(() => false),
    history: [],
    last: null,          // last card played {n, p, card, target}
    storm: null,         // last storm result
    log: [],
    finished: false,
  };
}

/** Firebase drops empty arrays and nulls; put them back. */
export function normalize(s) {
  const n = s.order.length;
  s.names = s.names || {};
  s.yards = (s.yards || []).map((y) => ({ ...newYard(baseImperv(s)), ...y }));
  s.scene = s.scene || "suburb";
  s.event = s.event || "none";
  s.uphill = streets(n).map((_, k) => (s.uphill && s.uphill[k] != null ? s.uphill[k] : scene(s).upImperv));
  s.guess = s.order.map((_, k) => (s.guess && s.guess[k] != null ? s.guess[k] : -2));
  s.crest = s.crest || {};
  for (const [a, b] of lines(n)) if (s.crest[lineKey(a, b)] == null) s.crest[lineKey(a, b)] = LINE_CREST;
  s.sewer = s.sewer || 0;
  s.wet = s.order.map((_, i) => (s.wet && s.wet[i] != null ? s.wet[i] : 0));
  s.dsum = s.order.map((_, i) => (s.dsum && s.dsum[i] != null ? s.dsum[i] : 0));
  s.cash = s.order.map((_, i) => (s.cash && s.cash[i] != null ? s.cash[i] : budgetFor(s.rounds)));
  (s.yards || []).forEach((y) => { if (y) y.built = y.built || {}; });
  s.creek = s.creek != null ? s.creek : CREEK.start;
  s.hands = s.order.map((_, i) => ((s.hands && s.hands[i]) || []).filter((c) => CARDS[c]));
  s.peek = s.order.map((_, i) => !!(s.peek && s.peek[i]));
  s.history = s.history || [];
  s.log = s.log || [];
  s.last = s.last || null;
  s.picks = s.order.map((_, i) => (s.picks && s.picks[i]) || null);
  s.forecast = s.forecast || [];
  s.storm = s.storm || null;
  s.turn = firstOpen(s);
  s.n = s.n || 0;
  s.finished = !!s.finished;
  return s;
}

// ---------------------------------------------------------------- playing cards
/** Targets a card can take for player p, ignoring cost: [] = not playable, [null] = no target needed. */
export function targets(s, p, card) {
  const y = s.yards[p], n = s.order.length, c = CARDS[card];
  if (!c) return [];
  switch (card) {
    case "garden": return y.imperv > 5 || y.store < 1.5 ? [null] : [];
    case "pavers": return y.imperv > 5 ? [null] : [];
    case "drain": return y.drain < PIPE_SIZES.length - 1 ? [null] : [];
    case "barrels": return y.roofStore < 1.0 ? [null] : [];
    case "regrade": return y.raise < 0.1 ? [null] : [];
    case "pump": return y.pumps < 3 ? [null] : [];
    case "drywell": return y.seep < 4.5 ? [null] : [];
    case "cistern": return y.store < 2.8 ? [null] : [];
    case "greenroof": return y.roofStore < 1.5 ? [null] : [];
    case "city": return s.sewer < SEWER_SIZES.length - 1 ? [null] : [];
    case "greenst": return s.uphill[streetOf(n, p)] > 20 ? [null] : [];
    case "forecast": return s.peek[p] ? [] : [null];
    case "berm": return neighbours(n, p).filter((q) => s.crest[lineKey(p, q)] < 1.4);
    case "leaves": return neighbours(n, p).filter((q) => !s.yards[q].clogged);
  }
  return [];
}
export const canAfford = (s, p, card) => (s.cash[p] ?? 0) >= cardCost(s, card);

const pName = (s, i) => s.names[s.order[i]] || "?";

/** Apply a card to the state (no checks). Exported so the board can preview a card on a copy. */
export function applyCard(s, p, card, t) { apply(s, p, card, t); return s; }
function apply(s, p, card, t) {
  const y = s.yards[p];
  switch (card) {
    case "garden": y.imperv = Math.max(5, y.imperv - 10); y.store = Math.min(1.5, +(y.store + 0.15).toFixed(2)); y.seep = +(y.seep + 0.5).toFixed(2); break;
    case "pavers": y.imperv = Math.max(5, y.imperv - 15); break;
    case "drain": y.drain++; break;
    case "barrels": y.roofStore = Math.min(1.0, +(y.roofStore + 0.5).toFixed(2)); break;
    case "regrade": y.raise = +(y.raise + 0.2).toFixed(2); break;
    case "pump": y.pumps++; break;
    case "drywell": y.seep = +(y.seep + 1.5).toFixed(2); break;
    case "cistern": y.store = +(y.store + 0.6).toFixed(2); break;
    case "greenroof": y.roofStore = +(y.roofStore + 1).toFixed(2); y.roofN = 0.1; break;
    case "greenst": {
      const k = streetOf(s.order.length, p);
      s.uphill[k] = Math.max(20, s.uphill[k] - 15);
      break;
    }
    case "city": s.sewer++; break;
    case "forecast": s.forecast = [...(s.forecast || []), p]; break;
    case "berm": s.crest[lineKey(p, t)] = +(s.crest[lineKey(p, t)] + 0.4).toFixed(2); y.store = +(y.store + 0.25).toFixed(2); break;
    case "leaves": s.yards[t].clogged = true; break;
  }
  if (CARDS[card] && CARDS[card].kind === "self") { y.built = y.built || {}; y.built[card] = (y.built[card] || 0) + 1; }
  s.cash[p] = r1(s.cash[p] - cardCost(s, card));
}

// Everyone picks at the same time. A pick is locked in face down (the card leaves the hand); when the last seat
// picks, all picks are revealed and applied in seat order, then the storm hits. s.turn = first seat still picking.
const firstOpen = (s) => { const k = s.picks.findIndex((x) => !x); return k < 0 ? 0 : k; };
const canPick = (s, p) => !s.finished && p >= 0 && !s.picks[p];

/** Pick a card to play this round. Returns the new state, or undefined if the move isn't legal. */
export function play(s, uid, slot, target = null, sim = simulator) {
  s = normalize(s);
  const p = s.order.indexOf(uid);
  if (!canPick(s, p)) return undefined;
  const card = s.hands[p][slot];
  if (!card || !canAfford(s, p, card)) return undefined;
  const ts = targets(s, p, card);
  if (!ts.length || !ts.includes(target)) return undefined;
  s.hands[p].splice(slot, 1);
  s.picks[p] = { card, target: target == null ? -1 : target };
  return endPick(s, sim);
}

/** Throw a card away instead (when nothing in your hand is any use, or you're saving up). */
export function swap(s, uid, slot, sim = simulator) {
  s = normalize(s);
  const p = s.order.indexOf(uid);
  if (!canPick(s, p) || !s.hands[p][slot]) return undefined;
  const card = s.hands[p].splice(slot, 1)[0];
  s.picks[p] = { swap: card };
  return endPick(s, sim);
}

/** Pick timer: players who haven't picked in time save up instead (keeps one absent player from freezing the game). */
export const PICK_SECS = 90, AWAY_SECS = 20;
export function timeOut(s, uids, sim = simulator) {
  s = normalize(s);
  let changed = false;
  for (const uid of uids) {
    const p = s.order.indexOf(uid);
    if (!canPick(s, p) || !s.hands[p].length) continue;
    s.log.unshift(`⏰ ${pName(s, p)} ran out of time and saved up`);
    s = swap(s, uid, 0, sim);
    changed = true;
    if (!s.picks.some(Boolean)) break;          // that pick revealed the round
  }
  return changed ? s : undefined;
}

/** Guess whose yard floods worst this storm (-1 = nobody even gets soggy). Free; a right guess pays $1k. */
export function guess(s, uid, who) {
  s = normalize(s);
  const p = s.order.indexOf(uid);
  if (s.finished || p < 0 || !(who === -1 || (who >= 0 && who < s.order.length))) return undefined;
  s.guess[p] = who;
  return s;
}
/** The right answers for a storm result: the deepest yards, or [-1] if nobody got soggy. */
export function worstYards(res) {
  const d = res.yards.map((y) => y.depth), mx = Math.max(...d);
  return mx < DEPTH.soggy ? [-1] : d.map((v, i) => (v >= mx - 0.02 ? i : -2)).filter((i) => i >= 0);
}

/** Take back a locked-in pick before everyone has picked. */
export function unpick(s, uid) {
  s = normalize(s);
  const p = s.order.indexOf(uid), k = s.picks[p];
  if (s.finished || p < 0 || !k) return undefined;
  s.hands[p].push(k.card || k.swap);
  s.picks[p] = null;
  s.turn = firstOpen(s);
  return s;
}

function endPick(s, sim) {
  s.turn = firstOpen(s);
  if (s.picks.every(Boolean)) reveal(s, sim);
  return s;
}

/** Flip every pick, apply them in seat order, refill hands, run the storm. */
function reveal(s, sim) {
  const shown = [];
  s.picks.forEach((k, p) => {
    if (k.swap) { shown.push({ p, swap: true }); s.log.unshift(`♻️ ${pName(s, p)} saved up`); return; }
    const t = k.target < 0 ? null : k.target, c = CARDS[k.card];
    if (!targets(s, p, k.card).includes(t) || !canAfford(s, p, k.card)) {
      shown.push({ p, card: k.card, target: t, fizzle: true });
      s.log.unshift(`💨 ${pName(s, p)}'s ${c.name} didn't work out`);
      return;
    }
    const cost = cardCost(s, k.card);
    apply(s, p, k.card, t);
    shown.push({ p, card: k.card, target: t });
    s.log.unshift(`${c.emoji} ${pName(s, p)} played ${c.name}${t != null ? ` on ${pName(s, t)}` : ""}${cost ? ` (−$${cost}k)` : ""}`);
  });
  s.last = { n: ++s.n, shown };
  s.hands.forEach((h) => { while (h.length < HAND) h.push(drawCard(Math.random, h)); });
  s.picks = s.order.map(() => null);
  s.roundAt = Date.now();
  s.turn = 0;
  s.log = s.log.slice(0, 30);
  resolveStorm(s, sim);
  // the weather radio shows the storm the next round will bring
  (s.forecast || []).forEach((q) => { s.peek[q] = true; });
  s.forecast = [];
}

// ---------------------------------------------------------------- the storm
let simulator = null;
/** game.js / tests hand in the SWMM runner: (inp, {watch, every}) => result of engine/swmm.js run(). */
export function setSimulator(fn) { simulator = fn; }

/**
 * Damage to home value ($k) from the deepest water a yard saw: $5k per foot above 0.2 ft,
 * +$3k once water reaches the house, +$6k more if the yard overtops.
 */
export function damage(depth, overflow = 0) {
  let d = Math.max(0, depth - 0.2) * 5;
  if (depth >= DEPTH.house) d += 3;
  if (overflow > 1 || depth >= DEPTH.max - 0.01) d += 6;
  return r1(d);
}
export function damageLabel(depth) {
  return depth >= DEPTH.max - 0.01 ? "Flooded out" : depth >= DEPTH.house ? "Water in the house"
    : depth >= DEPTH.flooded ? "Yard flooded" : depth >= DEPTH.soggy ? "Soggy lawn" : "Dry";
}
export const STREET_DAMAGE = 2;     // home value lost when the street in front of your house floods
export const fee = (ft3) => r1(Math.max(0, ft3) / FEE_FT3);

/**
 * Route storm T through SWMM and work out what it did to each yard, without changing the state.
 * Returns { T, depth, yards: [{depth, flood, street, dmgYard, dmgStreet, damage, fee, creekBill, bill, budget}],
 *           streets: [flooded?], creekPeak, creekLoss, frames, massBalance }.
 * damage comes off home value; bill (= stormwater fee + share of the creek repair) comes out of savings.
 * frames (only with opts.frames): [rain, Y depths…, inlet water above rim…, yard pipe+pump flows…, weir flows…, sewer flows…, creek flow]
 */
export function simulate(s, T, sim = simulator, opts = {}) {
  if (!sim) throw new Error("No SWMM simulator loaded");
  const n = s.order.length, ls = lines(n), st = storm(T);
  const { inp, watch } = buildInp(s, st.depth);
  const r = sim(inp, { watch, every: opts.every || 300 });
  if (!r.ok) throw new Error(r.error || "SWMM failed");
  const rainFt3 = (st.depth / 12) * LOT_FT2;
  const yards = s.order.map((_, i) => {
    const pk = r.peak.node[`Y${i}`], flood = r.total.flood[`Y${i}`];
    const street = Math.max(0, r.peak.node[`J${i}`].depth - inletDepth(n, i));
    const piped = r.total.vol[`D${i}`] + (s.yards[i].pumps ? r.total.vol[`P${i}`] : 0);
    const peakOut = r.peak.link[`D${i}`].flow + (s.yards[i].pumps ? r.peak.link[`P${i}`].flow : 0);
    // water budget for the lot (ft³): rain = soaked + piped + net to neighbours + flooded + still ponded
    let toNbr = 0;
    for (const [a, b] of ls) {
      const v = r.total.vol[`W${a}_${b}`];
      if (a === i) toNbr += v; else if (b === i) toNbr -= v;
    }
    s.yards.forEach((y, j) => {
      const sent = y.roofTo >= 0 ? r.total.runoff[`R${j}`] + r.total.runoff[`L${j}`] : 0;
      if (j === i) toNbr += sent;
      if (j !== i && y.roofTo === i) toNbr -= sent;
    });
    const left = r.final.node[`Y${i}`].volume;
    const soaked = rainFt3 - piped - toNbr - flood - left;
    return {
      depth: +pk.depth.toFixed(2), flood: Math.round(flood), street: +street.toFixed(2),
      peakOut: +peakOut.toFixed(2),
      budget: { rain: Math.round(rainFt3), soaked: Math.round(soaked), piped: Math.round(piped),
        toNbr: Math.round(toNbr), flooded: Math.round(flood), left: Math.round(left) },
    };
  });
  // a flooded inlet floods the whole street in front of those houses
  const flooded = streets(n).map((stt) => stt.some((i) => yards[i].street >= STREET_FLOOD));
  // the creek erodes when the outfall peak passes the erosive flow; the repair is billed by each yard's share of the peak it sent
  const creekPeak = r.peak.node.O.inflow;
  const creekLoss = creekPeak > creekErode(n) ? Math.min(CREEK.maxLoss, Math.ceil((creekPeak - creekErode(n)) / creekStep(n))) : 0;
  yards.forEach((y, i) => {
    y.streetFlooded = flooded[streetOf(n, i)];
    y.pts = wetPoints(y.depth);
  });
  const out = { T, depth: st.depth, yards, streets: flooded, creekPeak: +creekPeak.toFixed(2), creekLoss, massBalance: r.massBalance };
  if (opts.frames) {
    const segs = sewerLinks(n);
    out.frames = r.frames.map((f) => [
      +(f.sub.L0.rain).toFixed(2),
      ...s.order.map((_, i) => +f.node[`Y${i}`].depth.toFixed(2)),
      ...s.order.map((_, i) => +(f.node[`J${i}`].depth - inletDepth(n, i)).toFixed(2)),
      ...s.order.map((_, i) => +(f.link[`D${i}`].flow + (s.yards[i].pumps ? f.link[`P${i}`].flow : 0)).toFixed(2)),
      ...ls.map(([a, b]) => +f.link[`W${a}_${b}`].flow.toFixed(2)),
      ...segs.map((m) => +f.link[m.id].flow.toFixed(2)),
      +f.node.O.inflow.toFixed(2),
      +f.node.C.depth.toFixed(2),
    ]);
  }
  return out;
}

/** Offsets into a storm frame (see simulate). */
export function frameIndex(n) {
  const nl = lines(n).length, ns = sewerLinks(n).length;
  const yard = 1, inlet = 1 + n, pipe = 1 + 2 * n, weir = 1 + 3 * n, sewer = weir + nl, creek = sewer + ns;
  return { rain: 0, yard, inlet, pipe, weir, sewer, creek, junction: creek + 1 };
}

/** Run the storm in s.next through SWMM, score it, roll the one after. */
let ghosts = true;
/** Tools that play many games can skip the "without your cards" runs. */
export function setGhosts(on) { ghosts = on; }
/** Deepest water each yard would have had this storm if that player had played no cards (null = no cards yet). */
function ghostDepths(s, T, sim) {
  const fresh = newYard(baseImperv(s));
  return s.yards.map((y, i) => {
    if (Object.keys(fresh).every((k) => y[k] === fresh[k] || k === "clogged" || k === "built")) return null;
    const t = structuredClone(s);
    t.yards[i] = { ...fresh, clogged: y.clogged };
    return +simulate(t, T, sim, { every: 3600 }).yards[i].depth.toFixed(2);
  });
}

export function resolveStorm(s, sim = simulator, T = s.next) {
  const res = simulate(s, T, sim, { frames: true });
  res.cap = capacities(s);
  res.prof = profiles(s);
  if (ghosts) res.ghost = ghostDepths(s, T, sim);
  res.event = s.event;
  const st = storm(T);
  const worst = worstYards(res);
  res.worst = worst;
  res.guess = s.guess.slice();
  res.yards.forEach((y, i) => {
    s.wet[i] += y.pts;
    s.dsum[i] = +(s.dsum[i] + y.depth).toFixed(2);
    y.won = worst.includes(s.guess[i]) ? 1 : 0; // a right flood guess
    s.cash[i] = r1(s.cash[i] + INCOME);
  });
  s.creek = Math.max(0, s.creek - res.creekLoss);
  s.storm = { round: s.round, ...res, sewer: s.sewer };
  delete s.storm.massBalance;
  s.history.push({ round: s.round, T, pts: res.yards.map((y) => y.pts), creek: res.creekLoss,
    depth: res.yards.map((y) => y.depth),
    piped: res.yards.map((y) => y.budget.piped), soaked: res.yards.map((y) => Math.max(0, y.budget.soaked)),
    nbr: res.yards.map((y) => y.budget.toNbr), rain: res.yards[0].budget.rain, won: res.yards.map((y) => y.won),
    cards: ((s.last && s.last.shown) || []).map((x) => (x.swap || x.fizzle ? "" : x.card)), creekPeak: res.creekPeak });
  const hurt = res.yards.map((y, i) => (y.pts ? `${pName(s, i)} ${y.pts} in` : "")).filter(Boolean);
  s.log.unshift(`⛈️ Round ${s.round}: ${st.name} (${st.depth}″) — ${hurt.length ? hurt.join(", ") : "every yard stayed dry"}`
    + (res.creekLoss ? ` · creek −${res.creekLoss}♥` : ""));
  s.yards.forEach((y) => { y.clogged = false; });
  s.peek = s.order.map(() => false);
  s.guess = s.order.map(() => -2);
  s.round++;
  if (s.round > s.rounds) s.finished = true;
  else {
    s.next = rollStorm(stormWindow(s, s.round));              // the finale rolls the biggest storm of the next ten years
    s.event = s.round === s.rounds ? "none" : rollEvent();
  }
  return s;
}

/** Standings: [{p, wet, dsum}] driest first (compete), plus whether the block won (co-op: the creek). */
export function standings(s) {
  // fewest inches of water wins; a tie goes to whoever spent less of their budget
  const rank = s.order.map((_, p) => ({ p, wet: s.wet[p], dsum: s.dsum[p], cash: s.cash[p] }))
    .sort((a, b) => a.wet - b.wet || b.cash - a.cash || a.dsum - b.dsum);
  return { rank, goal: CREEK_GOAL, blockWins: s.creek >= CREEK_GOAL };
}

// ---------------------------------------------------------------- SWMM model
const f2 = (x) => (+x).toFixed(2), f3 = (x) => (+x).toFixed(3);

const inletInv = (pos) => INLET_INV - SEG_DROP * pos;
/** Depth from an inlet's invert to the street gutter. The last inlet on a street sits at the sag (low point). */
export function inletDepth(n, i) {
  const st = streets(n)[streetOf(n, i)];
  return st.indexOf(i) === st.length - 1 ? INLET_DEPTH : UPHILL_DEPTH;
}

/** Street sewer pipes: [{id, from, to, street, pos, yards}] — yards = how many lots drain into it. */
export function sewerLinks(n) {
  const out = [];
  streets(n).forEach((st, k) => st.forEach((i, pos) => {
    out.push({ id: `M${i}`, from: `J${i}`, to: pos < st.length - 1 ? `J${st[pos + 1]}` : "C", street: k, pos, yards: pos + 1 });
  }));
  // where the streets meet, one outfall pipe to the creek (an outfall node takes only one link)
  out.push({ id: "OUT", from: "C", to: "O", street: -1, pos: 2, yards: n });
  return out;
}
export const sewerSize = (s, link) => SEWER_SIZES[Math.min(SEWER_SIZES.length - 1, s.sewer + (link.id === "OUT" ? 2 : 0))];

/** Full-pipe capacity by Manning's equation (cfs) for a circular pipe of d inches at slope S, n = 0.013. */
export function manningFull(dIn, slope) {
  const D = dIn / 12, A = Math.PI * D * D / 4, R = D / 4;
  return (1.49 / 0.013) * A * Math.pow(R, 2 / 3) * Math.sqrt(Math.max(1e-4, slope));
}
/** Capacities for colouring the replay: yard pipes [cfs] and street sewer pipes [cfs], in frame order. */
export function capacities(s) {
  const n = s.order.length;
  const pos = Array(n).fill(0); streets(n).forEach((st) => st.forEach((i, k) => { pos[i] = k; }));
  return {
    pipe: s.yards.map((y, i) => +(manningFull(PIPE_SIZES[y.drain] * pipeK(s, y), (GROUND + y.raise + hillOff(s, i) - inletInv(pos[i]) - PIPE_IN) / 80)
      + 0.3 * y.pumps).toFixed(2)),
    sewer: sewerLinks(n).map((m) => +manningFull(sewerSize(s, m), SEG_DROP / SEG_LEN).toFixed(2)),
  };
}

/** Hillside scenario: how far lot i sits above the lowest lot on its street. */
export function hillOff(s, i) {
  const h = scene(s).hill, n = s.order.length;
  if (!h) return 0;
  const st = streets(n)[streetOf(n, i)];
  return +(h * (st.length - 1 - st.indexOf(i))).toFixed(2);
}
/** Invert elevations (ft): yard low spots, street inlets, the junction C and the creek outfall O. */
export function elevations(s) {
  const n = s.order.length, sts = streets(n);
  const pos = Array(n).fill(0); sts.forEach((st) => st.forEach((i, k) => { pos[i] = k; }));
  const cInv = Math.min(...sts.map((st) => inletInv(st.length)));
  return {
    inv: s.yards.map((y, i) => GROUND + y.raise + hillOff(s, i)),
    jInv: s.order.map((_, i) => inletInv(pos[i])),
    cInv, oInv: cInv - 0.3,
  };
}

/**
 * Long profile of each street for the replay: the inlets in flow order, then C and O.
 * [{ yards: [i…], nodes: [{id, inv, rim}], pipes: [{from, to, d}] (ft), pipeIn }] — heads come from the storm frames.
 */
export function profiles(s) {
  const n = s.order.length, e = elevations(s), segs = sewerLinks(n);
  return streets(n).map((st) => ({
    yards: st,
    ground: st.map((i) => +e.inv[i].toFixed(2)),
    pipeIn: st.map((i) => +(e.jInv[i] + PIPE_IN).toFixed(2)),
    nodes: [
      ...st.map((i) => ({ id: `J${i}`, inv: +e.jInv[i].toFixed(2), rim: +(e.jInv[i] + inletDepth(n, i)).toFixed(2) })),
      { id: "C", inv: +e.cInv.toFixed(2), rim: +(e.cInv + INLET_DEPTH).toFixed(2) },
      { id: "O", inv: +e.oInv.toFixed(2), rim: +(e.oInv + 3).toFixed(2) },
    ],
    pipes: [...st.map((i) => segs.find((m) => m.id === `M${i}`)), segs.find((m) => m.id === "OUT")]
      .map((m) => +(sewerSize(s, m) / 12).toFixed(2)),
  }));
}

/** Write the block as a SWMM .inp. Returns { inp, watch } (watch = objects to record). */
export function buildInp(s, depthIn) {
  const n = s.order.length, ls = lines(n), sts = streets(n), segs = sewerLinks(n);
  const rain = hyetograph(depthIn);
  const { inv, jInv, cInv, oInv } = elevations(s);
  const jDepth = s.order.map((_, i) => inletDepth(n, i));
  const elev = (id) => (id === "O" ? oInv : id === "C" ? cInv : jInv[+id.slice(1)]);
  const L = [];
  const sec = (name, rows) => { L.push(`[${name}]`, ...rows, ""); };
  sec("TITLE", ["Storm Neighbors block", `Round ${s.round || 1}, ${depthIn} in in 2 hours`]);
  sec("OPTIONS", [
    "FLOW_UNITS CFS", "INFILTRATION HORTON", "FLOW_ROUTING DYNWAVE", "LINK_OFFSETS ELEVATION",
    "ALLOW_PONDING YES", "SKIP_STEADY_STATE NO",
    "START_DATE 06/01/2026", "START_TIME 00:00:00", "REPORT_START_DATE 06/01/2026", "REPORT_START_TIME 00:00:00",
    "END_DATE 06/01/2026", "END_TIME 04:00:00",
    "REPORT_STEP 00:05:00", "WET_STEP 00:01:00", "DRY_STEP 00:05:00", "ROUTING_STEP 0:00:05",
    "INERTIAL_DAMPING PARTIAL", "NORMAL_FLOW_LIMITED BOTH", "MIN_SURFAREA 12.557",
  ]);
  sec("EVAPORATION", ["CONSTANT 0.0"]);
  sec("RAINGAGES", ["G1 INTENSITY 0:05 1.0 TIMESERIES STORM"]);
  sec("SUBCATCHMENTS", [
    ";;name gage outlet area_ac imperv% width_ft slope% curb",
    ...s.yards.flatMap((y, i) => [
      `R${i} G1 Y${y.roofTo >= 0 ? y.roofTo : i} ${ROOF_AC} 100 60 25 0`,
      `L${i} G1 Y${y.roofTo >= 0 ? y.roofTo : i} ${LOT_AC} ${y.imperv} 120 2 0`,
    ]),
    ...sts.map((st, k) => `U${k} G1 J${st[0]} ${scene(s).upAc} ${s.uphill ? s.uphill[k] : UP_IMPERV} 400 2 0`),
  ]);
  sec("SUBAREAS", [
    ...s.yards.flatMap((y, i) => [`R${i} ${y.roofN} 0.1 ${f3(y.roofStore)} 0.1 0 OUTLET`, `L${i} 0.015 0.24 0.05 0.2 25 OUTLET`]),
    ...sts.map((_, k) => `U${k} 0.015 0.24 0.05 0.2 25 OUTLET`),
  ]);
  const sk = soakK(s), hz = `${f2(2.5 * sk)} ${f2(0.25 * sk)} 4 7 0`;
  sec("INFILTRATION", [
    ...s.yards.flatMap((_, i) => [`R${i} 3 0.3 4 7 0`, `L${i} ${hz}`]),
    ...sts.map((_, k) => `U${k} ${hz}`),
  ]);
  sec("JUNCTIONS", [";;street inlets: invert, depth to the gutter, init, surcharge, ponded area",
    ...s.order.map((_, i) => `J${i} ${f2(jInv[i])} ${jDepth[i]} 0 0 3000`),
    `C ${f2(cInv)} ${INLET_DEPTH} 0 0 3000`]);
  sec("OUTFALLS", [`O ${f2(oInv)} FREE NO`]);
  if (scene(s).dwf) sec("INFLOWS", [";;combined sewer: sanitary flow enters at the top of each street",
    ...sts.map((st) => `J${st[0]} FLOW "" FLOW 1.0 1.0 ${scene(s).dwf}`)]);
  sec("STORAGE", [";;yard low spots: invert, max depth, init, curve, ..., seepage in/hr",
    ...s.yards.map((y, i) => `Y${i} ${f2(inv[i])} ${DEPTH.max} 0 TABULAR YC${i} 0 0${y.seep ? ` ${y.seep}` : ""}`)]);
  sec("CONDUITS", [
    ...s.yards.map((_, i) => `D${i} Y${i} J${i} 80 0.013 ${f2(inv[i])} ${f2(jInv[i] + PIPE_IN)} 0 0`),
    ...segs.map((m) => `${m.id} ${m.from} ${m.to} ${m.id === "OUT" ? 60 : SEG_LEN} 0.013 ${f2(elev(m.from))} ${f2(elev(m.to))} 0 0`),
  ]);
  const pumps = s.yards.map((y, i) => (y.pumps ? `P${i} Y${i} J${i} PC${i} ON 0.3 0.05` : "")).filter(Boolean);
  if (pumps.length) sec("PUMPS", pumps);
  // property lines: the ridge sits LINE_CREST (+berms) above unraised ground, and never below either yard
  sec("WEIRS", ls.map(([a, b]) => {
    const crest = Math.max(GROUND + Math.min(hillOff(s, a), hillOff(s, b)) + s.crest[lineKey(a, b)], inv[a] + 0.05, inv[b] + 0.05);
    return `W${a}_${b} Y${a} Y${b} TRANSVERSE ${f2(crest)} 3.0 NO 0 0 YES`;
  }));
  sec("XSECTIONS", [
    ...s.yards.map((y, i) => `D${i} CIRCULAR ${f3(PIPE_SIZES[y.drain] / 12 * pipeK(s, y))} 0 0 0 1`),
    ...segs.map((m) => `${m.id} CIRCULAR ${f3(sewerSize(s, m) / 12)} 0 0 0 1`),
    ...ls.map(([a, b]) => `W${a}_${b} RECT_OPEN 6 40 0 0`),
  ]);
  const curves = [];
  s.yards.forEach((y, i) => {
    // a shallow backyard dip; storage cards scale it up
    [[0, 250], [0.5, 1400], [1, 2200], [2, 3000]].forEach(([d, a], k) =>
      curves.push(`YC${i}${k ? "" : " STORAGE"} ${d} ${Math.round(a * y.store)}`));
    if (y.pumps) curves.push(`PC${i} PUMP2 0.05 0`, `PC${i} 0.3 ${f3(0.3 * y.pumps)}`, `PC${i} 10 ${f3(0.3 * y.pumps)}`);
  });
  sec("CURVES", curves);
  sec("TIMESERIES", [...rain.map((v, k) => `STORM ${Math.floor((k * 5) / 60)}:${String((k * 5) % 60).padStart(2, "0")} ${v}`),
    `STORM 2:00 0`]);
  sec("REPORT", ["INPUT NO", "CONTROLS NO", "SUBCATCHMENTS ALL", "NODES ALL", "LINKS ALL"]);
  const watch = {
    subcatch: [...s.order.map((_, i) => `L${i}`), ...s.order.map((_, i) => `R${i}`)],
    node: [...s.order.map((_, i) => `Y${i}`), ...s.order.map((_, i) => `J${i}`), "C", "O"],
    link: [...s.order.map((_, i) => `D${i}`), ...s.yards.map((y, i) => (y.pumps ? `P${i}` : "")).filter(Boolean),
      ...ls.map(([a, b]) => `W${a}_${b}`), ...segs.map((m) => m.id)],
  };
  return { inp: L.join("\n"), watch };
}

// ---------------------------------------------------------------- what-if
/** Expected storms for planning: a few representative storms weighted by their odds for this game. */
export function planningStorms(years) {
  const odds = stormOdds(years);
  const bins = [[1, 2], [5, 10], [25, 50, 100]];
  const rep = [2, 10, 50];
  return bins.map((b, k) => ({ T: rep[k], p: odds.filter((o) => b.includes(o.T)).reduce((a, o) => a + o.p, 0) }));
}

/** How bad one storm is for player p: wet points (plus depth, so small gains count); in co-op, the creek. */
function costOf(res, p, coop, n = res.yards.length) {
  if (coop) return res.creekLoss * 3 + Math.max(0, res.creekPeak - creekErode(n) * 0.7) * 0.5
    + res.yards.reduce((a, y) => a + y.depth, 0) * 0.1;
  return res.yards[p].depth * 12;
}

/**
 * Show a move before it's made: the 10-year storm with and without it.
 * Returns { before, after } where each is the simulate() result.
 */
export function preview(s, p, card, target, T = 10, sim = simulator) {
  const before = simulate(s, T, sim);
  const t = structuredClone(s);
  apply(t, p, card, target);
  const after = simulate(t, T, sim);
  return { before, after };
}

// ---------------------------------------------------------------- computer players
/** All legal, affordable moves for player p: [{slot, target, card}]. */
export function moves(s, p) {
  const out = [];
  s.hands[p].forEach((card, slot) => {
    if (!canAfford(s, p, card)) return;
    targets(s, p, card).forEach((t) => out.push({ slot, target: t, card }));
  });
  return out;
}

const VALUE = { greenst: 3, garden: 5, drain: 5, pavers: 4, barrels: 2, berm: 3, regrade: 2, pump: 5, drywell: 4,
  leaves: 2, forecast: 1, cistern: 6, greenroof: 4, city: 4 };

export function botMove(s, uid, level = "medium", sim = simulator) {
  s = normalize(s);
  const p = s.order.indexOf(uid);
  if (!canPick(s, p)) return undefined;
  if (s.guess[p] === -2) s.guess[p] = botGuess(s, p, level);
  const ms = moves(s, p);
  const coop = s.mode === "coop";
  if (!ms.length) return swap(s, uid, worstSlot(s, p), sim);
  let pick;
  if (level === "easy") pick = ms[Math.floor(Math.random() * ms.length)];
  else if (level === "hard" && sim) pick = bestBySim(s, p, ms, sim, coop);
  else {
    const score = (m) => {
      const c = CARDS[m.card];
      let v = (VALUE[m.card] || 1) - cardCost(s, m.card) * 0.6 + 1;
      if (c.how === "keep") v += coop ? 2 : 1;
      const nasty = c.kind === "foe" || m.card === "regrade";
      if (coop && nasty) v -= 6;
      if (!coop && nasty && s.wet[p] > Math.min(...s.wet)) v += 2;
      if (m.card === "city") v += coop ? 2 : -1;
      if (coop && c.how === "send") v -= 1;
      if (m.target != null && !coop) v += (s.wet[p] - s.wet[m.target]) / 12;
      return v + Math.random() * 2;
    };
    pick = ms.reduce((a, b) => (score(b) > score(a) ? b : a));
    if (score(pick) < 0.5) return swap(s, uid, pick.slot, sim);
  }
  if (!pick) return swap(s, uid, worstSlot(s, p), sim);
  return play(s, uid, pick.slot, pick.target, sim);
}

/** A bot's flood guess: the yard that looks least protected (easy bots guess at random). */
function botGuess(s, p, level) {
  const n = s.order.length;
  if (level === "easy") return Math.floor(Math.random() * (n + 1)) - 1;
  if (s.peek[p] && s.next <= 2) return -1;
  const risk = (i) => {
    const y = s.yards[i];
    return y.imperv / 40 - (y.store - 1) - y.seep / 3 - y.roofStore / 2 + y.raise * 3 + (y.clogged ? 1 : 0)
      + s.yards.filter((o) => o.roofTo === i).length - hillOff(s, i) * 2 + Math.random() * 0.4;
  };
  return s.order.map((_, i) => i).reduce((a, b) => (risk(b) > risk(a) ? b : a));
}
function worstSlot(s, p) {
  let k = 0;
  s.hands[p].forEach((c, i) => { if ((VALUE[c] || 0) < (VALUE[s.hands[p][k]] || 0)) k = i; });
  return k;
}

/**
 * Hard bot: run each move through SWMM against a small set of storms weighted by this game's odds,
 * count what it saves over the rounds left, subtract what it costs, and keep the best. May save up instead.
 */
// SWMM results by model text, shared across moves (the lobby asks a bot for its move twice, and the board changes little)
const botCache = new Map();
function bestBySim(s, p, ms, sim, coop) {
  const plan = planningStorms(s.years);
  const left = s.rounds - s.round + 1;
  const run = (st, T) => {
    const { inp } = buildInp(st, storm(T).depth);
    const key = T + inp;
    if (!botCache.has(key)) {
      if (botCache.size > 400) botCache.clear();
      botCache.set(key, simulate(st, T, sim, { every: 3600 }));
    }
    return botCache.get(key);
  };
  const expected = (st) => plan.reduce((a, { T, p: w }) => a + w * costOf(run(st, T), p, coop), 0);
  const othersHurt = (st) => plan.reduce((a, { T, p: w }) => {
    const r = run(st, T);
    return a + w * r.yards.reduce((b, y, i) => b + (i === p ? 0 : y.depth * 12), 0);
  }, 0);
  const base = expected(s), baseOthers = coop ? 0 : othersHurt(s);
  // the budget never refills, so a $k is worth more when it has to last more rounds
  const price = (coop ? 0.15 : 0.6) * Math.max(0.5, Math.min(3, (left * 2.5) / Math.max(1, s.cash[p])));
  let best = null, bestScore = 0.3;     // a move has to beat saving up
  for (const m of ms) {
    const t = structuredClone(s);
    apply(t, p, m.card, m.target);
    const c = CARDS[m.card];
    const lasts = m.card === "leaves" ? 1 : m.card === "forecast" ? 0 : left;
    let gain = (base - expected(t)) * lasts - cardCost(s, m.card) * price;
    if (!coop) gain += (othersHurt(t) - baseOthers) * 0.25 * lasts;
    if (m.card === "forecast") gain = 0.4;
    if (gain + Math.random() * 0.01 > bestScore) { bestScore = gain; best = m; }
  }
  return best;
}

/** "Play again": same seats and options, fresh block. */
export function rematchPlayers(s) {
  return s.order.map((uid) => ({ uid, name: s.names[uid] }));
}

/** Teacher mode: anyone at the table may choose the next storm and the round's event, to show a point. */
export function setNext(s, uid, T, ev) {
  s = normalize(s);
  if (!s.teach || s.finished || !s.order.includes(uid)) return undefined;
  if (T != null && STORMS.some((x) => x.T === T)) s.next = T;
  if (ev != null && EVENTS[ev]) s.event = ev;
  return s;
}
