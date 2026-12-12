// How each storm plays out on a fresh block, and what single cards / whole-block strategies do to it.
//   node tools/tune.mjs [players]
import { loadSwmm } from "../engine/swmm.js";
import * as G from "../game/logic.js";
const swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
G.setSimulator(swmm.run);
const n = +(process.argv[2] || 4);
const players = Array.from({ length: n }, (_, i) => ({ uid: "u" + i, name: "P" + i }));
const fresh = () => G.normalize(G.newState(players, {}));
const Ts = [2, 10, 25, 100];
const show = (label, s) => {
  const cells = Ts.map((T) => {
    const r = G.simulate(s, T);
    const y = r.yards.map((v) => v.depth.toFixed(2) + (v.dmgStreet ? "s" : "")).join("/");
    const d = r.yards.map((v) => (v.damage + v.bill).toFixed(1)).join(" ");
    return `${T}y ${y} [${d}] Q${r.creekPeak.toFixed(1)}${r.creekLoss ? "!" + r.creekLoss : ""}`;
  });
  console.log(label.padEnd(18), cells.join(" | "));
};
const mut = {
  "baseline": () => {},
  "P0 pipe 12in": (s) => { s.yards[0].drain = 4; },
  "P0 pipe 8in": (s) => { s.yards[0].drain = 2; },
  "P0 pump x2": (s) => { s.yards[0].pumps = 2; },
  "P0 regrade": (s) => { s.yards[0].raise = 0.3; },
  "P0 garden x2": (s) => { s.yards[0].imperv = 25; s.yards[0].store = 1.3; s.yards[0].seep = 1; },
  "P0 pavers x2": (s) => { s.yards[0].imperv = 15; },
  "P0 cistern": (s) => { s.yards[0].store = 1.6; },
  "P0 drywell x2": (s) => { s.yards[0].seep = 3; },
  "P0 barrels x4": (s) => { s.yards[0].roofStore = 1.0; },
  "P0 downspout>1": (s) => { s.yards[0].roofTo = 1; },
  "P0 berm 0-1": (s) => { s.crest["0-1"] += 0.4; },
  "ALL pipe 8in": (s) => s.yards.forEach((y) => { y.drain = 2; }),
  "ALL pipe 12in": (s) => s.yards.forEach((y) => { y.drain = 4; }),
  "ALL green": (s) => s.yards.forEach((y) => { y.imperv = 20; y.store = 1.6; y.seep = 2; y.roofStore = 0.55; }),
  "ALL 12in, city+2": (s) => { s.yards.forEach((y) => { y.drain = 4; }); s.sewer = 2; },
};
const only = process.argv[3];
for (const [k, f] of Object.entries(mut)) { if (only && !k.includes(only)) continue; const s = fresh(); f(s); show(k, s); }
console.log("odds/round (5 yr):", G.stormOdds(5).map((o) => `${o.T}:${(o.p * 100).toFixed(0)}%`).join(" "));
