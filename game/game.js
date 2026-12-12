import { startRoom, esc } from "../shared/room.js";
import { sfx, toast, confetti, buzz, modal } from "../shared/fx.js";
import { loadSwmm } from "../engine/swmm.js";
import * as G from "./logic.js";

const RULES = `<h2>⛈️ How to play Storm Neighbors</h2>
<p class="muted">Everyone owns a yard on the same block. Keep the water out of your house — even if it ends up in your neighbour's.</p>
<ul>
  <li>You hold <b>3 cards</b>. On your turn, <b>play one</b> (or swap one you can't use) and draw back to 3.</li>
  <li>When everyone has played, a <b>storm</b> hits. It's rolled by return period: each round stands for several years, and you get the biggest storm of those years.</li>
  <li>The real <b>EPA SWMM 5.2</b> engine routes the rain off every roof and lawn, through the yard drains and the street sewer, and over the property lines.</li>
  <li>Water in your yard costs home value: soggy lawn −1, flooded yard −3, water in the house −5, flooded out −8.</li>
  <li><b>Compete</b>: highest home value after the last storm wins. <b>Co-op</b>: the block wins together if homes keep 70% of their value on average.</li>
</ul>
<h3>Things to know</h3>
<ul>
  <li>Property lines are low ridges. Water higher than the ridge spills to the neighbour — both ways.</li>
  <li>Bigger yard drains help you, but they all feed the same street sewer. If it fills, everyone backs up.</li>
  <li>Some cards are mean. 😈</li>
</ul>`;

const app = document.getElementById("app");
let swmm;
try {
  swmm = await loadSwmm(new URL("../engine/swmm5.wasm", import.meta.url));
  G.setSimulator(swmm.run);
} catch (e) {
  app.innerHTML = `<main class="card"><h2>Couldn't start the SWMM engine</h2><p class="muted">${esc(e.message)}</p></main>`;
  throw e;
}

// ---------------------------------------------------------------- board geometry
const VW = 360;
function layout(n) {
  if (n === 4) {
    const st = 40, h = 150, w = VW / 2;
    return {
      H: st * 2 + h * 2,
      streets: [{ y: 0, h: st }, { y: st + h * 2, h: st }],
      lots: [0, 1, 2, 3].map((i) => ({ x: (i % 2) * w, y: st + Math.floor(i / 2) * h, w, h, front: i < 2 ? "top" : "bottom" })),
    };
  }
  const st = 44, h = n === 2 ? 210 : 230, w = VW / n;
  return { H: h + st, streets: [{ y: h, h: st }], lots: Array.from({ length: n }, (_, i) => ({ x: i * w, y: 0, w, h, front: "bottom" })) };
}
function lineGeom(L, a, b) {
  const A = L.lots[a], B = L.lots[b];
  if (A.y === B.y) { const x = Math.max(A.x, B.x); return { x1: x, y1: A.y, x2: x, y2: A.y + A.h, dx: B.x > A.x ? 1 : -1, dy: 0 }; }
  const y = Math.max(A.y, B.y); return { x1: A.x, y1: y, x2: A.x + A.w, y2: y, dx: 0, dy: B.y > A.y ? 1 : -1 };
}
const pondOf = (l) => ({ cx: l.x + l.w * 0.58, cy: l.front === "bottom" ? l.y + l.h * 0.36 : l.y + l.h * 0.64, rx: l.w * 0.34, ry: l.h * 0.17 });
const houseOf = (l) => {
  const w = l.w * 0.4, h = l.h * 0.2;
  return { x: l.x + l.w * 0.5 - w / 2, y: l.front === "bottom" ? l.y + l.h - h - 12 : l.y + 12, w, h };
};

function depthColor(d) {
  if (d >= G.DEPTH.house) return "#ff6b6b";
  if (d >= G.DEPTH.flooded) return "#4da3ff";
  return "#6fc3ff";
}

// ---------------------------------------------------------------- replay of the last storm
const REPLAY_MS = 7000;
let replay = null;     // { key, start, done }
let rerenderNow = null;
let raf = 0;

function frameAt(storm, t) {
  const fr = storm.frames;
  const k = Math.min(fr.length - 1, Math.floor(t * (fr.length - 1)));
  return fr[k];
}

function tick(el, s) {
  cancelAnimationFrame(raf);
  if (!replay || !s.storm) return;
  const n = s.order.length, ls = G.lines(n), L = layout(n);
  const t = Math.min(1, (performance.now() - replay.start) / REPLAY_MS);
  const f = frameAt(s.storm, t);
  const peakRain = Math.max(...s.storm.frames.map((x) => x[0])) || 1;
  const svg = el.querySelector(".sn-board");
  if (!svg) return;
  s.order.forEach((_, i) => drawPond(svg, L.lots[i], f[1 + i], i));
  const sd = f[1 + n];
  svg.querySelectorAll(".sn-streetwater").forEach((r) => r.setAttribute("opacity", Math.min(0.75, Math.max(0, (sd - 2) / 2.5)).toFixed(2)));
  ls.forEach(([a, b], k) => {
    const q = f[2 + n + k], arr = svg.querySelector(`[data-flow="${a}-${b}"]`);
    if (!arr) return;
    const g = lineGeom(L, a, b), sgn = q >= 0 ? 1 : -1;
    const mx = (g.x1 + g.x2) / 2, my = (g.y1 + g.y2) / 2;
    const ang = Math.atan2(g.dy * sgn, g.dx * sgn) * 180 / Math.PI;
    arr.setAttribute("transform", `translate(${mx} ${my}) rotate(${ang})`);
    arr.setAttribute("opacity", Math.min(1, Math.abs(q) / 0.3).toFixed(2));
  });
  const rain = el.querySelector(".sn-rain");
  if (rain) rain.style.opacity = (Math.min(1, f[0] / peakRain) * 0.9).toFixed(2);
  const clock = el.querySelector(".sn-clock");
  if (clock) {
    const mins = Math.round(t * 240);
    clock.textContent = `⏱ ${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")} · ${f[0].toFixed(1)} in/hr`;
  }
  if (t < 1) raf = requestAnimationFrame(() => tick(el, s));
  else { replay.done = true; if (rerenderNow) rerenderNow(); }
}

function drawPond(svg, l, d, i) {
  const p = pondOf(l), e = svg.querySelector(`[data-pond="${i}"]`), tx = svg.querySelector(`[data-depth="${i}"]`);
  if (!e) return;
  const k = Math.min(1, d / G.DEPTH.max);
  e.setAttribute("rx", (p.rx * (0.12 + 0.88 * Math.sqrt(k))).toFixed(1));
  e.setAttribute("ry", (p.ry * (0.12 + 0.88 * Math.sqrt(k))).toFixed(1));
  e.setAttribute("fill", depthColor(d));
  e.setAttribute("opacity", d < 0.02 ? 0 : (0.55 + 0.4 * k).toFixed(2));
  if (tx) tx.textContent = d >= 0.05 ? `${d.toFixed(1)} ft` : "";
  const h = svg.querySelector(`[data-housewater="${i}"]`);
  if (h) h.setAttribute("opacity", d >= G.DEPTH.house ? 0.85 : 0);
}

// ---------------------------------------------------------------- UI state
let sel = -1;            // selected card slot
let busy = false;
let prev = null;
let showLog = false;

function badges(y) {
  const b = [`🔧${G.PIPE_SIZES[y.drain]}″`];
  if (y.imperv < 45) b.push(`🧱${y.imperv}%`);
  if (y.store > 1) b.push(`🏺×${y.store.toFixed(1)}`);
  if (y.pumps) b.push(`⚡${y.pumps}`);
  if (y.seep) b.push(`🕳️`);
  if (y.roofStore > 0.06) b.push(y.roofN > 0.05 ? "🌿" : "🛢️");
  if (y.raise) b.push(`▲${y.raise}′`);
  if (y.clogged) b.push("🍂");
  return [b.slice(0, 3).join(" "), b.slice(3).join(" ")];
}

startRoom({
  id: "storm-neighbors",
  title: "Storm Neighbors",
  emoji: "⛈️",
  version: "0.1",
  minPlayers: 2,
  maxPlayers: 4,
  rules: RULES,
  options: [
    { key: "mode", label: "Mode", help: "Compete for the best home value, or win together as a block.",
      choices: [{ v: "compete", label: "Compete" }, { v: "coop", label: "Co-op" }] },
    { key: "years", label: "Each round is…", help: "More years per round = bigger storms more often.",
      def: "5", choices: [{ v: "1", label: "1 year (calm)" }, { v: "5", label: "5 years" }, { v: "10", label: "10 years (wild)" }] },
    { key: "rounds", label: "Rounds", def: "8", choices: [{ v: "6", label: "6" }, { v: "8", label: "8" }, { v: "10", label: "10" }] },
  ],
  newState: (players, options) => G.newState(players, options),
  botMove: (s, uid, level) => G.botMove(s, uid, level),
  botDelay: (st) => {
    const just = st.storm && st.storm.round === (st.round || 1) - 1 && !st.turn;
    return just ? REPLAY_MS + 1500 : 1100;
  },
  render(el, ctx) {
    const s = G.normalize(structuredClone(ctx.state));
    const n = s.order.length, ls = G.lines(n), L = layout(n);
    const me = s.order.indexOf(ctx.uid), playing = me >= 0;
    const myTurn = playing && !s.finished && s.turn === me;
    const nm = (i) => (i === me ? "You" : esc(s.names[s.order[i]] || "?"));
    const online = Object.fromEntries(ctx.players.map((p) => [p.uid, p.online || p.bot]));
    const rerender = () => this.render(el, ctx);
    rerenderNow = rerender;

    // ---------- effects ----------
    const same = prev && prev.order.join() === s.order.join();
    if (s.storm) {
      const key = `${s.order.join()}:${s.storm.round}:${s.history.length}`;
      if (!replay || replay.key !== key) {
        replay = { key, start: same ? performance.now() : performance.now() - REPLAY_MS, done: !same };
        if (same) { sfx.roll(); buzz([20, 40, 20]); }
      }
    } else replay = null;
    if (same) {
      if (s.last && (!prev.last || s.last.n !== prev.last.n) && !s.last.swap && s.last.p !== me) {
        const c = G.CARDS[s.last.card];
        if (s.last.target === me && (c.kind === "foe")) { toast(`${c.emoji} ${nm(s.last.p)}!`, "pink"); sfx.zero(); }
        else sfx.card();
      }
      if (myTurn && prev.turn !== me) setTimeout(() => sfx.turn(), replay && !replay.done ? REPLAY_MS : 200);
      if (s.finished && !prev.finished) setTimeout(() => {
        const st = G.standings(s);
        if (s.mode === "coop") { st.blockWins ? (toast("🏘️ The block made it!", "gold"), confetti(), sfx.win()) : (toast("🌊 The block went under", "pink"), sfx.lose()); }
        else if (playing && st.rank[0].p === me) { toast("🏆 Driest house wins!", "gold"); confetti(220); sfx.win(); }
        else { toast(`🏆 ${nm(st.rank[0].p)} wins`, "gold"); }
      }, REPLAY_MS);
    }
    if (!same || !myTurn) sel = -1;
    prev = s;

    const replaying = replay && !replay.done;
    const canAct = myTurn && !replaying;
    const selCard = sel >= 0 ? s.hands[me][sel] : null;
    const selTargets = selCard ? G.targets(s, me, selCard) : [];
    const needsTarget = selTargets.length && selTargets[0] !== null;

    // ---------- board ----------
    const lotSvg = s.order.map((uid, i) => {
      const l = L.lots[i], y = s.yards[i], h = houseOf(l), p = pondOf(l);
      const targetable = canAct && needsTarget && selTargets.includes(i);
      const back = l.front === "bottom" ? l.y + 15 : l.y + l.h - 22;
      const turn = !s.finished && s.turn === i;
      return `<g class="sn-lot ${targetable ? "tgt" : ""} ${i === me ? "mine" : ""}" data-lot="${i}">
        <rect x="${l.x + 1}" y="${l.y + 1}" width="${l.w - 2}" height="${l.h - 2}" rx="6" class="grass ${y.raise ? "raised" : ""}"/>
        <ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}" class="dip"/>
        <line x1="${l.x + l.w * 0.2}" y1="${p.cy}" x2="${l.x + l.w * 0.2}" y2="${l.front === "bottom" ? l.y + l.h : l.y}"
          class="pipe ${y.clogged ? "clog" : ""}" stroke-width="${1 + y.drain * 0.8}"/>
        <ellipse data-pond="${i}" cx="${p.cx}" cy="${p.cy}" rx="0" ry="0" class="water" opacity="0"/>
        <text data-depth="${i}" x="${p.cx}" y="${p.cy + 4}" class="depth"></text>
        <rect x="${h.x}" y="${h.y}" width="${h.w}" height="${h.h}" rx="3" class="house"/>
        <rect data-housewater="${i}" x="${h.x}" y="${h.y + h.h * 0.45}" width="${h.w}" height="${h.h * 0.55}" rx="2" fill="#4da3ff" opacity="0"/>
        <text x="${h.x + h.w / 2}" y="${h.y + h.h / 2 + 5}" class="hval">${s.value[i]}</text>
        <text x="${l.x + 8}" y="${back}" class="who ${turn ? "turn" : ""} ${online[uid] === false ? "off" : ""}">${turn ? "▶ " : ""}${nm(i)}</text>
        ${badges(y).map((line, k) => `<text x="${l.x + 8}" y="${back + (l.front === "bottom" ? 15 + k * 13 : -15 - k * 13)}" class="bdg">${esc(line)}</text>`).join("")}
        ${targetable ? `<rect x="${l.x + 3}" y="${l.y + 3}" width="${l.w - 6}" height="${l.h - 6}" rx="6" class="tgtring"/>` : ""}
      </g>`;
    }).join("");
    const lineSvg = ls.map(([a, b]) => {
      const g = lineGeom(L, a, b), c = s.crest[G.lineKey(a, b)];
      const lift = Math.round((c - 0.9) * 10) / 10;
      return `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" class="pline" stroke-width="${2 + (c - 0.9) * 6}"/>
        ${lift > 0 ? `<text x="${(g.x1 + g.x2) / 2 + (g.dx ? 0 : 0)}" y="${(g.y1 + g.y2) / 2 + (g.dx ? -26 : 4)}" class="berm">⛰️+${lift}</text>` : ""}
        <g data-flow="${a}-${b}" opacity="0"><polygon points="-9,-7 9,0 -9,7" class="flow"/></g>`;
    }).join("");
    const spouts = s.yards.map((y, i) => {
      if (y.roofTo < 0) return "";
      const h = houseOf(L.lots[i]), p = pondOf(L.lots[y.roofTo]);
      const x1 = h.x + h.w / 2, y1 = L.lots[i].front === "bottom" ? h.y : h.y + h.h, mx = (x1 + p.cx) / 2, my = Math.min(y1, p.cy) - 30;
      return `<path d="M${x1} ${y1} Q${mx} ${my} ${p.cx} ${p.cy}" class="spout"/><text x="${mx}" y="${my + 12}" class="spoutlbl">😈</text>`;
    }).join("");
    const streetSvg = L.streets.map((st) => `
      <rect x="0" y="${st.y}" width="${VW}" height="${st.h}" class="street"/>
      <line x1="0" y1="${st.y + st.h / 2}" x2="${VW}" y2="${st.y + st.h / 2}" class="lane"/>
      <rect x="0" y="${st.y}" width="${VW}" height="${st.h}" class="sn-streetwater" fill="#4da3ff" opacity="0"/>
      <text x="${VW - 8}" y="${st.y + st.h / 2 + 4}" class="streetlbl">${G.SEWER_SIZES[s.sewer]}″ storm sewer →</text>`).join("");

    // ---------- storm banner ----------
    const odds = G.stormOdds(s.years);
    const nextKnown = playing && s.peek[me] && !s.finished;
    const big = odds.filter((o) => o.T >= 25).reduce((a, o) => a + o.p, 0);
    const stormLine = s.finished ? "" : nextKnown
      ? `📻 Next: <b>${G.storm(s.next).name}</b> (${G.storm(s.next).depth}″)`
      : `Next storm: ${Math.round(big * 100)}% chance of 25-yr or worse`;

    let result = "";
    if (s.storm) {
      const st = G.storm(s.storm.T);
      result = `<div class="sn-replaybox ${replaying ? "" : "done"}">
        <div class="sn-res-h"><b>⛈️ ${esc(st.name)}</b> · ${st.depth}″ in 2 hrs <span class="sn-clock"></span></div>
        <div class="sn-res">${s.storm.yards.map((y, i) => `<span class="${y.damage ? "hurt" : "ok"}">${nm(i)}: ${y.depth} ft · ${G.damageLabel(y.damage)}${y.damage ? ` −${y.damage}` : ""}</span>`).join("")}</div>
        <button class="ghost small" id="replay">↻ Replay</button>
      </div>`;
    }

    // ---------- status ----------
    let status, sub = `Round ${Math.min(s.round, s.rounds)} of ${s.rounds} · ${s.years} yr${s.years > 1 ? "s" : ""} per round · ${s.mode === "coop" ? "co-op" : "compete"}`;
    if (s.finished) {
      const st = G.standings(s);
      status = s.mode === "coop"
        ? (st.blockWins ? `🏘️ The block made it! Avg home value ${st.avg.toFixed(1)}` : `🌊 The block went under (avg ${st.avg.toFixed(1)})`)
        : `🏆 ${nm(st.rank[0].p)} ${st.rank[0].p === me ? "win" : "wins"} with ${st.rank[0].value}`;
    } else if (replaying) status = "⛈️ Here comes the storm…";
    else if (myTurn) status = selCard ? (needsTarget ? "Tap a neighbour's yard" : "Play it?") : "Your turn — pick a card";
    else status = `Waiting for ${nm(s.turn)}…`;

    // ---------- hand ----------
    let hand = "";
    if (playing && !s.finished) {
      hand = `<div class="sn-hand">${s.hands[me].map((cid, k) => {
        const c = G.CARDS[cid], ok = G.targets(s, me, cid).length > 0;
        return `<button class="sn-card k-${c.kind} ${sel === k ? "sel" : ""} ${ok ? "" : "dead"}" data-slot="${k}" ${canAct ? "" : "disabled"}>
          <span class="e">${c.emoji}</span><span class="t">${esc(c.name)}</span>
        </button>`;
      }).join("")}</div>`;
      if (selCard && canAct) {
        const c = G.CARDS[selCard];
        hand += `<div class="sn-detail"><p><b>${c.emoji} ${esc(c.name)}</b> — ${esc(c.text)}</p>
          ${!selTargets.length ? `<p class="muted small">Can't use this right now.</p>` : ""}
          <div class="row">
            ${selTargets.length && !needsTarget ? `<button class="primary" id="play">Play</button>` : ""}
            <button class="ghost" id="swap">♻️ Swap for a new card</button>
          </div></div>`;
      }
    }
    let end = "";
    if (s.finished) {
      const st = G.standings(s);
      end = `<ol class="sn-final">${st.rank.map((r) => `<li>${nm(r.p)} — ${r.value} home value</li>`).join("")}</ol>
        ${ctx.spectator ? "" : `<div class="endbar"><button id="again" class="primary">Play again</button><button id="lobby">Lobby</button></div>`}`;
    }

    el.innerHTML = `
      <div class="screen sn">
        <div class="sn-top"><button class="ghost small" id="odds">${stormLine || "Game over"}</button></div>
        <div class="sn-main">
          <div class="sn-boardwrap">
            <svg class="sn-board" viewBox="0 0 ${VW} ${L.H}" preserveAspectRatio="xMidYMid meet">
              ${streetSvg}${lotSvg}${lineSvg}${spouts}
            </svg>
            <div class="sn-rain" style="opacity:0"></div>
          </div>
          <div class="sn-side">
            ${result}
            <div class="statusbar">${status}<span class="sub">${sub}</span></div>
            ${hand}${end}
            <div class="sn-log ${showLog ? "open" : ""}">${s.log.slice(0, showLog ? 20 : 2).map((l) => `<div>${esc(l)}</div>`).join("")}</div>
          </div>
        </div>
      </div>`;

    // static water (after the replay, or for spectators joining late)
    const svg = el.querySelector(".sn-board");
    if (s.storm) {
      if (replaying) tick(el, s);
      else {
        const fr = s.storm.frames, endF = fr[fr.length - 1];
        s.order.forEach((_, i) => drawPond(svg, L.lots[i], endF[1 + i], i));
      }
    }

    // ---------- events ----------
    const act = async (fn) => {
      if (busy) return; busy = true;
      try { await ctx.act(fn); } catch (e) { console.error(e); toast("⚠️ " + esc(e.message), "pink"); } finally { busy = false; }
    };
    el.querySelectorAll("[data-slot]").forEach((b) => b.addEventListener("click", () => {
      const k = +b.dataset.slot; sel = sel === k ? -1 : k; sfx.tap(); rerender();
    }));
    el.querySelector("#play")?.addEventListener("click", () => { const k = sel; sel = -1; act((st) => G.play(st, ctx.uid, k, null)); });
    el.querySelector("#swap")?.addEventListener("click", () => { const k = sel; sel = -1; act((st) => G.swap(st, ctx.uid, k)); });
    svg.querySelectorAll("[data-lot]").forEach((g) => g.addEventListener("click", () => {
      const i = +g.dataset.lot;
      if (canAct && needsTarget && selTargets.includes(i)) { const k = sel; sel = -1; act((st) => G.play(st, ctx.uid, k, i)); }
    }));
    el.querySelector("#replay")?.addEventListener("click", () => { replay.start = performance.now(); replay.done = false; rerender(); });
    el.querySelector(".sn-log")?.addEventListener("click", () => { showLog = !showLog; rerender(); });
    el.querySelector("#odds")?.addEventListener("click", () => modal(`<h2>⛈️ Storm odds</h2>
      <p class="muted">Each round stands for ${s.years} year${s.years > 1 ? "s" : ""}. The storm is the biggest one in that window:
      the chance it reaches a T-year storm is 1 − (1 − 1/T)<sup>${s.years}</sup>.</p>
      <table class="sn-odds">${odds.map((o) => `<tr><td>${G.storm(o.T).name}</td><td>${G.storm(o.T).depth}″</td><td>${(o.p * 100).toFixed(1)}%</td></tr>`).join("")}</table>
      <p class="muted small">2-hour rainfall depths, roughly NOAA Atlas 14 for the Philadelphia area.</p>
      ${s.history.length ? `<h3>So far</h3><p>${s.history.map((h) => `R${h.round}: ${h.T}-yr`).join(" · ")}</p>` : ""}`));
    el.querySelector("#again")?.addEventListener("click", () => ctx.restart(G.rematchPlayers(s)));
    el.querySelector("#lobby")?.addEventListener("click", () => ctx.backToLobby());
  },
});
