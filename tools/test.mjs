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
{ // a fresh block's 5-year storm leaves the creek alone; its 10-year storm scours it
  assert.equal(G.simulate(s4(), 5).creekLoss, 0, "5-yr storm leaves the creek alone");
  assert.ok(G.simulate(s4(), 10).creekLoss >= 1, "10-yr storm scours the creek");
}
{ // keeping water on the lot pipes less to the street and keeps the yard drier
  const a = s4(), b = s4(); b.yards[0].imperv = 15; b.yards[0].seep = 2;
  const ra = G.simulate(a, 10).yards[0], rb = G.simulate(b, 10).yards[0];
  assert.ok(rb.budget.piped < ra.budget.piped && rb.depth < ra.depth);
}
{ // wet points: dry 0, soggy 1, flooded 2, house 4, +1 for a flooded street
  assert.deepEqual([0.1, 0.4, 0.8, 1.3].map((d) => G.wetPoints(d)), [1, 5, 10, 16]);
  assert.equal(G.wetPoints(0), 0);
}
{ // a deep yard spills over the property line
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
  assert.ok(s.cash.every((c) => c >= 0) && s.wet.every((v) => v >= 0));
  const st = G.standings(s);
  results.push({ n, mode, lv: lv.join(","), wet: st.rank.map((r) => r.wet).join("/"), creek: s.creek, storms: s.history.map((h) => h.T).join(",") });
}
console.table(results);

// simultaneous picks: anyone can pick, once; picks stay hidden until the last one, then reveal + storm
let s = G.normalize(G.newState(players(2)));
s.hands[0] = ["leaves", "drain", "berm", "cistern"];
assert.equal(G.play(structuredClone(s), "b0", 0, null), undefined, "leaves needs a target");
const early = G.play(structuredClone(s), "b1", 0, s.hands[1][0] === "leaves" || s.hands[1][0] === "berm" ? 0 : null)
  || G.swap(structuredClone(s), "b1", 0);
assert.ok(early && early.picks[1] && !early.picks[0], "b1 can pick before b0");
assert.equal(G.swap(structuredClone(early), "b1", 0), undefined, "one pick a round");
const back = G.unpick(structuredClone(early), "b1");
assert.ok(back && !back.picks[1] && back.hands[1].length === 4, "a pick can be taken back");
s.cash[0] = 1;
assert.equal(G.play(structuredClone(s), "b0", 3, null), undefined, "can't afford the cistern");
let r = G.play(structuredClone(s), "b0", 2, 1);
assert.equal(r.cash[0], 1, "cost is paid at the reveal");
assert.equal(r.history.length, 0, "no storm until everyone picks");
r = G.swap(r, "b1", 0);
assert.equal(r.history.length, 1, "last pick reveals and runs the storm");
assert.equal(r.crest["0-1"], G.LINE_CREST + 0.4, "berm applied at the reveal");
assert.ok(r.last.shown.length === 2 && r.picks.every((x) => !x) && r.hands.every((h) => h.length === 4));
// the weather radio shows next round's storm after the reveal
let f = G.normalize(G.newState(players(2)));
f.hands[0] = ["forecast", "drain", "drain", "drain"];
f = G.play(f, "b0", 0, null); f = G.swap(f, "b1", 0);
assert.ok(f.peek[0] && !f.peek[1] && f.history.length === 1, "radio peek survives the storm");
// petition the city upsizes the sewer
let c = G.normalize(G.newState(players(3)));
c.hands[0] = ["city", "drain", "drain", "drain"];
const c1 = G.play(structuredClone(c), "b0", 0, null);
const c2 = G.swap(G.swap(c1, "b1", 0), "b2", 0);
assert.equal(c2.sewer, 1, "sewer upsized");
// the pick timer saves up for players who ran out of time
let tm = G.normalize(G.newState(players(2)));
tm = G.timeOut(tm, ["b1"]);
assert.ok(tm.picks[1] && tm.picks[1].swap && !tm.picks[0], "timed-out seat saved up");
assert.equal(G.timeOut(tm, ["b1"]), undefined, "no double time-out");
// scenarios all run; each one changes the block the way its text says
{
  const run = (sc) => { const s = G.normalize(G.newState(players(3), { scene: sc })); return G.simulate(s, 10); };
  const base = run("suburb"), hill = run("hill"), up = run("uphill"), cso = run("cso");
  assert.ok(hill.yards[2].depth > base.yards[2].depth, "hillside: the low lot gets everyone's spill");
  assert.ok(hill.yards[0].depth < base.yards[0].depth, "hillside: the high lot drains down");
  assert.ok(up.creekPeak > base.creekPeak, "development uphill: a bigger creek peak");
  assert.ok(cso.creekPeak > base.creekPeak, "combined sewer: sewage plus rain");
}
// round events change the storm
{
  const s = G.normalize(G.newState(players(3)));
  const at = (ev) => { const t = structuredClone(s); t.event = ev; return G.simulate(t, 10).yards[1].depth; };
  assert.ok(at("frozen") > at("none") && at("none") > at("drought"), "frozen ground soaks less, a dry spell more");
  assert.ok(at("autumn") > at("none"), "leafy autumn slows the yard pipes");
  const g = structuredClone(s); g.event = "grant";
  assert.equal(G.cardCost(g, "garden"), 2, "green grant takes $1k off keep cards");
  assert.equal(G.cardCost(g, "drain"), 2, "but not send cards");
}
// a right flood guess is counted; ghost depth shows the yard without its cards; the last storm is the finale
{
  let s = G.normalize(G.newState(players(2), { rounds: 6 }));
  s.yards[0].store = 2.2; s.yards[0].seep = 3; s.next = 25;
  s = G.guess(s, "b0", 1); s = G.guess(s, "b1", 0);
  s = G.swap(G.swap(s, "b0", 0), "b1", 0);
  const r = s.storm;
  assert.deepEqual(r.worst, [1], "the unprotected yard floods worst");
  assert.ok(r.yards[0].won === 1 && r.yards[1].won === 0, "right guess paid");
  assert.ok(r.ghost[0] > r.yards[0].depth && r.ghost[1] === null, "ghost depth without your cards");
  assert.ok(s.guess.every((x) => x === -2), "guesses reset");
  assert.ok(s.history[0].piped.length === 2 && s.history[0].cards.length === 2, "history keeps the recap numbers");
  while (!s.finished) {
    if (s.round === s.rounds) assert.ok(G.stormWindow(s, s.round) === 10 && s.event === "none", "finale rolls the worst storm of a decade");
    s = G.swap(G.swap(s, "b0", 0), "b1", 0);
  }
}
// green street: a shared project everyone on the street pays for
{
  let s = G.normalize(G.newState(players(3)));
  s.hands[0] = ["greenst", "drain", "drain", "drain"];
  const before = G.simulate(s, 10).creekPeak;
  s = G.swap(G.swap(G.play(s, "b0", 0, null), "b1", 0), "b2", 0);
  assert.equal(s.uphill[0], G.SCENES.suburb.upImperv - 15, "uphill less paved");
  assert.ok(G.simulate(s, 10).creekPeak < before, "lower creek peak");
}
// an old v0.1 game state still loads
const old = { order: ["a", "b"], names: {}, yards: [{ raise: 0 }, {}], value: [30, 30], hands: [["drain"]], next: 2 };
assert.ok(G.normalize(old).cash.length === 2);
console.log("all tests passed");
