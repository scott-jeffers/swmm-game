// Plays whole games with bots through the real SWMM engine. node tools/test.mjs
import assert from "node:assert/strict";
import { loadSwmm } from "../engine/swmm.js";
import * as G from "../game/logic.js";
const swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
G.setSimulator(swmm.run);

// odds add up
for (const y of [1, 5, 10]) assert.ok(Math.abs(G.stormOdds(y).reduce((a, o) => a + o.p, 0) - 1) < 1e-9);
// rain totals match the storm depth
for (const st of G.STORMS) assert.ok(Math.abs(G.hyetograph(st.depth).reduce((a, b) => a + b, 0) / 12 - st.depth) < 0.01);

const levels = ["easy", "medium", "hard"];
const results = [];
for (const n of [2, 3, 4]) for (const mode of ["compete", "coop"]) for (let g = 0; g < 3; g++) {
  const players = Array.from({ length: n }, (_, i) => ({ uid: "b" + i, name: "Bot" + i }));
  let s = G.newState(players, { mode, rounds: 6, years: 5 });
  const lv = players.map((_, i) => levels[(i + g) % 3]);
  let turns = 0;
  while (!s.finished) {
    const uid = s.order[s.turn];
    const next = G.botMove(structuredClone(s), uid, lv[s.turn]);
    assert.ok(next, "bot found a move");
    s = JSON.parse(JSON.stringify(next));          // like a Firebase round trip
    assert.ok(++turns < 200);
  }
  assert.equal(s.history.length, 6);
  assert.ok(s.storm.frames.length > 20);
  results.push({ n, mode, lv: lv.join(","), value: s.value.join("/"), storms: s.history.map((h) => h.T).join(",") });
}
console.table(results);

// illegal moves are refused
let s = G.newState([{ uid: "a", name: "A" }, { uid: "b", name: "B" }]);
assert.equal(G.play(structuredClone(s), "b", 0, null), undefined, "not b's turn");
s.hands[0] = ["leaves", "drain", "berm"];
assert.equal(G.play(structuredClone(s), "a", 0, null), undefined, "leaves needs a target");
assert.ok(G.play(structuredClone(s), "a", 0, 1), "leaves on b");
// downspout really moves water to the neighbour
s = G.newState([{ uid: "a", name: "A" }, { uid: "b", name: "B" }]);
const before = swmm.run(...Object.values(G.buildInp(s, 1.7)).map((v, i) => (i ? { watch: v } : v)));
s.yards[0].roofTo = 1;
const after = swmm.run(...Object.values(G.buildInp(s, 1.7)).map((v, i) => (i ? { watch: v } : v)));
assert.ok(after.peak.node.Y1.depth > before.peak.node.Y1.depth + 0.05);
assert.ok(after.peak.node.Y0.depth < before.peak.node.Y0.depth - 0.05);
console.log("all tests passed");
