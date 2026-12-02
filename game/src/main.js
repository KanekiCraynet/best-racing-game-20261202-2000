// NEON RUSH — bootstrap. Wires the canvas, renderer, audio, input and the
// game loop together, exposes the debug hook the acceptance harness reads,
// and handles the ?autostart=1 / ?seed=N query params.
import { Game } from './game.js';
import { Renderer } from './render.js';
import { AudioEngine } from './audio.js';
import { Input } from './input.js';

const canvas = document.getElementById('game');
const renderer = new Renderer(canvas);
const audio = new AudioEngine();
const game = new Game(canvas, renderer, audio);

const input = new Input({
  onAnyInput: () => game.skipCountdown(),
  onSpace: () => {
    if (game.state === 'menu' || game.state === 'gameover' || game.state === 'finished') game.startRace();
    else game.skipCountdown();
  },
  onConfirm: () => {
    if (game.state === 'menu' || game.state === 'gameover' || game.state === 'finished') game.startRace();
    else if (game.state === 'paused') game.togglePause();
    else game.skipCountdown();
  },
  onRestartKey: () => {
    if (game.state === 'gameover' || game.state === 'finished') game.startRace();
  },
  onPauseKey: () => {
    if (game.state === 'playing' || game.state === 'paused') game.togglePause();
  },
  onMuteKey: () => game.toggleMute(),
});

// Debug hook for the acceptance harness (TEST-PLAN): live, mutated in place.
window.__raceGame = game.hook;

// Buttons (all real <button> elements, A11Y F04/F11).
document.getElementById('btn-start').addEventListener('click', (e) => { e.currentTarget.blur(); audio.unlock(); game.startRace(); });
document.getElementById('btn-restart').addEventListener('click', (e) => { e.currentTarget.blur(); game.startRace(); });
document.getElementById('btn-again').addEventListener('click', (e) => { e.currentTarget.blur(); game.startRace(); });
document.getElementById('btn-menu-over').addEventListener('click', () => game.toMenu());
document.getElementById('btn-menu-fin').addEventListener('click', () => game.toMenu());
document.getElementById('btn-resume').addEventListener('click', () => game.togglePause());
document.getElementById('btn-quit').addEventListener('click', () => game.toMenu());
document.getElementById('btn-pause').addEventListener('click', () => {
  if (game.state === 'playing' || game.state === 'paused') game.togglePause();
});
document.getElementById('btn-mute').addEventListener('click', () => game.toggleMute());

// Touch controls.
input.bindHoldButton(document.getElementById('touch-left'), 'left');
input.bindHoldButton(document.getElementById('touch-right'), 'right');
input.bindHoldButton(document.getElementById('touch-nitro'), 'nitro');
input.bindCanvasTap(canvas);

// Mute button reflects the stored preference from the start.
if (audio.muted) {
  const btn = document.getElementById('btn-mute');
  btn.setAttribute('aria-pressed', 'true');
  btn.setAttribute('aria-label', 'Unmute');
  btn.textContent = '✕';
}
document.getElementById('menu-best').textContent = String(game.best);

// Tab hidden -> suspend audio + auto-pause a running race (no score jump).
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    audio.suspend();
    if (game.state === 'playing') game.togglePause();
  } else {
    audio.resume();
  }
});

// Menu is the initial state; focus START for keyboard players (A11Y F03).
document.getElementById('btn-start').focus();

// ?autostart=1 jumps straight into the race (countdown still runs).
const params = new URLSearchParams(window.location.search);
if (params.get('autostart') === '1') {
  game.startRace();
}

// Main loop: fixed clamp on dt so a backgrounded tab never jumps the race.
// Perf Medium: when paused / game over / finished, draw once on the state
// transition and then idle — repainting the frozen scene at 60 fps wastes
// CPU/GPU and battery. The menu keeps drawing (live road behind the title
// is specified behaviour); `playing` always draws.
let last = performance.now();
let lastState = game.state;
let staticDrawn = false;
function frame(now) {
  const dt = Math.min(0.05, Math.max(0.0001, (now - last) / 1000));
  last = now;
  game.update(dt, input);
  const st = game.state;
  if (st === 'paused' || st === 'gameover' || st === 'finished') {
    if (!staticDrawn || st !== lastState) {
      renderer.draw(game, dt, game.time);
      staticDrawn = true;
    }
  } else {
    renderer.draw(game, dt, game.time);
    staticDrawn = false;
  }
  lastState = st;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
