// Creek peak (cfs) for a fresh block in every storm, against the erosive flow. `node tools/creekpeaks.mjs`
import { loadSwmm } from "../engine/swmm.js";
import * as G from "../game/logic.js";
const swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
G.setSimulator(swmm.run);
const ps = (n) => Array.from({ length: n }, (_, i) => ({ uid: "b" + i, name: "B" + i }));
for (const n of [2, 3, 4]) {
  const s = G.normalize(G.newState(ps(n), { rounds: 8, years: 1 }));
  console.log(n, "players, erodes at", G.creekErode(n), "cfs |", G.STORMS.map((x) => { const r = G.simulate(s, x.T); return `${x.T}-yr ${r.creekPeak} (−${r.creekLoss})`; }).join("  "));
}
