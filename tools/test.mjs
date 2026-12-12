// Plays whole games with bots through the real SWMM engine, and checks the model. node tools/test.mjs
import assert from "node:assert/strict";
import { loadSwmm } from "../engine/swmm.js";
import * as G from "../game/logic.js";
const swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
G.setSimulator(swmm.run);
const players = (n) => Array.from({ length: n }, (_, i) => ({ uid: "b" + i, name: "Bot" + i }));

// odds add up; rain totals match the storm depth
for (const y of [1, 5, 10]) assert.ok(Math.abs(G.stormOdds(y).reduce((a, o) => a + o.p, 0) - 1) < 1e-9);
for (const st of G.STORMS) assert.ok(Math.abs(G.hyetograph(st.depth).reduce((a, b) => a + b, 0) / 12 - st.depth) < 0.01);

// the model: every player count runs, conserves water, and wires every yard to the creek
for (const n of [2, 3, 4]) {
  const s = G.normalize(G.newState(players(n)));
  const { inp, watch } = G.buildInp(s, G.storm(100).depth);
  const r = swmm.run(inp, { watch });
  assert.ok(r.ok, r.error);
  assert.ok(Math.abs(r.massBalance.runoff) < 1 && Math.abs(r.massBalance.flow) < 1, `continuity ${JSON.stringify(r.massBalance)}`);
  for (let i = 0; i < n; i++) assert.ok(r.total.vol[`D${i}`] > 100, `yard ${i} drains to its inlet`);
  assert.ok(r.peak.node.O.inflow > 1, "water reaches the creek");
  const res = G.simulate(s, 10);
  for (const y of res.yards) {
    const b = y.budget, sum = b.soaked + b.piped + b.toNbr + b.flooded + b.left;
    assert.ok(Math.abs(sum - b.rain) < 2, "water budget closes");
    assert.ok(b.soaked > 0 && b.piped > 0);
  }
}

// cause and effect the game teaches
const s4 = () => G.normalize(G.newState(players(4)));
{ // a bigger pipe drains you faster and sends more to the creek
  const a = s4(), b = s4(); b.yards[0].drain = 3;
  const ra = G.simulate(a, 10), rb = G.simulate(b, 10);
  assert.ok(rb.yards[0].depth < ra.yards[0].depth - 0.2);
  assert.ok(rb.creekPeak > ra.creekPeak);
}
{ // everyone piping overloads the shared sewer and floods the street
  const a = s4(); a.yards.forEach((y) => { y.drain = 4; });
  const r = G.simulate(a, 25);
  assert.ok(r.streets.some(Boolean), "street floods");
  assert.ok(r.creekLoss > 0, "creek erodes");
}
{ // keeping water on the lot cuts the fee
  const a = s4(), b = s4(); b.yards[0].imperv = 15; b.yards[0].seep = 2;
  assert.ok(G.simulate(b, 2).yards[0].fee < G.simulate(a, 2).yards[0].fee);
}
{ // a deep yard spills over the property line; a downspout moves water next door
  const a = s4(); a.yards[0].roofTo = 1;
  const r = G.simulate(a, 2), base = G.simulate(s4(), 2);
  assert.ok(r.yards[1].depth > base.yards[1].depth + 0.05 && r.yards[0].depth < base.yards[0].depth - 0.05);
  const c = s4(); c.yards[0].raise = 0.3;
  assert.ok(G.simulate(c, 25).yards[0].budget.toNbr > 100, "regraded yard spills to neighbours");
}

// full bot games
const levels = ["easy", "medium", "hard"];
const results = [];
for (const n of [2, 3, 4]) for (const mode of ["compete", "coop"]) {
  let s = G.newState(players(n), { mode, rounds: 4, years: 5 });
  const lv = s.order.map((_, i) => levels[(i + n) % 3]);
  let turns = 0;
  while (!s.finished) {
    const next = G.botMove(structuredClone(s), s.order[s.turn], lv[s.turn]);
    assert.ok(next, "bot found a move");
    s = JSON.parse(JSON.stringify(next));          // like a Firebase round trip
    assert.ok(++turns < 100);
  }
  assert.equal(s.history.length, 4);
  assert.ok(s.storm.frames.length > 20 && s.storm.cap);
  assert.ok(s.cash.every((c) => c >= 0) && s.value.every((v) => v >= 0));
  const st = G.standings(s);
  results.push({ n, mode, lv: lv.join(","), worth: st.rank.map((r) => r.worth).join("/"), creek: s.creek, storms: s.history.map((h) => h.T).join(",") });
}
console.table(results);

// illegal moves are refused
let s = G.normalize(G.newState(players(2)));
assert.equal(G.play(structuredClone(s), "b1", 0, null), undefined, "not b1's turn");
s.hands[0] = ["leaves", "drain", "berm", "cistern"];
assert.equal(G.play(structuredClone(s), "b0", 0, null), undefined, "leaves needs a target");
assert.ok(G.play(structuredClone(s), "b0", 0, 1), "leaves on b1");
s.cash[0] = 1;
assert.equal(G.play(structuredClone(s), "b0", 3, null), undefined, "can't afford the cistern");
const paid = G.play(structuredClone(s), "b0", 2, 1);
assert.equal(paid.cash[0], 0, "berm costs $1k");
// an old v0.1 game state still loads
const old = { order: ["a", "b"], names: {}, yards: [{ raise: 0 }, {}], value: [30, 30], hands: [["drain"]], next: 2 };
assert.ok(G.normalize(old).cash.length === 2);
console.log("all tests passed");
