# Storm Neighbors — notes for Claude sessions

A 2–4 player turn-based card game about stormwater, on the Nightly Table lobby system (copied from
scott-jeffers/Scotts-Game-Room) with the real EPA SWMM 5.2 engine compiled to WebAssembly.
Static site, no build step for the game, Firebase Realtime Database for lobbies.

## Layout
- `game/logic.js` — pure rules + bots + the SWMM model writer (`buildInp`). No DOM, no Firebase.
- `game/game.js`, `game/game.css`, `game/index.html` — UI; calls `startRoom({...})`.
- `engine/swmm5.wasm` — EPA SWMM 5.2 (WASI reactor). Rebuild with `bash engine/build.sh` (`pip install ziglang` first).
- `engine/swmm.js` — loads the wasm with a tiny in-memory WASI layer; `run(inp, {watch, every})` returns frames, peaks, totals.
- `shared/` — copied from Scotts-Game-Room (`room.js` lobby + bots, `firebase.js`, `fx.js`, `style.css`).
  Small local edits: header back label, version tag, page title.
- `tools/test.mjs` — full bot games through real SWMM (`node tools/test.mjs`). `tools/tune.mjs` — storm depths per card.

## How a round works
Each player plays one card (changes their yard's SWMM parameters). After the last seat plays, `resolveStorm`
builds the .inp, runs SWMM synchronously inside the Firebase transaction (deterministic, ~20 ms),
scores damage from each yard pond's peak depth and stores compact replay frames in state.

## Conventions
- Mobile-first: one screen, big buttons at the bottom. Desktop puts the board left and the hand right.
- Escape user text with `esc()`. Firebase drops empty arrays — `normalize()` after reading.
- Lobbies live at `lobbies/storm-neighbors/<lobby>` in the scotts-game-room Firebase project.
- Run `node tools/test.mjs` after changing rules or the model.
