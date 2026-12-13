// Plays many bot games through SWMM and reports how they end. node tools/balance.mjs [games] [players]
import { loadSwmm } from "../engine/swmm.js";
import * as G from "../game/logic.js";
const swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
G.setSimulator(swmm.run);
G.setGhosts(false);       // skip the "without your cards" runs: faster, same results
const games = +(process.argv[2] || 6), n = +(process.argv[3] || 4);
const tally = {};
const plays = {};
for (const mode of ["compete", "coop"]) for (const lineup of [["easy"], ["medium"], ["hard"], ["hard", "medium", "easy", "medium"]]) {
  const key = `${mode} ${lineup.join("/")}`;
  const t = (tally[key] = { worth: 0, home: 0, cash: 0, creek: 0, wins: 0, byLevel: {} });
  for (let g = 0; g < games; g++) {
    const players = Array.from({ length: n }, (_, i) => ({ uid: "b" + i, name: "B" + i }));
    let s = G.newState(players, { mode, rounds: 8, years: 5 });
    const lv = players.map((_, i) => lineup[(i + g) % lineup.length]);
    while (!s.finished) {
      const p = s.turn;
      const next = G.botMove(structuredClone(s), s.order[p], lv[p]);
      if (next.last && next.last.shown && next.last.n !== (s.last && s.last.n)) next.last.shown.forEach((x) => { if (x.card) plays[x.card] = (plays[x.card] || 0) + 1; });
      s = JSON.parse(JSON.stringify(next));
    }
    const st = G.standings(s);
    t.worth += st.avg / games; t.creek += s.creek / games; t.wins += st.blockWins ? 1 : 0;
    t.home += s.value.reduce((a, b) => a + b, 0) / n / games; t.cash += s.cash.reduce((a, b) => a + b, 0) / n / games;
    const w = st.rank[0].p; t.byLevel[lv[w]] = (t.byLevel[lv[w]] || 0) + 1;
  }
}
console.table(Object.fromEntries(Object.entries(tally).map(([k, t]) => [k, {
  worth: t.worth.toFixed(1), home: t.home.toFixed(1), cash: t.cash.toFixed(1), creek: t.creek.toFixed(1),
  coopWins: t.wins, winnerLevel: JSON.stringify(t.byLevel) }])));
console.log("cards played:", Object.entries(plays).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(" "));
