# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Dramatic Chess: animated 3D multiplayer chess in the browser, guests only, no login. Three.js client without a UI framework, Node + WebSocket server, PostgreSQL storage. GPL-3.0-or-later; Stockfish (GPL-3.0) is served unmodified with its licence files.

## Commands

Development needs two processes:

```bash
npm start            # game server on PORT (default 8080); also serves dist/ if it was built
npm run dev          # Vite on VITE_PORT (default 5173); proxies /ws to localhost:PORT
```

Both read `PORT`: for Vite it is the server to proxy to. On other ports set it for both. Without `DATABASE_URL` the server keeps everything in memory; one startup log line is the only sign.

```bash
npm run build                                    # dist/; needed before `npm start` can serve the app
npm run types                                    # type check; there is no linter
npm test                                         # all Vitest tests
npx vitest run server/server.test.ts             # one file
npx vitest run tests/rules.test.ts -t "castl"    # tests whose name matches
```

`tests/*.mjs` are Playwright scripts, run by hand with `node` against running servers; `npm test` does not include them. Arguments are in each file's first lines. The defaults differ: `ui-play` and `ui-shots` expect Vite on 5201 and the server on 8201, `recover` needs a production build, `live` needs a deployed site.

Animations: open `/sandbox.html` (dev only) or make a film strip with `node tests/shoot.mjs <scene> <out.png>`. Scene names are in `src/client/sandbox.ts`.

Piece models: edit `models/src/X.sculta`, then

```bash
npx sculta eval --scene --critique --pivot origin --out public/models/X.glb --render models/X.png --size 640 models/src/X.sculta
node models/check.mjs X
```

## Architecture

### Code shared between server and browser

- Node runs the server's TypeScript directly, with no build step: imports need the `.ts` extension, types need `import type`, and only erasable syntax is allowed (no enums, no parameter properties).
- `src/shared/protocol.ts` defines every message. `src/shared/rules.ts` wraps chess.js, the only source of legality; `applyMove` produces the `MoveEvent` that views and animations consume.
- `server/game.ts` is also bundled into the browser: `BotSession` runs a local `Game` with the server's rules, clocks and offers. Keep it synchronous and free of Node imports. It reaches the outside only through `GameHost`.

A new client message goes through `protocol.ts`, `server/validate.ts` (which rebuilds each message from checked fields, so unknown ones are dropped), `server/app.ts`, then the sender in the client. A new server message usually needs a case in `reduce` in `src/client/session/online.ts`, and in `BotSession` if bot games need it.

### Game state

- The server decides everything. The client shows its own move at once, then reconciles (`playLocal` and `reduce` in `online.ts`, pure functions).
- Moves carry the `ply` they will become, so stale and duplicate messages are rejected.
- Rebuild games by replaying moves, never from a FEN, which loses repetition data.
- The guest token is secret: it travels only in `hello` and `welcome`, and the database stores its hash.

### Server

- `app.ts` holds connections, lobby, seeks and rooms in memory. After anything that may change a game, call `settle(room)`: it queues the save and sets the next deadline (flag, abandonment, abort).
- Game logic takes time from the injected `Time`, never `Date.now` or `setTimeout`, so tests can use `FakeTime` from `harness.ts`. Heartbeats use real time on purpose.
- `Writer` (`store.ts`) saves in the background, keeps only the newest write per key and retries until it succeeds, so every write must carry full state.
- Ratings in the database change only through `saveGame`, in one statement with the result. `savePlayer` updates just the name.
- `MemoryStore` and `SqlStore` must behave the same; `store.test.ts` runs against both (SQL through PGlite). The schema is a list of `create ... if not exists` run at startup; there are no migrations.
- Hosts overlap the old and new server during a deploy. `turn.ts` uses a Postgres advisory lock so only one owns the live games: the new one serves pages but refuses players until the old one has saved and released. In `index.ts` the lock is released after the games are saved, never before.

### Client

- `main.ts` is a hash router. Each screen's mount function returns a dispose function. Bot, review and puzzle code is loaded on demand.
- The game screen (`ui/game.ts`) talks only to the `GameSession` interface, implemented by `OnlineSession` and `BotSession`.
- `net.ts` is the single socket. It queues nothing while offline: code that needs state asks for it in `net.onReady`, which runs again after every reconnect.
- `Stage` (`ui/stage.ts`) is the `BoardView` screens use. It imports `Board3D` dynamically, falls back to `Board2D` without WebGL, and can swap them mid-game. Do not import `board3d.ts` statically from app code; it would pull Three.js into the first load.
- `engine.ts` runs one Stockfish worker for bots and analysis, one search at a time. `vite.config.ts` provides its files at `/engine/`.

### Animations (`src/client/anim/`)

`Board3D` owns every piece and snaps the board to the true position when a clip ends or is skipped, so a clip cannot corrupt the game. Clips can be skipped at any moment:

- A clip is `{ duration, update(t, dt), end? }`, driven only by time passed in: no timers, promises or `requestAnimationFrame`.
- Add objects with `ctx.temp()` and call `ctx.own()` before changing a piece's materials. `temp` objects get their geometry and materials disposed, so clone shared ones.
- Never create geometry, materials or textures inside `update`.

`docs/BRIEF.md` has the duration and performance budgets, piece dimensions, material slot names and phone requirements. Its "Rules for every contributor" section (file ownership, no commits) was written for agents working in parallel under an integrator; it does not apply to ordinary work.
