# NEON RUSH — Arcade Racer

[![make.fun · best-racing-game-20261202-2000](https://make.fun/badge/best-racing-game-20261202-2000.svg)](https://make.fun/bounty/best-racing-game-20261202-2000?utm_source=github&utm_medium=readme&utm_campaign=best-racing-game-20261202-2000)
[![rank](https://make.fun/badge/best-racing-game-20261202-2000/KanekiCraynet/best-racing-game-20261202-2000/rank.svg)](https://make.fun/bounty/best-racing-game-20261202-2000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-racing-game-20261202-2000)
[![reward](https://make.fun/badge/best-racing-game-20261202-2000/KanekiCraynet/best-racing-game-20261202-2000/reward.svg)](https://make.fun/bounty/best-racing-game-20261202-2000?utm_source=github&utm_medium=readme&utm_campaign=best-racing-game-20261202-2000)

Entry for the make.fun bounty **[Make the best racing game](https://make.fun/bounty/best-racing-game-20261202-2000)** (`best-racing-game-20261202-2000`).

A neon arcade racer in plain HTML5/JS: top-down, 3 lanes, 3 laps, one track.
Dodge slow cars, barrier pairs and oil slicks, grab nitro bolts, chase the
finish line — and the best score.

## Play

```sh
node serve.ts
# open http://localhost:8080
```

No build step, no network while playing (font is bundled locally, all sound
is synthesized with WebAudio).

**Controls**

| Input | Action |
| --- | --- |
| ← → / A D | Steer (hold) |
| SPACE (hold) | Nitro boost (×1.45 speed, ×2 score) |
| ↓ / S | Brake (down to 60% of the lap cap) |
| P | Pause |
| M | Mute (remembered) |
| R / Enter | Race again after game over / finish |
| Touch | ◀ ▶ buttons steer, NITRO button boosts, tap a screen half to steer |

**Rules**

- 3 laps, 3 lives. A crash costs 1 life, 150 points and half your speed;
  you are invulnerable for 1 second after.
- Near-miss (under 12 px gap, no contact): +75. Distance: +1 per 10 px
  (×2 on nitro). Lap bonuses +500 / +1000 / +1500, par bonus up to +500
  per lap, finish bonus +1500.
- Oil slicks make you slip for 0.6 s (steering reversed, speed ×0.85) —
  they never cost a life.
- The road bends gently (lap 1 straight, lap 2 ×0.6, lap 3 full). The
  shoulder slows you; the guard rail shoves you back.
- Chevrons at the top of the screen warn you about every obstacle before
  it enters the screen.

## Structure

```
main.ts            hand-in program (copies game/ + screenshots/, writes dossier.json)
vendor/            make.fun library, unchanged from the kit
serve.ts           tiny static server for local play
shots.json         screenshot scenes (query strings)
game/
  index.html       page + DOM HUD (score/lap/speed/lives are real text)
  styles.css       neon + brutalist tokens
  src/main.js      bootstrap, wiring, game loop, debug hook
  src/game.js      simulation: speed curve, scoring, collisions, laps
  src/track.js     road curve + seeded spawn director
  src/render.js    canvas renderer: pre-rendered glow sprites, pooled particles
  src/audio.js     synthesized WebAudio: engine, cues, bass-loop music
  src/input.js     keyboard + touch input
  assets/fonts/    Orbitron (OFL), bundled — zero network at runtime
screenshots/       1-cover.jpg, 2-nearmiss.jpg, 3-oil.jpg, 4-menu.jpg
```

Debug hook for testing: `window.__raceGame` exposes
`{state, score, speed, playerX, gameOver, collisions, lap, nitroSegments,
distancePx, lives}`. `?seed=N` makes spawns deterministic,
`?autostart=1` jumps straight into the race, `?shot=cover|nearmiss|oil|menu`
stages a scene for screenshots.

## License

MIT — see [LICENSE](LICENSE). Orbitron font is under the SIL Open Font License.
