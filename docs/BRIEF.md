# Working brief

Dramatic 3D multiplayer chess. Guests only, no login. Phone and laptop; Safari, Chrome, Firefox.
Look: classic Staunton shapes in a dark, cinematic arena. Captures shatter and burn. No gore.

## Rules for every contributor
- Edit only the files you own. Never edit `src/shared/*`, `package.json`, `src/client/anim/types.ts`, `src/client/board/{board3d,pieces,view}.ts`, `src/client/session/types.ts` or `src/client/settings.ts`: report the change you need instead.
- Do not commit, push, install packages, deploy or start other agents. The integrator does that.
- Other people are editing neighbouring files at the same time. A type error in a file you do not own is not yours to fix.
- Do not leave servers running. Use only your own port (`VITE_PORT`, `PORT`), wait for it to answer instead of sleeping, and stop only the process you started.
- Keep checks quick: run independent ones together, at most two browsers at a time, with a timeout on each.
- Simple code, few files, no new dependencies, no speculative options. Comments only for what is not obvious.
- Report honestly: what works, how you checked it, what is unfinished.

## Pieces (`models/src/<piece>.sculta` -> `public/models/<piece>.glb`)
1 unit = 1 square. Sculta is Z-up; the GLB is Y-up. Origin is the centre of the base, base at z = 0.
The front faces **+Y in Sculta** (-Z in the GLB). Part names are material slots; themes recolour them:
`body` (main), `trim` (metal collars, rims), `accent` (gems, eyes, inlays; optional), `felt` (0.02 thick base pad). No other slot names.

| piece | height | max radius |
|---|---|---|
| pawn | 0.735 | 0.285 |
| rook | 0.86 | 0.32 |
| knight | 0.98 | 0.33 |
| bishop | 1.08 | 0.32 |
| queen | 1.28 | 0.35 |
| king | 1.45 | 0.36 |

`pawn.sculta` is the reference: same foot profile (scaled to your radius), same thin gold collar language, 48 segments.
At most 12,000 triangles and 700 KB. It must read at a glance from a 55-degree camera on a phone, so silhouette first, then detail.
Build: `npx sculta eval --scene --critique --pivot origin --out public/models/X.glb --render models/X.png --size 640 models/src/X.sculta`, look at the PNG, then `node models/check.mjs X`.
Language help: `npx sculta spec`, `npx sculta spec --topic curves` (also deform, uv, remesh, scene).

## Animations (`src/client/anim/`)
Read `types.ts` and `util.ts` first. A clip is `{duration, update(t, dt), end?}`, a pure function of time.
`board3d.ts` owns all pieces and snaps the board to the true position when a clip ends or is skipped, so a clip can never corrupt the game.
Skips happen at any moment: use `ctx.temp()` for everything you add and `ctx.own()` before changing materials.
Never create materials, geometry or textures inside `update`. Meshes made with `ctx.temp` get their geometry and materials disposed, so clone shared ones.
Durations at full level: moves 0.35-0.8 s, captures 0.9-1.8 s, castling under 1.4 s, promotion under 1.8 s, check under 0.7 s, mate under 4.5 s.
"Fast" level squeezes any clip into 0.35 s automatically. Budget: 60 fps on a mid-range phone, under 40 extra draw calls.
See it: `/sandbox.html`, or `node tests/shoot.mjs <scene> <out.png> [frames] [engine] [w] [h]` for a film strip (scene names are in `sandbox.ts`). Look at your strips and iterate on what looks weak.

## App
Protocol: `src/shared/protocol.ts`. Rules: `src/shared/rules.ts` (chess.js is the only source of legality).
The server decides everything. Round trips are about 225 ms: show your own move immediately, then reconcile.
Moves carry `ply`, so stale and duplicate messages are rejected. Rebuild games by replaying moves, never from a FEN.
The guest token is secret: it only ever travels in `hello` and `welcome`.
Phones: `100dvh`, safe-area insets, 44 px targets, audio unlocked on first tap, reconnect on `visibilitychange`, feature-detect vibration.
