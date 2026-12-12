# ⛈️ Storm Neighbors

A 2–4 player card game about keeping the water out of your house — maybe by sending it next door.
Every storm is routed by the real **EPA SWMM 5.2** engine, compiled to WebAssembly and running in the browser.
Plays on phones and desktops; add computer players to fill seats.

## The game
- Everyone owns a yard on one block, and the whole block is **one EPA SWMM model** ([diagram](docs/swmm-network.png)):
  roof and lot subcatchments drain to a backyard low spot (storage node), which drains through a yard pipe to a
  street inlet. The inlets are chained by the street sewer, which also carries an uphill neighbourhood, to an outfall
  on a creek. Property lines are weirs (0.75 ft ridges) between neighbouring yards — water flows over them either way.
- Yard pipes tie in low enough that a surcharged sewer backs water up every pipe, and inlets pond onto the street.
  Piping your water away helps you only while the sewer has room.
- You hold 4 cards and a budget. Play one a turn (it costs $k) or swap one and save. **Keep** cards (rain gardens,
  pavers, barrels, cisterns, dry wells, green roofs, berms) hold or soak water; **send** cards (bigger pipe, sump pump,
  regrade, petition for a bigger sewer, aim your downspouts at a neighbour) move it off your lot faster.
- Tap a card for a **what-if**: SWMM runs a 2- and 10-year storm with and without it, for you, your neighbours, the street and the creek.
- When everyone has played, a storm hits. Each round stands for N years (1, 5 or 10) and you get the biggest storm
  of that window: P(≥ T-year) = 1 − (1 − 1/T)^N. Storms are 2-hour design storms, roughly NOAA Atlas 14 for Philadelphia.
- Scoring: home value drops $5k per foot of peak yard water (more at the house), −$2k when your street floods.
  Savings grow $4k a round; the city charges a stormwater fee of $1k per 2,000 ft³ you pipe to the street and bills
  creek erosion (outfall peak above the erosive flow) by each yard's share of the peak flow it sent.
- **Compete**: best net worth (home + savings) wins. **Co-op**: the block wins if average net worth ends at or above
  where it started and the creek survives.
- The storm replay animates pond depths, pipes coloured by how full they run, street ponding, property-line spills and
  the creek, with a hyetograph/hydrograph, a water budget per lot and a couple of lessons drawn from what happened.
- **🔬 Model** shows the SWMM object names and live numbers on the board, and downloads the block's .inp (10-year storm).

Bots: easy plays at random, medium uses a heuristic, hard runs each move through SWMM against this game's storm odds
and weighs what it saves over the rounds left against what it costs.

## Run it
It's a static site. Serve the folder and open `/game/`:

    python3 -m http.server 8000     # then http://localhost:8000/

Tests (model checks + full bot games through SWMM): `node tools/test.mjs`
Tuning: `node tools/tune.mjs [players]` (what cards do to each storm), `node tools/balance.mjs [games] [players]` (bot game outcomes).

## The engine
`engine/build.sh` clones USEPA/Stormwater-Management-Model at a pinned commit and compiles it with Zig to
`wasm32-wasi` (one small patch: WASI has no `mkstemp`). `engine/swmm.js` provides an in-memory file system and a
`run(inp, { watch, every })` helper that steps the model with `swmm_step` and records the objects you ask for.

## Built on
- Lobby, bots and Firebase setup from [Scotts-Game-Room](https://github.com/scott-jeffers/Scotts-Game-Room) (`shared/`).
  Lobbies are stored in the same Firebase project under `lobbies/storm-neighbors/`.
- [EPA SWMM 5.2](https://github.com/USEPA/Stormwater-Management-Model) (public domain).
