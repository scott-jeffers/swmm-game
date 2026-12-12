// Quick look at how much water each storm puts in a yard, before and after some cards.
import { loadSwmm } from "../engine/swmm.js";
import * as G from "../game/logic.js";
const swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
G.setSimulator(swmm.run);
const players = [1, 2, 3, 4].map((i) => ({ uid: "u" + i, name: "P" + i }));
const show = (label, s) => {
  const row = G.STORMS.map((st) => {
    const { inp, watch } = G.buildInp(s, st.depth);
    const t0 = performance.now();
    const r = swmm.run(inp, { watch });
    if (!r.ok) return "ERR " + r.error;
    const d = s.order.map((_, i) => r.peak.node["Y" + i].depth.toFixed(2) + (r.total.flood["Y" + i] > 1 ? "!" : "")).join("/");
    return `${st.T}y:${d} st${r.peak.node.S.depth.toFixed(1)} ${Math.round(performance.now() - t0)}ms`;
  });
  console.log(label.padEnd(26), row.join("  "));
};
const s = G.newState(players, {});
show("4p baseline", s);
const a = structuredClone(s); a.yards[0].drain = 2; a.yards[0].imperv = 15; show("P1 drain10 + imperv15", a);
const b = structuredClone(s); b.yards[0].pumps = 1; show("P1 pump", b);
const c = structuredClone(s); c.yards[0].raise = 1.0; show("P1 regrade +1", c);
const d = structuredClone(s); d.yards[0].roofTo = 1; show("P1 downspout->P2", d);
const e = structuredClone(s); e.yards[0].store = 1.8; e.yards[0].seep = 3; show("P1 cistern+drywell", e);
const f = structuredClone(s); f.sewer = 4; show("sewer 24", f);
const g = structuredClone(s); g.crest["0-1"] = 1.6; show("berm 0-1 x2", g);
show("2p baseline", G.newState(players.slice(0, 2), {}));
console.log(G.stormOdds(5).map((o) => `${o.T}:${(o.p * 100).toFixed(1)}%`).join(" "));
