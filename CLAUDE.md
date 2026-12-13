# Storm Neighbors — notes for Claude sessions

A 2–4 player turn-based card game about stormwater, on the Nightly Table lobby system (copied from
scott-jeffers/Scotts-Game-Room) with the real EPA SWMM 5.2 engine compiled to WebAssembly.
Static site, no build step for the game, Firebase Realtime Database for lobbies.

## Layout
- `game/logic.js` — pure rules + bots + the SWMM model writer (`buildInp`). No DOM, no Firebase.
- `game/game.js`, `game/game.css`, `game/index.html` — UI; calls `startRoom({...})`. Light "cozy diorama" theme overrides the shared dark variables in `game.css`.
- `game/board.js` — the 3D-looking board. Ground (lots, ponds, pipes, sewer, creek, flow arrows) is drawn in plan units inside one
  affine-matrix group, so `paintFrame` animates in plan units; houses, trees, fences and chips are projected and depth-sorted.
  Two views: `wide` (street across) and `tall` (phones, street down the screen).
- `engine/swmm5.wasm` — EPA SWMM 5.2 (WASI reactor). Rebuild with `bash engine/build.sh` (`pip install ziglang` first).
- `engine/swmm.js` — loads the wasm with a tiny in-memory WASI layer; `run(inp, {watch, every})` returns frames, peaks, totals.
- `shared/` — copied from Scotts-Game-Room (`room.js` lobby + bots, `firebase.js`, `fx.js`, `style.css`).
  Small local edits: header back label, version tag, page title.
- `tools/test.mjs` — model checks + full bot games through real SWMM. `tools/tune.mjs` — what cards do per storm. `tools/balance.mjs` — many bot games, win rates. `tools/strategy.mjs` — fixed strategies (hoard, green, pipe) vs bots.
- `docs/swmm-network.png` — diagram of the network `buildInp` writes (v0.1 for comparison).

## How a round works
Everyone picks at once: a card (costs savings, changes the SWMM model) or a swap, face down in `s.picks`. When the last seat
picks, `reveal` applies them in seat order and `resolveStorm`
calls `simulate`: builds the .inp, runs SWMM synchronously inside the Firebase transaction (deterministic, ~20 ms),
scores each yard in wet points (`wetPoints`: soggy 1, flooded 2, water in the house 4, +1 if your street floods) and takes
creek hearts when the creek peak passes `creekErode(n)`. Everyone gets `INCOME` each round,
and stores compact replay frames (layout in `frameIndex(n)`) and pipe capacities in `s.storm`.

## v1.0 scoring (Scott's rules)
- Compete: the driest player wins (fewest `s.wet`, ties by total depth `s.dsum`). Co-op: the score is creek health; the block wins
  with `s.creek >= CREEK_GOAL` hearts.
- Money is only a card budget. No fees, bills, home value or disaster aid. A card's text and preview talk about its water effect.
- Downspout and code enforcement cards were removed (downspouts felt overpowered and made no sense). `normalize` drops unknown cards.
- The storm replay is ~15 s with a time warp (`warp`) that slows down while it's raining and yards are wet.
- Keep text short. The storm report is one creek gauge, one table (deepest, score, where the rain went) and folded charts.

## v0.7–v0.9 additions
- Cards: regrade $2k once; berm also digs your side; city upsizes the street sewer one size; leaves clog to 60%;
  green street (`greenst`) cuts the uphill area's paving (`s.uphill`).
- Pick timer (`PICK_SECS`, `timeOut`): the first online human's browser auto-saves for late or absent players.
- Scenarios (`s.scene`, `SCENES`): suburb, hill (`hillOff`), uphill development, cso (sanitary `[INFLOWS]`). Round events (`s.event`,
  `EVENTS`) change soakage, pipe size or card cost (`cardCost`) for one storm. The last round's storm is a 10-yr or bigger.
- Flood guess (`s.guess`, `guess`, `worstYards`) pays `GUESS`. `resolveStorm` also runs each yard without its cards (`s.storm.ghost`,
  turn off with `setGhosts(false)` in tools) and stores recap numbers in `s.history`.
- Teacher mode (`s.teach`, `setNext`) lets players pick the storm and event from the odds sheet.
- Board: `o.preview` draws the selected card applied (via `applyCard`) with a label from `changes()`; `o.build` pops the revealed picks
  in at `spot()`; `paintFrame` animates roof streams, flow-width pipes, droplets, spill chevrons, gutters, ripples and creek scour.

## Model balance (keep these true when tuning; tests check most of them)
- Fresh block, 10-yr storm: yards ~0.8 ft, street dry, creek just under the erosive flow (`creekErode(n)`).
- One player upsizing helps them a lot in mid storms; everyone upsizing floods the street by the 25-yr and erodes the creek.
- Keep cards mostly win in frequent storms (2–10 yr); yards pool over the 0.75 ft property lines in big storms.
- `node tools/balance.mjs 4 4`: with `CREEK_GOAL` 7, co-op medium and hard bots win most games, easy rarely.
- `node tools/strategy.mjs 3 12 hoard easy medium`: never playing a card (hoard) must lose to easy most of the time.

## Conventions
- Mobile-first: one screen, big buttons at the bottom. Desktop puts the board left and the hand right.
- Escape user text with `esc()`. Firebase drops empty arrays — `normalize()` after reading.
- Lobbies live at `lobbies/storm-neighbors/<lobby>` in the scotts-game-room Firebase project.
- Run `node tools/test.mjs` after changing rules or the model.
