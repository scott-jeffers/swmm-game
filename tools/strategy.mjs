// Pits fixed strategies against the bots through real SWMM. node tools/strategy.mjs [players] [games] [strategies…]
// Strategies: hoard (never plays, always swaps), green (keep cards only), pipe (send cards only), easy, medium, hard.
// Design target: hoard loses to easy most of the time.
import { loadSwmm } from "../engine/swmm.js";
import * as G from "../game/logic.js";
const swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
G.setSimulator(swmm.run);
G.setGhosts(false);       // skip the "without your cards" runs: faster, same results

const KEEP = ["garden", "pavers", "barrels", "cistern", "drywell", "greenroof"], SEND = ["drain", "pump"];
function only(s, p, set) {
  const h = s.hands[p];
  for (let k = 0; k < h.length; k++) if (set.includes(h[k]) && G.canAfford(s, p, h[k]) && G.targets(s, p, h[k]).length) return G.play(s, s.order[p], k, null);
  return G.swap(s, s.order[p], 0);
}
export const STRATS = {
  hoard: (s, p) => G.swap(s, s.order[p], 0),
  green: (s, p) => only(s, p, KEEP),
  pipe: (s, p) => only(s, p, SEND),
  easy: (s, p) => G.botMove(s, s.order[p], "easy"),
  medium: (s, p) => G.botMove(s, s.order[p], "medium"),
  hard: (s, p) => G.botMove(s, s.order[p], "hard"),
};

/** Plays `games` compete games, rotating seats. Returns per-strategy averages, wins, and head-to-head beats. */
export function run(n, games, lineup, opts = {}) {
  const res = Object.fromEntries(lineup.map((l) => [l, { worth: 0, home: 0, cash: 0, wins: 0, seats: 0 }]));
  const beats = {};     // beats["a>b"] = games where a's best seat finished above b's best seat
  let creek = 0;
  for (let g = 0; g < games; g++) {
    const players = Array.from({ length: n }, (_, i) => ({ uid: "b" + i, name: "B" + i }));
    let s = G.newState(players, { mode: opts.mode || "compete", rounds: 8, years: opts.years || 5 });
    const lv = players.map((_, i) => lineup[(i + g) % lineup.length]);
    while (!s.finished) { const p = s.turn; s = JSON.parse(JSON.stringify(STRATS[lv[p]](structuredClone(s), p))); }
    const st = G.standings(s);
    creek += s.creek / games;
    lv.forEach((l, i) => { const r = res[l]; r.worth += G.worth(s, i); r.home += s.value[i]; r.cash += s.cash[i]; r.seats++; });
    res[lv[st.rank[0].p]].wins++;
    const best = {};
    lv.forEach((l, i) => { best[l] = Math.max(best[l] ?? -1e9, G.worth(s, i)); });
    for (const a in best) for (const b in best) if (a !== b && best[a] > best[b]) beats[`${a}>${b}`] = (beats[`${a}>${b}`] || 0) + 1;
  }
  for (const l in res) { const r = res[l]; r.worth = +(r.worth / r.seats).toFixed(1); r.home = +(r.home / r.seats).toFixed(1); r.cash = +(r.cash / r.seats).toFixed(1); }
  return { res, beats, creek: +creek.toFixed(1) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [n = "3", games = "12", ...lineup] = process.argv.slice(2);
  const out = run(+n, +games, lineup.length ? lineup : ["hoard", "easy", "easy"]);
  console.table(out.res);
  console.log("head to head:", out.beats, "creek avg", out.creek);
}
