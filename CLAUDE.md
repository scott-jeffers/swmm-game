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
scores each yard in inches of standing water at its deepest (`wetPoints`, stored in `s.wet`) and takes
creek hearts when the creek peak passes `creekErode(n)`. There is no income: the budget (`budgetFor(rounds)`) only goes down,
and stores compact replay frames (layout in `frameIndex(n)`) and pipe capacities in `s.storm`.

## v1.0 scoring (Scott's rules)
- Compete: the driest player wins (fewest `s.wet`, ties by total depth `s.dsum`). Co-op: the score is creek health; the block wins
  with `s.creek >= CREEK_GOAL` hearts.
- Money is one budget for the whole game ($2.5k a round, all up front) that never goes up. No fees, bills, home value, aid or
  guess payouts. A card's text and preview talk about its water effect.
- Builds must be easy to see: each `self` card is counted in `y.built` and drawn as its own feature (mulch bed and flower ring,
  brick pavers, blue barrels, cistern hatch, stone dry well, yellow pump box, orange bigger pipe, green roof plants, soil fill,
  earth berm bank, leaf heap on the target's pipe, curb trees and a green strip for green streets, orange trunk sewer after
  the city card; `FM` marks off-lot builds). Revealed picks grow in one after another (`o.build`, `.grow`) and glow in the player's colour until the
  next reveal (`o.recent`, `.newbuild`). A card preview grows its feature in too.
- v1.2: each storm is rolled on screen (`.sn-roll`, `ROLL_MS`) from `stormOdds`, after the builds grow in. Every yard has a ruler
  (`data-gauge`) that fills during the storm; the red line is the last storm's high water, which is the score. Depths show in inches.
  The budget is a bar that drains; ties go to whoever has more budget left. Hands never hold more than two of a card.
  `checkVersion` offers a reload when a newer `shared/version.js` is live.
- Downspout and code enforcement cards were removed (downspouts felt overpowered and made no sense). `normalize` drops unknown cards.
- The storm replay is ~15 s with a time warp (`warp`) that slows down while it's raining and yards are wet.
- Keep text short. The storm report is one creek gauge, one table (deepest, score, where the rain went) and folded charts.

## v1.3 layout: sky, ground, soil
- The screen is a slice of the block. Sky (`.sn-sky`): round pips and the storm odds tiles (`.so-t`, width by chance), or the storm name and rain
  chart while it rains. Ground: the board, a bit past the screen edges on phones; name flags only (scores live in the buckets).
  Rail (`.sn-rail`): standings as buckets that fill with each yard's inches (`data-bucket`, filled live by `liveTray`), or creek hearts in co-op,
  then the soil tray (`.sn-soil`): budget coins, fanned hand, one action row. While it rains the tray is the creek flow bar and hearts.
- After a watched storm, `.sn-after` sheet: who stayed driest, each yard's deepest water, where your rain went, Charts (the old report).
- Fonts: Fredoka for display and numbers, Atkinson Hyperlegible for text. Blue only means water. Desktop: board left, the rail in soil on the right.
- Screenshots without Firebase: serve the repo and route `shared/room.js` to a stub that calls `render` with a local state and bots.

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
- Storm odds are real by default: each round is one year (`s.years` 1), so the roll is the year's biggest storm (1-yr 50%, 2-yr 30%,
  5-yr 10%, 10-yr 6%, 25/50/100-yr 2/1/1%). The last round rolls the worst storm of the next `FINALE_YEARS` (10) via `stormWindow`.
  "Wild" (5 years a round) is the other choice. `tools/creekpeaks.mjs` prints a fresh block's creek peak per storm.
- Fresh block, 10-yr storm: yards ~0.8 ft, street dry. The creek scours from a fresh block's 5-to-10-yr peak (`creekErode(n)`):
  a fresh 5-yr storm costs nothing, a 10-yr storm about 2 hearts, 25-yr+ about 4.
- One player upsizing helps them a lot in mid storms; everyone upsizing floods the street by the 25-yr and erodes the creek.
- Keep cards mostly win in frequent storms (2–10 yr); yards pool over the 0.75 ft property lines in big storms.
- `YEARS=1 node tools/balance.mjs 4 4`: with `CREEK_GOAL` 6, co-op bots win about half to three quarters; real odds make luck matter.
- `node tools/strategy.mjs 3 12 hoard easy medium`: never playing a card (hoard) must lose to easy most of the time.

## Conventions
- Mobile-first: one screen, big buttons at the bottom. Desktop puts the board left and the hand right.
- Escape user text with `esc()`. Firebase drops empty arrays — `normalize()` after reading.
- Lobbies live at `lobbies/storm-neighbors/<lobby>` in the scotts-game-room Firebase project.
- Run `node tools/test.mjs` after changing rules or the model.
