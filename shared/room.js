// Shared lobby system: username + lobby name -> waiting room -> game.
// Every game calls startRoom({...}) and only has to supply its rules and board.
import { isMuted, setMuted, modal } from "./fx.js";
import { VERSION } from "./version.js";
import {
  db, getUser, ref, onValue, set, update, remove, get,
  runTransaction, onDisconnect, serverTimestamp,
} from "./firebase.js";

const NAME_KEY = "sgr:name";
const BOT_NAMES = ["🤖 Robo", "🤖 Chip", "🤖 Pixel", "🤖 Byte", "🤖 Gizmo", "🤖 Sparky", "🤖 Bolt", "🤖 Widget"];
const LEVELS = ["easy", "medium", "hard"];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export { esc };

const versionTag = (game) =>
  `<p class="ver">v${VERSION}${game.version ? ` · ${esc(game.title)} v${esc(game.version)}` : ""}</p>`;

/** An option's current value: what the lobby set, else the option's default (`def`), else off. */
function optionValue(o, lobby) {
  const set = lobby && lobby.meta && lobby.meta.options;
  if (set && set[o.key] !== undefined) return set[o.key];
  return o.def !== undefined ? o.def : (o.choices ? o.choices[0].v : false);
}

export function cleanLobbyId(s) {
  return String(s || "").toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
}

/** Players sorted by join time: [{uid, name, online, joinedAt}] */
export function playerList(lobby) {
  const p = (lobby && lobby.players) || {};
  return Object.entries(p)
    .map(([uid, v]) => ({ uid, ...v }))
    .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
}

/**
 * game = {
 *   id: "yahtzee", title: "Yahtzee", emoji: "🎲",
 *   back: { href: "../", label: "Trivia" }   (optional: where the start screen's ‹ button goes; default Games)
 *   minPlayers, maxPlayers,
 *   newState(players) -> initial game state,
 *   render(el, ctx)   -> draw the game; ctx = { uid, lobby, players, state, me, act, restart, isHost }
 * }
 */
export async function startRoom(game) {
  const root = document.getElementById("app");
  document.title = game.title;
  const params = new URLSearchParams(location.search);
  const presetLobby = cleanLobbyId(params.get("lobby"));

  // The ‹ button goes up one level: from the start screen to the games list (or the game's hub),
  // and from a lobby or game back to this game's start screen (a fresh page load, so the lobby
  // is left exactly as before).
  const up = game.back || { href: "../", label: "Games" };
  let inside = false;
  showJoin();

  function header(extra = "") {
    const back = inside ? { href: "./", label: "Leave" } : up;
    return `<header class="topbar">
      <a class="home" href="${back.href}" ${inside ? "data-leave" : ""} aria-label="Back to ${esc(back.label)}">‹ <span>${esc(back.label)}</span></a>
      <div class="title">${game.emoji || ""} ${esc(game.title)} ${extra}</div>
      <div class="extra">
        ${game.rules ? `<button class="icon" data-help aria-label="How to play">?</button>` : ""}
        <button class="icon" data-mute aria-label="Sound">${isMuted() ? "🔇" : "🔊"}</button>
      </div>
    </header>`;
  }
  // Header buttons work on every screen.
  root.addEventListener("click", (e) => {
    const leave = e.target.closest("[data-leave]");
    if (leave && document.body.classList.contains("in-game")) {
      // Mid-game: check first, so a stray tap doesn't drop you out of your friends' game.
      e.preventDefault();
      modal(`<h2>Leave this game?</h2><p>You'll go back to the ${esc(game.title)} start screen. Your friends can keep playing, and you can rejoin with lobby name <b>${esc(new URLSearchParams(location.search).get("lobby") || "")}</b>.</p>
        <button class="big" id="confirm-leave">Leave game</button>`, "Stay");
      document.querySelector("#confirm-leave").onclick = () => { location.href = leave.href; };
      return;
    }
    if (e.target.closest("[data-help]")) modal(game.rules);
    const m = e.target.closest("[data-mute]");
    if (m) { setMuted(!isMuted()); m.textContent = isMuted() ? "🔇" : "🔊"; }
  });

  function showJoin(error = "") {
    inside = false;
    const savedName = localStorage.getItem(NAME_KEY) || "";
    root.innerHTML = `${header()}
      <main class="card join">
        <h1>${game.emoji || ""} ${esc(game.title)}</h1>
        <p class="muted">Pick a name and a lobby. Friends who type the same lobby name join you.</p>
        <label>Your name<input id="name" maxlength="20" autocomplete="nickname" value="${esc(savedName)}" placeholder="e.g. Scott"></label>
        <label>Lobby name<input id="lobby" maxlength="30" autocapitalize="none" value="${esc(presetLobby)}" placeholder="e.g. pizza-night"></label>
        <button id="go" class="primary big">Join lobby</button>
        <p class="error">${esc(error)}</p>
        ${versionTag(game)}
      </main>`;
    const go = () => {
      const name = root.querySelector("#name").value.trim().slice(0, 20);
      const lobbyId = cleanLobbyId(root.querySelector("#lobby").value);
      if (!name) return showJoin("Enter a name.");
      if (!lobbyId) return showJoin("Enter a lobby name (letters and numbers).");
      localStorage.setItem(NAME_KEY, name);
      enter(name, lobbyId).catch((e) => { console.error(e); showJoin(e.message || String(e)); });
    };
    root.querySelector("#go").onclick = go;
    root.querySelectorAll("input").forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }));
    if (!savedName) root.querySelector("#name").focus();
  }

  async function enter(name, lobbyId) {
    inside = true;
    root.innerHTML = `${header()}<main class="card"><p>Connecting…</p></main>`;
    const user = await getUser();
    const uid = user.uid;
    const lobbyRef = ref(db, `lobbies/${game.id}/${lobbyId}`);
    const meRef = ref(db, `lobbies/${game.id}/${lobbyId}/players/${uid}`);

    // Create the lobby if it doesn't exist yet.
    await runTransaction(ref(db, `lobbies/${game.id}/${lobbyId}/meta`), (meta) =>
      meta || { host: uid, status: "waiting", createdAt: Date.now() });

    const snap = await get(lobbyRef);
    const lobby = snap.val() || {};
    const already = lobby.players && lobby.players[uid];
    const count = Object.keys(lobby.players || {}).length;
    const started = lobby.meta && lobby.meta.status !== "waiting";

    let spectator = false;
    if (!already && (started || count >= game.maxPlayers)) {
      spectator = true; // game running or full: watch instead
    } else {
      await update(meRef, { name, online: true, ...(already ? {} : { joinedAt: Date.now() }) });
      onDisconnect(ref(db, `lobbies/${game.id}/${lobbyId}/players/${uid}/online`)).set(false);
      // Mark online again whenever the connection comes back.
      onValue(ref(db, ".info/connected"), (s) => {
        if (s.val() === true) {
          set(ref(db, `lobbies/${game.id}/${lobbyId}/players/${uid}/online`), true);
          onDisconnect(ref(db, `lobbies/${game.id}/${lobbyId}/players/${uid}/online`)).set(false);
        }
      });
    }

    const url = new URL(location.href);
    url.searchParams.set("lobby", lobbyId);
    history.replaceState(null, "", url);

    const stateRef = ref(db, `lobbies/${game.id}/${lobbyId}/state`);
    const metaRef = ref(db, `lobbies/${game.id}/${lobbyId}/meta`);

    const lobbyPath = `lobbies/${game.id}/${lobbyId}`;
    let latest = null; // most recent lobby snapshot
    const ctxBase = {
      uid, lobbyId, spectator,
      /** Atomically change the game state: act(state => newState). Return undefined to cancel. */
      act: (fn) => runTransaction(stateRef, (s) => (s == null ? undefined : fn(structuredClone(s)))),
      restart: async (players) => {
        const options = Object.fromEntries((game.options || []).map((o) => [o.key, optionValue(o, latest)]));
        Object.assign(options, (latest && latest.meta && latest.meta.options) || {});
        await set(stateRef, game.newState(players, options));
        await update(metaRef, { status: "playing" });
      },
      addBot: async (level) => {
        const taken = new Set(playerList(latest).map((p) => p.name));
        const pool = BOT_NAMES.filter((n) => !taken.has(n));
        const name = pool[Math.floor(Math.random() * pool.length)] || `Bot ${taken.size + 1}`;
        const id = "bot-" + Math.random().toString(36).slice(2, 10);
        await set(ref(db, `${lobbyPath}/players/${id}`), { name, bot: true, level, online: true, joinedAt: Date.now() });
      },
      removePlayer: (id) => remove(ref(db, `${lobbyPath}/players/${id}`)),
      setOption: (key, val) => set(ref(db, `${lobbyPath}/meta/options/${key}`), val),
      leave: async () => {
        await remove(meRef);
        location.href = "../";
      },
    };

    onValue(lobbyRef, (s) => {
      const data = s.val();
      if (!data) return showJoin("This lobby was closed.");
      latest = data;
      const players = playerList(data);
      const status = (data.meta && data.meta.status) || "waiting";
      if (status === "waiting" || !data.state) showWaiting(data, players, ctxBase);
      else { showGame(data, players, ctxBase); driveBots(data, players, ctxBase); }
    });
  }

  // ---- Bots: one browser (the host, or the first online human) makes their moves.
  let botTimer = null;
  function driveBots(lobby, players, ctx) {
    clearTimeout(botTimer);
    if (!game.botMove || !lobby.state) return;
    const bots = players.filter((p) => p.bot);
    if (!bots.length) return;
    const humans = players.filter((p) => !p.bot && p.online);
    const host = lobby.meta && lobby.meta.host;
    const runner = humans.find((p) => p.uid === host) || humans[0];
    if (!runner || runner.uid !== ctx.uid) return;
    for (const b of bots) {
      const trial = game.botMove(structuredClone(lobby.state), b.uid, b.level || "medium");
      if (trial !== undefined) {
        botTimer = setTimeout(() => {
          ctx.act((s) => game.botMove(s, b.uid, b.level || "medium"))
            .then((r) => { if (!r.committed && latest) driveBots(latest, playerList(latest), ctx); })
            .catch(console.error);
        }, (typeof game.botDelay === "function" ? game.botDelay(lobby.state) : game.botDelay) || 900);
        return;
      }
    }
  }

  function showWaiting(lobby, players, ctx) {
    document.body.classList.remove("in-game");
    const link = location.href;
    const canStart = !ctx.spectator && players.length >= game.minPlayers;
    root.innerHTML = `${header()}
      <main class="card">
        <h2>Lobby: ${esc(ctx.lobbyId)}</h2>
        <p class="muted">Share this link, or have friends enter lobby name <b>${esc(ctx.lobbyId)}</b>.</p>
        <div class="share"><input readonly value="${esc(link)}"><button id="copy">Copy</button></div>
        <h3>Players (${players.length}/${game.maxPlayers})</h3>
        <ul class="players">${players.map((p) => `
          <li class="${p.online ? "" : "offline"}">
            <span class="dot"></span>${esc(p.name)}${p.uid === ctx.uid ? " <span class='muted'>(you)</span>" : ""}
            ${lobby.meta && lobby.meta.host === p.uid ? " <span class='pill'>host</span>" : ""}
            ${p.bot ? ` <span class="pill">${esc(p.level || "medium")}</span>` : ""}
            ${p.bot && !ctx.spectator ? `<button class="ghost small kick" data-id="${esc(p.uid)}" title="Remove bot">✕</button>` : ""}
          </li>`).join("")}</ul>
        ${game.botMove && !ctx.spectator && players.length < game.maxPlayers ? `
          <div class="addbot">
            <span class="muted">Add a computer player:</span>
            ${LEVELS.map((l) => `<button class="small" data-level="${l}">+ ${l[0].toUpperCase() + l.slice(1)}</button>`).join("")}
          </div>` : ""}
        ${(game.options || []).length ? `<h3>Rules</h3>${game.options.map((o) => {
          const val = optionValue(o, lobby);
          if (o.choices) return `<label class="toggle selectopt"><span><b>${esc(o.label)}</b><br><small class="muted">${esc(o.help || "")}</small></span>
            <select data-optsel="${o.key}" ${ctx.spectator ? "disabled" : ""}>${o.choices.map((c) =>
              `<option value="${esc(c.v)}" ${String(c.v) === String(val) ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select></label>`;
          return `<label class="toggle"><input type="checkbox" data-opt="${o.key}" ${val ? "checked" : ""} ${ctx.spectator ? "disabled" : ""}>
            <span><b>${esc(o.label)}</b><br><small class="muted">${esc(o.help || "")}</small></span></label>`;
        }).join("")}` : ""}
        ${ctx.spectator ? `<p class="muted">Lobby is full — you're watching.</p>` : ""}
        <button id="start" class="primary big" ${canStart ? "" : "disabled"}>
          ${players.length < game.minPlayers ? `Need ${game.minPlayers}+ players` : "Start game"}
        </button>
        ${ctx.spectator ? "" : `<button id="leave" class="ghost">Leave lobby</button>`}
        ${versionTag(game)}
      </main>`;
    root.querySelector("#copy").onclick = async () => {
      try { await navigator.clipboard.writeText(link); root.querySelector("#copy").textContent = "Copied!"; } catch {}
    };
    root.querySelector("#start").onclick = () => ctx.restart(players);
    root.querySelectorAll("[data-level]").forEach((b) => (b.onclick = () => ctx.addBot(b.dataset.level)));
    root.querySelectorAll(".kick").forEach((b) => (b.onclick = () => ctx.removePlayer(b.dataset.id)));
    root.querySelectorAll("[data-opt]").forEach((c) => (c.onchange = () => ctx.setOption(c.dataset.opt, c.checked)));
    root.querySelectorAll("[data-optsel]").forEach((c) => (c.onchange = () => ctx.setOption(c.dataset.optsel, c.value)));
    const lv = root.querySelector("#leave");
    if (lv) lv.onclick = ctx.leave;
  }

  let gameEl = null;
  function showGame(lobby, players, ctx) {
    document.body.classList.add("in-game");
    if (!gameEl || !root.contains(gameEl)) {
      root.innerHTML = `${header()}<main id="game"></main>`;
      gameEl = root.querySelector("#game");
    }
    const me = players.find((p) => p.uid === ctx.uid);
    game.render(gameEl, {
      ...ctx, lobby, players, me,
      state: lobby.state,
      isHost: lobby.meta && lobby.meta.host === ctx.uid,
      backToLobby: () => update(ref(db, `lobbies/${game.id}/${ctx.lobbyId}/meta`), { status: "waiting" }),
    });
  }
}
