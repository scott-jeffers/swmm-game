# ⛈️ Storm Neighbors

A 2–4 player card game about keeping the water out of your house — maybe by sending it next door.
Every storm is routed by the real **EPA SWMM 5.2** engine, compiled to WebAssembly and running in the browser.
Plays on phones and desktops; add computer players to fill seats.

## The game
- Everyone owns a yard on one block. Each yard is a little SWMM model: a roof and a lot (subcatchments)
  drain to a backyard low spot (storage node), which drains through a yard pipe to the street inlet and the
  shared storm sewer. Property lines are weirs between neighbouring yards — water flows over them either way.
- You hold 3 cards. Play one a turn (or swap one), then draw back to 3. Cards change the model:
  rain gardens, pavers, bigger drains, sump pumps, dry wells, cisterns, berms, regrading… and some mean ones
  (aim your downspouts at a neighbour, rake leaves onto their drain).
- When everyone has played, a storm hits. Each round stands for N years (1, 5 or 10) and you get the biggest storm
  of that window: P(≥ T-year) = 1 − (1 − 1/T)^N. Storms are 2-hour design storms, roughly NOAA Atlas 14 for Philadelphia.
- Peak water in your yard costs home value: soggy lawn −1, flooded yard −3, water in the house −5, flooded out −8.
- **Compete**: best home value wins. **Co-op**: the block wins if homes average 70% of their value.
- Board adapts to 2 (side by side), 3 (a row) or 4 players (a block, back to back between two streets).

Bots: easy plays at random, medium uses a heuristic, hard tests each of its moves against a 10-year storm in SWMM.

## Run it
It's a static site. Serve the folder and open `/game/`:

    python3 -m http.server 8000     # then http://localhost:8000/

Tests (full bot games through SWMM): `node tools/test.mjs`

## The engine
`engine/build.sh` clones USEPA/Stormwater-Management-Model at a pinned commit and compiles it with Zig to
`wasm32-wasi` (one small patch: WASI has no `mkstemp`). `engine/swmm.js` provides an in-memory file system and a
`run(inp, { watch, every })` helper that steps the model with `swmm_step` and records the objects you ask for.

## Built on
- Lobby, bots and Firebase setup from [Scotts-Game-Room](https://github.com/scott-jeffers/Scotts-Game-Room) (`shared/`).
  Lobbies are stored in the same Firebase project under `lobbies/storm-neighbors/`.
- [EPA SWMM 5.2](https://github.com/USEPA/Stormwater-Management-Model) (public domain).
