# SKYLANE: Ring Runner — 3 Courses, 30 Rings, Full Instruments & Runway Landings

[![make.fun](https://make.fun/badge/best-flight-game-20261219-1200.svg)](https://make.fun/c/best-flight-game-20261219-1200)
[![rank](https://make.fun/badge/best-flight-game-20261219-1200/supremexcell/best-flight-game-20261219/rank.svg)](https://make.fun/c/best-flight-game-20261219-1200/leaderboard)
[![reward](https://make.fun/badge/best-flight-game-20261219-1200/supremexcell/best-flight-game-20261219/reward.svg)](https://make.fun/c/best-flight-game-20261219-1200/leaderboard)

An original flight game that plays offline in a desktop browser
from its own files: no network, no build step, no external
assets. Thread glowing rings down a river valley from a chase
view, watch a full instrument panel, then grease the landing on
a lit runway.

## How it plays

- **Real flight model.** Bank to turn, pitch to climb and dive,
  throttle for speed. Drop below 52 knots and the wing stalls:
  the nose drops and you sink until speed recovers. Fly into a
  ridge and the flight ends.
- **30 rings, 3 courses.** Valley Run (8 rings), Ridge Runner
  (12 rings between high ridges) and Dusk Delivery (10 rings at
  dusk on a short tank). The gold ring is live; an arrow and a
  distance readout guide you, and a missed ring stays live until
  you thread it.
- **Runway landings.** After the last ring the runway lights up.
  Land aligned, slow and gentle for a Greased grade; arrive fast,
  hard or crosswise and you crash. Score = rings × 1000 + time
  bonus + landing grade + fuel remaining, ranked S/A/B/C.
- **Full instruments.** Airspeed, altimeter, heading compass,
  artificial horizon, fuel gauge, vertical-speed indicator, a
  course minimap, and STALL / TERRAIN / LOW FUEL warnings — all
  lit and readable in flight.
- **Fuel matters.** The tank drains with throttle; empty means
  the engine quits and you glide. Dusk Delivery starts with 62%.
- **Seeded and deterministic.** Terrain, rings and scatter all
  derive from a seeded RNG: `?seed=N` replays the same course,
  and the headless playtest proves it across 69 assertions,
  including autopilot flights that clear and land all 3 courses.

## Controls

- W / S (or Shift / Ctrl): throttle up / down
- ← → or A / D: roll and turn · ↑ ↓: climb / dive
- Mouse drag: steer · 1 / 2 / 3: pick a course · M: mute ·
  R: retry · Esc: back to title

## Run it

```
node serve.ts          # then open http://localhost:8097
node playtest.mjs      # headless verification of the engine
MAKEFUN_OUTPUT_DIR=out node main.ts   # build the hand-in dossier
```

## Structure

- `game/src/random.js` — mulberry32 seeded RNG, value noise
- `game/src/course.js` — valley terrain, 3 courses, rings, runway
- `game/src/flight.js` — DOM-free flight model, rules, scoring
- `game/src/audio.js` — WebAudio synth: engine, chimes, warnings
- `game/src/render.js` — pseudo-3D canvas renderer, HUD, screens
- `game/src/main.js` — input, loop, screens, shot staging
- `playtest.mjs` — 69-assertion headless verification

Built for the make.fun [best flight game bounty](https://make.fun/c/best-flight-game-20261219-1200).
