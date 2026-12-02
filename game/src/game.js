// Core simulation for NEON RUSH. All BALANCE-SPEC numbers are contracts here:
// canvas 960x540, track 576px / 3 lanes, player 96x168 at y=430, lap 12,000px,
// caps 520/680/820 px/s, accel +25 px/s^2, start 300, nitro x1.45 (1 seg/1.2s),
// brake to 60% cap in 0.5s, post-crash speed x0.5, invulnerable 1.0s, oil slip
// 0.6s (steer reversed 50%, speed x0.85), score +1/10px (x2 nitro), near-miss
// +75 (<12px gap), lap bonus +500/+1000/+1500, par bonus +25/s (max +500),
// finish +1500, crash -150 (floor 0), lives 3.
import { clamp, lerp, formatTime } from './util.js';
import { LAP_LEN, TOTAL_LEN, SpawnDirector, roadOffsetAt, laneX, ROAD_CENTER, TRACK_HALF } from './track.js';

export const CAPS = [520, 680, 820];
export const PAR = [27, 20, 17];
export const LAP_BONUS = [500, 1000, 1500];
const PLAYER_HALF_W = 48;
const PLAYER_HALF_H = 84;
const PLAYER_Y = 430;
const LATERAL_SPEED = 1400; // px/s while a steer key is held
const SHOULDER_HALF = TRACK_HALF + 24;

function el(id) { return document.getElementById(id); }

export class Game {
  constructor(canvas, renderer, audio) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.audio = audio;
    this.reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.director = new SpawnDirector(this.seedFromUrl());
    this.obstacles = [];
    for (let i = 0; i < 16; i++) {
      this.obstacles.push({
        alive: false, kind: 'slow', lane: 1, dist: 0, xOff: 0, w: 96, h: 168,
        speedFactor: 0.65, willChange: false, phase: 'idle', timer: 0,
        moveT: 0, fromX: 0, toX: 0, targetLane: 1, signalling: false,
        passed: false, nearMissDone: false, slipDone: false, collided: false,
      });
    }
    this.oilTrails = [];
    for (let i = 0; i < 6; i++) this.oilTrails.push({ alive: false, x: 0, y: 0, life: 0 });
    this.scratchEvents = [];
    this.hook = {
      state: 'menu', score: 0, speed: 0, playerX: 480, gameOver: false,
      collisions: 0, lap: 1, nitroSegments: 1, distancePx: 0, lives: 3,
      // Extra read-only debug fields for the BALANCE acceptance scenario
      // (tests/balance-test.mjs): status timers, race clock, tier, and a
      // live obstacle table. `obstacles` slots are preallocated once and
      // mutated in place by syncHook — no allocation in the hot path.
      slipTime: 0, invulnTime: 0, nitroActive: false, tier: 0,
      raceTime: 0, countdownT: 0,
      obstacles: [],
    };
    for (let i = 0; i < 16; i++) {
      this.hook.obstacles.push({ alive: false, kind: '', lane: 1, x: 0, y: 0, w: 0, signalling: false });
    }
    this.resetRace();
    this.state = 'menu';
    this.best = 0;
    try { this.best = parseInt(localStorage.getItem('neon-rush:best') || '0', 10) || 0; } catch (e) { /* ignore */ }
    this.time = 0;
    this.fpsEma = 60;
    this.tier = 0;
    this.tierTimer = 0;
    this.lastHud = {};
    this.announceTimer = 0;
    this.shotFrozen = false;
    this.countdownEl = el('countdown');
    this.bannerEl = el('banner');
    this.bannerTimer = 0;
    this.countdownShown = '';
    this.applyShotFromUrl();
    // Menu is the initial state: run showOverlay so the HUD-hide rule for
    // the menu (code-reviewer Required 3) applies from the first paint.
    // Staged ?shot= scenes already set state 'playing', so this is a no-op
    // for them.
    if (this.state === 'menu') this.showOverlay('menu');
    this.syncHud(true);
  }

  seedFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const s = parseInt(params.get('seed') || '7', 10);
    return Number.isFinite(s) ? s : 7;
  }

  // --- race lifecycle -------------------------------------------------------
  resetRace() {
    this.score = 0;
    this.distancePx = 0;
    this.scrollPx = 0;
    this.speed = 300;
    this.effectiveSpeed = 0;
    this.currentCap = CAPS[0];
    this.playerX = ROAD_CENTER;
    this.lap = 1;
    this.lives = 3;
    this.collisions = 0;
    this.nitroFuel = 1;
    this.nitroActive = false;
    this.braking = false;
    this.raceTime = 0;
    this.lapStartTime = 0;
    this.totalTime = 0;
    this.invulnTime = 0;
    this.slipTime = 0;
    this.shakeTime = 0;
    this.tilt = 0;
    this.railCooldown = 0;
    this.scrapeCooldown = 0;
    this.nearMissCooldown = 0;
    this.oilTrailTimer = 0;
    this.countdownT = 0;
    this.countdownShown = '';
    this.director.reset();
    for (const o of this.obstacles) o.alive = false;
    for (const t of this.oilTrails) t.alive = false;
    this.renderer.clearFx();
  }

  startRace() {
    if (this.state === 'playing' || this.state === 'paused') return;
    this.resetRace();
    this.state = 'playing';
    this.hook.gameOver = false;
    try {
      this.audio.unlock();
      this.audio.setMusicState('race');
      this.audio.startEngine();
    } catch (e) { /* audio must never break gameplay */ }
    this.countdownT = 2.0; // BALANCE: 2s countdown, skippable by any input
    this.countdownShown = '';
    this.showOverlay(null);
    el('touch').classList.add('on');
    this.announce('Race started. Lap 1 of 3.');
    this.syncHud(true);
  }

  skipCountdown() {
    if (this.state === 'playing' && this.countdownT > 0) {
      this.countdownT = 0;
      this.finishCountdown();
    }
  }

  finishCountdown() {
    this.countdownEl.style.display = 'none';
    this.countdownEl.textContent = '';
    this.audio.cue('go');
  }

  toMenu() {
    this.state = 'menu';
    this.hook.gameOver = false;
    this.resetRace();
    this.audio.stopEngine();
    this.audio.setMusicState('menu');
    this.showOverlay('menu');
    el('touch').classList.remove('on');
    el('menu-best').textContent = String(this.best);
    const start = el('btn-start');
    if (start) start.focus();
    this.syncHud(true);
  }

  togglePause() {
    if (this.state === 'playing') {
      this.state = 'paused';
      this.audio.stopEngine();
      this.audio.setMusicState('menu');
      this.showOverlay('pause');
      el('btn-resume').focus();
    } else if (this.state === 'paused') {
      this.state = 'playing';
      this.audio.unlock();
      this.audio.setMusicState('race');
      this.audio.startEngine();
      this.showOverlay(null);
      this.audio.setEngineSpeed(this.speed01(), this.nitroActive);
    }
  }

  toggleMute() {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.muted);
    const btn = el('btn-mute');
    btn.setAttribute('aria-pressed', String(this.audio.muted));
    btn.setAttribute('aria-label', this.audio.muted ? 'Unmute' : 'Mute');
    btn.textContent = this.audio.muted ? '✕' : '♪';
  }

  gameOver() {
    this.state = 'gameover';
    this.hook.gameOver = true;
    this.audio.cue('game-over');
    this.audio.stopEngine();
    this.audio.setMusicState('gameover');
    this.finishBest(false);
    this.showOverlay('gameover');
    el('touch').classList.remove('on');
    el('final-score').textContent = String(Math.floor(this.score));
    const isBest = this.score > 0 && Math.floor(this.score) >= this.best;
    el('final-newbest').classList.toggle('hidden', !isBest);
    el('btn-restart').focus();
    this.announce('Game over. Final score ' + Math.floor(this.score) + '.');
  }

  finishRace() {
    this.score += 1500;
    this.totalTime = this.raceTime;
    this.state = 'finished';
    this.audio.cue('finish');
    this.audio.stopEngine();
    this.audio.setMusicState('gameover');
    this.finishBest(true);
    this.showOverlay('finish');
    el('touch').classList.remove('on');
    el('finish-time').textContent = formatTime(this.totalTime);
    el('finish-score').textContent = String(Math.floor(this.score));
    const isBest = Math.floor(this.score) >= this.best;
    el('finish-newbest').classList.toggle('hidden', !isBest);
    el('btn-again').focus();
    this.announce('Finish! Final score ' + Math.floor(this.score) + '.');
    this.syncHud(true);
  }

  finishBest(isFinish) {
    const s = Math.floor(this.score);
    if (s > this.best) {
      this.best = s;
      try { localStorage.setItem('neon-rush:best', String(s)); } catch (e) { /* ignore */ }
    }
    el('final-best').textContent = 'Best: ' + this.best;
    el('finish-best').textContent = 'Best: ' + this.best;
  }

  showOverlay(name) {
    for (const id of ['menu', 'pause', 'gameover', 'finish']) {
      el(id).classList.toggle('hidden', id !== name);
    }
    // Code-reviewer Required 3: in the menu the HUD shows two lone "0"s
    // (score 0, speed 0) in slashed-zero Orbitron, which reads as a
    // rendering bug in the submit screenshot. The menu is its own screen,
    // so hide the HUD while it is up.
    el('hud').classList.toggle('hidden', name === 'menu');
  }

  announce(msg) {
    el('status').textContent = msg;
  }

  speed01() {
    return clamp(this.effectiveSpeed / (CAPS[2] * 1.45), 0, 1);
  }

  playerLane() {
    const center = ROAD_CENTER + roadOffsetAt(this.distancePx, this.lap);
    return clamp(Math.round((this.playerX - center) / 192) + 1, 0, 2);
  }

  // --- per-frame update ------------------------------------------------------
  update(dt, input) {
    this.time += dt;
    if (dt > 0) {
      this.fpsEma = this.fpsEma * 0.95 + (1 / dt) * 0.05;
      this.updateTier(dt);
    }
    // Keep the renderer's tier in sync so spawnParticle can enforce the
    // TECHART §3 tier caps (Tier 2: 60 live particles; Tier 3: sparks only).
    this.renderer.tier = this.tier;
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerEl.classList.remove('show');
    }
    if (this.state === 'menu') {
      if (!this.reducedMotion) this.scrollPx += 60 * dt;
      this.renderer.updateParticles(dt);
      this.syncHook();
      return;
    }
    if (this.state === 'paused' || this.state === 'gameover' || this.state === 'finished') {
      this.renderer.updateParticles(dt);
      this.syncHook();
      return;
    }
    if (this.shotFrozen) {
      // Staged screenshot scene: keep popups/particles exactly as placed.
      this.syncHook();
      return;
    }

    // --- countdown (state stays 'playing' so the harness sees it immediately).
    // Steering is live during the countdown (BALANCE §1: pre-positioning).
    if (this.countdownT > 0) {
      this.countdownT -= dt;
      this.scrollPx += 150 * dt;
      const steer = input.steer;
      const prevX = this.playerX;
      this.playerX += steer * LATERAL_SPEED * dt;
      const roadCenter = ROAD_CENTER + roadOffsetAt(this.distancePx, this.lap);
      this.playerX = clamp(this.playerX, roadCenter - SHOULDER_HALF, roadCenter + SHOULDER_HALF);
      const latVel = (this.playerX - prevX) / Math.max(dt, 0.0001);
      this.tilt = lerp(this.tilt, clamp(latVel / LATERAL_SPEED, -1, 1) * 0.21, clamp(dt * 14, 0, 1));
      this.updateCountdownDisplay();
      if (this.countdownT <= 0) this.finishCountdown();
      this.renderer.updateParticles(dt);
      this.syncHook();
      return;
    }

    this.raceTime += dt;
    this.braking = input.braking;
    const cap = CAPS[this.lap - 1];
    this.currentCap = cap;

    // --- nitro (brake + nitro together = nitro wins)
    const wantNitro = input.nitroHeld && this.nitroFuel > 0;
    if (wantNitro && !this.nitroActive) {
      this.nitroActive = true;
      this.audio.cue('nitro');
    }
    if (this.nitroActive) {
      this.nitroFuel -= dt / 1.2;
      if (this.nitroFuel <= 0 || !input.nitroHeld) {
        this.nitroFuel = Math.max(0, this.nitroFuel);
        this.nitroActive = false;
      }
    }

    // --- speed model
    if (this.braking && !this.nitroActive) {
      const target = cap * 0.6;
      const rate = cap * 0.8; // reach 60% of cap within 0.5s
      this.speed = this.speed > target ? Math.max(target, this.speed - rate * dt) : Math.min(target, this.speed + 25 * dt);
    } else if (this.speed < cap) {
      this.speed = Math.min(cap, this.speed + 25 * dt);
    } else if (this.speed > cap) {
      this.speed = Math.max(cap, this.speed - 100 * dt);
    }
    let eff = this.nitroActive ? this.speed * 1.45 : this.speed;
    if (this.slipTime > 0) eff *= 0.85;
    this.effectiveSpeed = eff;

    // --- steering (continuous while held; reversed + halved while slipping)
    let steer = input.steer;
    if (this.slipTime > 0) steer = -steer * 0.5;
    const prevX = this.playerX;
    this.playerX += steer * LATERAL_SPEED * dt;
    const roadCenter = ROAD_CENTER + roadOffsetAt(this.distancePx, this.lap);
    const latVel = (this.playerX - prevX) / Math.max(dt, 0.0001);
    const tiltTarget = clamp(latVel / LATERAL_SPEED, -1, 1) * 0.21 // ~12deg
      + (this.slipTime > 0 ? Math.sin(this.time * 22) * 0.14 : 0);
    this.tilt = lerp(this.tilt, tiltTarget, clamp(dt * 14, 0, 1));

    // --- shoulder + guard rail (not fatal: slow + push back)
    const offCentre = this.playerX - roadCenter;
    if (Math.abs(offCentre) > TRACK_HALF) {
      this.effectiveSpeed *= 0.65;
      // TECHART §3: dust cap 40, Tier 1 -> 20 (enforced via live count).
      const dustCap = this.tier >= 1 ? 20 : 40;
      if (!this.reducedMotion && Math.random() < 0.35 && this.renderer.liveCount('dust') < dustCap) {
        this.renderer.spawnParticle('dust', this.playerX + (offCentre > 0 ? 40 : -40), PLAYER_Y + 70, (Math.random() - 0.5) * 40, 60 + Math.random() * 40, 0.3, 4, '#8a93a6', false);
      }
      if (this.scrapeCooldown <= 0) { this.audio.cue('scrape'); this.scrapeCooldown = 1.0; }
    }
    if (Math.abs(offCentre) > SHOULDER_HALF) {
      this.playerX = roadCenter + Math.sign(offCentre) * SHOULDER_HALF;
      // Rail scrape: transient speed loss only (never a permanent cut to
      // base speed — grinding the rail must not stall the race).
      this.effectiveSpeed *= 0.85;
      if (this.railCooldown <= 0) {
        this.railCooldown = 0.5;
        this.shakeTime = Math.max(this.shakeTime, 0.08);
        this.renderer.burst(this.playerX, PLAYER_Y, ['#ff6b1a', '#f2f5f7'], 8, 160, 0.3, 4);
        this.audio.cue('scrape');
      }
    }

    // --- advance the world + score (distance points x2 on nitro)
    const step = this.effectiveSpeed * dt;
    this.distancePx += step;
    this.scrollPx += step;
    this.score += (step / 10) * (this.nitroActive ? 2 : 1);

    // --- timers
    if (this.invulnTime > 0) this.invulnTime -= dt;
    if (this.shakeTime > 0) this.shakeTime -= dt;
    if (this.railCooldown > 0) this.railCooldown -= dt;
    if (this.scrapeCooldown > 0) this.scrapeCooldown -= dt;
    if (this.nearMissCooldown > 0) this.nearMissCooldown -= dt;
    if (this.slipTime > 0) {
      this.slipTime -= dt;
      this.oilTrailTimer -= dt;
      if (this.oilTrailTimer <= 0) {
        this.oilTrailTimer = 0.1;
        for (const t of this.oilTrails) {
          if (!t.alive) { t.alive = true; t.x = this.playerX; t.y = PLAYER_Y + 78; t.life = 0.6; break; }
        }
      }
    }
    for (const t of this.oilTrails) {
      if (t.alive) { t.life -= dt; if (t.life <= 0) t.alive = false; }
    }

    // --- nitro flame particles (TECHART §3 Tier 3: no flame spawn —
    // the enlarged static player glow stands in for the flame).
    if (this.nitroActive && !this.reducedMotion && this.tier < 3) {
      for (let i = 0; i < 2; i++) {
        this.renderer.spawnParticle('flame', this.playerX + (Math.random() - 0.5) * 30, PLAYER_Y + 84,
          (Math.random() - 0.5) * 30, 160 + Math.random() * 120, 0.18, 5,
          Math.random() < 0.5 ? '#00bcff' : '#bbf351', false);
      }
    }

    // --- spawn director: pass the live obstacle pool (not just a count)
    // so the director can enforce the BALANCE §3 fairness gates on
    // lanes/distances — a barrier pair must not spawn while a slow car
    // is ahead, and a slow car must not spawn into a barrier pair's
    // free lane (track.js due()).
    const events = this.director.due(this.distancePx, this.raceTime, this.lap, this.playerLane(), this.obstacles, this.nitroActive, this.scratchEvents);
    for (const ev of events) this.spawnObstacle(ev);

    this.updateObstacles(dt);
    this.checkLapAndFinish();
    this.renderer.updateParticles(dt);

    // --- audio follows the same speed variable as the visuals
    this.audio.speed01 = this.speed01();
    this.audio.setEngineSpeed(this.speed01(), this.nitroActive);

    this.syncHud(false);
    this.syncHook();
  }

  updateTier(dt) {
    // TECHART §3: distinct step-down thresholds per tier (55 / 45 / 30 fps,
    // each sustained 2s) — the old single "< 55" trigger climbed to Tier 3
    // in ~6s at a steady 50 fps, where the spec says stay in Tier 1.
    // Recovery: one tier per 3s at fps >= 58.
    const downAt = this.tier === 0 ? 55 : this.tier === 1 ? 45 : 30;
    if (this.tier < 3 && this.fpsEma < downAt) {
      this.tierTimer += dt;
      if (this.tierTimer > 2) { this.tier++; this.tierTimer = 0; }
    } else if (this.fpsEma >= 58) {
      this.tierTimer += dt;
      if (this.tierTimer > 3 && this.tier > 0) { this.tier--; this.tierTimer = 0; }
    } else {
      this.tierTimer = 0;
    }
  }

  updateCountdownDisplay() {
    const t = Math.max(0, this.countdownT);
    const label = t > 1.5 ? '3' : t > 1.0 ? '2' : t > 0.5 ? '1' : 'GO!';
    if (label !== this.countdownShown) {
      this.countdownShown = label;
      this.countdownEl.style.display = 'block';
      this.countdownEl.textContent = label;
      this.countdownEl.classList.toggle('go', label === 'GO!');
      if (label !== 'GO!') this.audio.cue('countdown-beep');
    }
  }

  spawnObstacle(ev) {
    for (const o of this.obstacles) {
      if (o.alive) continue;
      o.alive = true;
      o.kind = ev.kind;
      o.lane = ev.lane;
      o.dist = ev.dist;
      o.xOff = 0;
      o.passed = false;
      o.nearMissDone = false;
      o.slipDone = false;
      o.collided = false;
      o.signalling = false;
      o.phase = 'idle';
      o.timer = 0;
      if (ev.kind === 'slow') {
        o.w = 96; o.h = 168;
        o.speedFactor = 0.6 + this.director.rng() * 0.1;
        o.willChange = this.director.rng() < 0.25;
        o.timer = 1.2;
      } else if (ev.kind === 'barrier') {
        o.w = 110; o.h = 52; o.speedFactor = 0;
      } else if (ev.kind === 'oil') {
        o.w = 120; o.h = 70; o.speedFactor = 0;
      } else {
        o.w = 60; o.h = 60; o.speedFactor = 0;
      }
      return;
    }
  }

  updateObstacles(dt) {
    for (const o of this.obstacles) {
      if (!o.alive) continue;
      // slow cars drive forward at 60-70% of scroll speed
      if (o.kind === 'slow') {
        o.dist += o.speedFactor * this.effectiveSpeed * dt;
        // one lane change, telegraphed: brake lights 0.5s, then 0.8s shift
        if (o.willChange && o.phase === 'idle') {
          o.timer -= dt;
          if (o.timer <= 0) { o.phase = 'signal'; o.timer = 0.5; o.signalling = true; }
        } else if (o.phase === 'signal') {
          o.timer -= dt;
          if (o.timer <= 0) {
            o.phase = 'move';
            o.moveT = 0;
            o.fromX = o.xOff;
            const dir = o.lane === 0 ? 1 : o.lane === 2 ? -1 : (this.director.rng() < 0.5 ? -1 : 1);
            o.targetLane = clamp(o.lane + dir, 0, 2);
            o.toX = (o.targetLane - o.lane) * 192;
          }
        } else if (o.phase === 'move') {
          o.moveT += dt / 0.8;
          const t = clamp(o.moveT, 0, 1);
          o.xOff = o.fromX + (o.toX - o.fromX) * (t * t * (3 - 2 * t));
          if (o.moveT >= 1) {
            o.lane = o.targetLane;
            o.xOff = 0;
            o.phase = 'done';
            o.signalling = false;
          }
        }
      }
      const y = PLAYER_Y - (o.dist - this.distancePx);
      if (o.dist < this.distancePx - 320) { o.alive = false; continue; }
      if (y > 540 + 260) { o.alive = false; continue; }
      const x = laneX(o.lane, o.dist, this.lap) + o.xOff;

      // --- pickup
      if (o.kind === 'pickup') {
        if (Math.abs(y - PLAYER_Y) < (PLAYER_HALF_H + 30) && Math.abs(x - this.playerX) < (PLAYER_HALF_W + 30)) {
          o.alive = false;
          const wasFull = this.nitroFuel >= 3;
          this.nitroFuel = Math.min(3, this.nitroFuel + 1);
          this.audio.cue('pickup');
          this.renderer.spawnParticle('ring', this.playerX, PLAYER_Y, 0, 0, 0.2, 10, '#00bcff', true);
          this.renderer.popup(this.playerX, PLAYER_Y - 110, 'NITRO +1');
          if (this.nitroFuel >= 3 && !wasFull) this.announce('Nitro full.');
          this.syncHud(true);
        }
        continue;
      }

      // --- oil: slip only, never costs a life or points.
      // BALANCE §2: slip 0.6s, speed x0.85 TRANSIENT (via eff *= 0.85 while
      // slipTime > 0 in update()). Never cut base speed here — the old
      // `this.speed *= 0.85` made the penalty permanent (recovered only
      // via +25 px/s^2 accel) and stacked to ~0.72x with the transient
      // multiplier. See code-reviewer Required 1.
      if (o.kind === 'oil') {
        if (!o.slipDone && this.slipTime <= 0
          && Math.abs(y - PLAYER_Y) < (PLAYER_HALF_H + 35) && Math.abs(x - this.playerX) < (PLAYER_HALF_W + 55)) {
          o.slipDone = true;
          this.slipTime = 0.6;
          this.audio.cue('scrape');
        }
        continue;
      }

      // --- near-miss: passed the player with a lateral gap under 12px
      if (!o.passed && o.dist < this.distancePx - 120) {
        o.passed = true;
        if (!o.nearMissDone && !o.collided && this.invulnTime <= 0 && this.nearMissCooldown <= 0) {
          const gap = Math.abs(x - this.playerX) - (PLAYER_HALF_W + o.w / 2);
          if (gap >= 0 && gap < 12) {
            o.nearMissDone = true;
            this.nearMissCooldown = 0.5;
            this.score += 75;
            this.audio.cue('near-miss');
            this.renderer.popup(this.playerX, PLAYER_Y - 110, 'NEAR MISS +75');
          }
        }
      }

      // --- collision (AABB, slightly forgiving hitboxes)
      if (this.invulnTime <= 0 && !o.collided
        && Math.abs(y - PLAYER_Y) < (PLAYER_HALF_H + o.h / 2 - 10)
        && Math.abs(x - this.playerX) < (PLAYER_HALF_W + o.w / 2 - 8)) {
        o.collided = true;
        this.onCrash(x, y);
        if (this.state !== 'playing') return;
      }
    }
  }

  onCrash(x, y) {
    this.collisions++;
    this.lives--;
    this.score = Math.max(0, this.score - 150);
    this.speed *= 0.5;
    this.invulnTime = 1.0;
    this.shakeTime = 0.12;
    this.audio.cue('crash');
    if (!this.reducedMotion) {
      this.renderer.burst(x, y, ['#bbf351', '#f2f5f7', '#ff3b30'], 24, 260, 0.45, 5);
    }
    this.syncHud(true);
    if (this.lives <= 0) this.gameOver();
  }

  checkLapAndFinish() {
    if (this.distancePx >= TOTAL_LEN) {
      this.finishRace();
      return;
    }
    const lapNow = Math.min(3, Math.floor(this.distancePx / LAP_LEN) + 1);
    if (lapNow > this.lap) {
      const lapTime = this.raceTime - this.lapStartTime;
      const parBonus = clamp((PAR[this.lap - 1] - lapTime) * 25, 0, 500);
      const bonus = LAP_BONUS[this.lap - 1];
      this.score += bonus + parBonus;
      this.lap = lapNow;
      this.lapStartTime = this.raceTime;
      this.audio.cue('lap');
      const label = lapNow === 3 ? 'FINAL LAP' : 'LAP ' + lapNow + '/3';
      this.showBanner(label);
      this.renderer.popup(this.playerX, PLAYER_Y - 130, '+' + bonus + ' LAP ' + (lapNow - 1));
      this.announce('Lap ' + lapNow + ' of 3.');
      this.syncHud(true);
    }
  }

  showBanner(text) {
    this.bannerEl.textContent = text;
    this.bannerEl.classList.add('show');
    this.bannerTimer = 1.6;
  }

  // --- HUD sync (DOM text; only touch the DOM when a value changed) ---------
  syncHud(force) {
    const set = (id, value) => {
      if (force || this.lastHud[id] !== value) {
        this.lastHud[id] = value;
        const node = el(id);
        if (node) node.textContent = value;
      }
    };
    set('hud-score', String(Math.floor(this.score)));
    set('hud-best', String(this.best));
    set('hud-lap', this.lap + '/3');
    set('hud-lap-big', 'LAP ' + this.lap + '/3');
    set('hud-speed', String(Math.round(this.effectiveSpeed * 0.3)));
    const livesStr = '▮'.repeat(Math.max(0, this.lives)) + '▯'.repeat(Math.max(0, 3 - this.lives));
    set('hud-lives', livesStr);
    const full = this.nitroFuel >= 3;
    set('hud-nitro-state', full ? 'FULL' : this.nitroFuel >= 1 ? 'READY' : 'EMPTY');
    const nitroEl = el('hud-nitro');
    if (nitroEl) {
      const segs = nitroEl.children;
      for (let i = 0; i < 3; i++) {
        const on = this.nitroFuel > i;
        const frac = clamp(this.nitroFuel - i, 0, 1);
        segs[i].classList.toggle('on', on);
        segs[i].classList.toggle('full', full);
        segs[i].style.opacity = on ? (frac < 1 ? '0.55' : '1') : '1';
      }
      nitroEl.setAttribute('aria-label', 'Nitro: ' + Math.floor(this.nitroFuel) + ' of 3 segments' + (full ? ', full' : ''));
    }
    const speedEl = el('hud-speed');
    if (speedEl) {
      const hot = this.effectiveSpeed > this.currentCap * 0.8 && !this.reducedMotion;
      speedEl.classList.toggle('hot', hot);
    }
    const livesEl = el('hud-lives');
    if (livesEl) {
      livesEl.classList.toggle('lost', this.lives === 0);
      livesEl.setAttribute('aria-label', this.lives + (this.lives === 1 ? ' life' : ' lives'));
    }
  }

  syncHook() {
    const h = this.hook;
    h.state = this.state;
    h.score = Math.floor(this.score);
    h.speed = Math.round(this.effectiveSpeed);
    h.playerX = Math.round(this.playerX);
    h.gameOver = this.state === 'gameover';
    h.collisions = this.collisions;
    h.lap = this.lap;
    h.nitroSegments = Math.round(this.nitroFuel * 10) / 10;
    h.distancePx = Math.round(this.distancePx);
    h.lives = this.lives;
    h.slipTime = Math.round(this.slipTime * 1000) / 1000;
    h.invulnTime = Math.round(this.invulnTime * 1000) / 1000;
    h.nitroActive = this.nitroActive;
    h.tier = this.tier;
    h.raceTime = Math.round(this.raceTime * 100) / 100;
    h.countdownT = Math.round(this.countdownT * 100) / 100;
    const slots = h.obstacles;
    for (let i = 0; i < this.obstacles.length; i++) {
      const o = this.obstacles[i];
      const s = slots[i];
      s.alive = o.alive;
      s.kind = o.alive ? o.kind : '';
      s.lane = o.lane;
      s.x = o.alive ? Math.round(laneX(o.lane, o.dist, this.lap) + (o.xOff || 0)) : 0;
      s.y = o.alive ? Math.round(PLAYER_Y - (o.dist - this.distancePx)) : 0;
      s.w = o.w;
      s.signalling = !!o.signalling;
    }
  }

  // --- staged scenes for screenshots (?shot=cover|nearmiss|oil|menu) -------
  applyShotFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const shot = params.get('shot');
    if (!shot || shot === 'menu') return;
    // Security Low 1: unknown ?shot= values used to freeze the game (the
    // freeze was set before the allowlist check). Ignore anything outside
    // the staged-scene set instead.
    if (shot !== 'cover' && shot !== 'nearmiss' && shot !== 'oil') return;
    this.shotFrozen = true;
    this.state = 'playing';
    this.showOverlay(null);
    el('touch').classList.remove('on'); // clean frame: no touch buttons in shots
    if (shot === 'cover') {
      // Lap 3, 300px from the finish line, nitro burning, speed lines on.
      this.lap = 3;
      this.distancePx = TOTAL_LEN - 300;
      this.scrollPx = this.distancePx;
      this.speed = 820;
      this.effectiveSpeed = 820 * 1.45;
      this.currentCap = 820;
      this.nitroFuel = 3;
      this.nitroActive = true;
      this.score = 7840;
      this.playerX = ROAD_CENTER + roadOffsetAt(this.distancePx, 3) - 40;
      this.spawnStaged('slow', 0, this.distancePx + 260);
      this.spawnStaged('barrier', 2, this.distancePx + 380);
      this.spawnStaged('barrier', 1, this.distancePx + 380);
      this.renderer.popup(this.playerX, PLAYER_Y - 120, 'NEAR MISS +75');
    } else if (shot === 'nearmiss') {
      this.lap = 1;
      this.distancePx = 4000;
      this.scrollPx = 4000;
      this.speed = 520;
      this.effectiveSpeed = 520;
      this.currentCap = 520;
      this.score = 1250;
      this.playerX = ROAD_CENTER;
      const o = this.spawnStaged('slow', 2, this.distancePx - 30);
      if (o) { o.passed = true; o.nearMissDone = true; }
      this.renderer.popup(this.playerX, PLAYER_Y - 120, 'NEAR MISS +75');
    } else if (shot === 'oil') {
      this.lap = 1;
      this.distancePx = 5200;
      this.scrollPx = 5200;
      this.speed = 480;
      this.effectiveSpeed = 480 * 0.85;
      this.currentCap = 520;
      this.score = 980;
      this.slipTime = 0.5;
      this.tilt = 0.14;
      this.spawnStaged('oil', 1, this.distancePx + 40); // slick peeking ahead of the car
      const t = this.oilTrails[0];
      t.alive = true; t.x = this.playerX; t.y = PLAYER_Y + 78; t.life = 0.6;
    }
    this.syncHud(true);
    this.syncHook();
  }

  spawnStaged(kind, lane, dist) {
    for (const o of this.obstacles) {
      if (o.alive) continue;
      o.alive = true;
      o.kind = kind;
      o.lane = lane;
      o.dist = dist;
      o.xOff = 0;
      o.passed = false;
      o.nearMissDone = false;
      o.slipDone = false;
      o.collided = false;
      o.signalling = false;
      o.phase = 'done';
      if (kind === 'slow') { o.w = 96; o.h = 168; o.speedFactor = 0.65; }
      else if (kind === 'barrier') { o.w = 110; o.h = 52; }
      else if (kind === 'oil') { o.w = 120; o.h = 70; }
      return o;
    }
    return null;
  }
}
