// Renderer for NEON RUSH — canvas 2D, single canvas + HUD in DOM.
// TECHART rules enforced: zero shadowBlur in the loop (glow = pre-rendered
// sprites), zero gradients created per frame, particle pool capped at 120,
// zero allocation in the hot path (pooled slots, precomputed colour strings).
import { clamp, mulberry32 } from './util.js';
import { LAP_LEN, TOTAL_LEN, roadOffsetAt, laneX, ROAD_CENTER, TRACK_HALF } from './track.js';

const W = 960;
const H = 540;
const PLAYER_Y = 430;
const MAX_PARTICLES = 120;
const ROAD_TILE_W = TRACK_HALF * 2 + 48; // 624: road + 24px shoulders each side
const ROAD_TILE_H = 120; // one dash period (60px dash on + 60px off; shade also flips per 120px)
const ROAD_BAND = 30; // screen rows drawn per drawImage slice of the road tile
const COLORS = {
  lime: '#bbf351', cyan: '#00bcff', red: '#ff3b30', orange: '#ff6b1a',
  purple: '#7a5cff', white: '#f2f5f7', gray: '#8a93a6', slow: '#7a8494',
  asphalt: '#12141c', asphalt2: '#1a1d29', bg: '#07090f',
};

function makeGlowSprite(r, g, b) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const x = c.getContext('2d');
  const grad = x.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, 'rgba(' + r + ',' + g + ',' + b + ',0.85)');
  grad.addColorStop(0.4, 'rgba(' + r + ',' + g + ',' + b + ',0.35)');
  grad.addColorStop(1, 'rgba(' + r + ',' + g + ',' + b + ',0)');
  x.fillStyle = grad;
  x.fillRect(0, 0, 128, 128);
  return c;
}

function makeSkyTile() {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  const rng = mulberry32(1337);
  x.fillStyle = COLORS.bg;
  x.fillRect(0, 0, W, H);
  // stars: fixed positions, drawn once
  x.fillStyle = '#f2f5f7';
  for (let i = 0; i < 70; i++) {
    const sx = rng() * W;
    const sy = rng() * H;
    const s = rng() < 0.8 ? 1 : 2;
    x.globalAlpha = 0.25 + rng() * 0.6;
    x.fillRect(sx, sy, s, s);
  }
  x.globalAlpha = 1;
  // moon crescent, top right
  x.fillStyle = '#e8eef7';
  x.beginPath(); x.arc(856, 64, 26, 0, Math.PI * 2); x.fill();
  x.fillStyle = COLORS.bg;
  x.beginPath(); x.arc(866, 58, 23, 0, Math.PI * 2); x.fill();
  // city silhouettes left + right of the road, windows as dim dots
  for (let side = 0; side < 2; side++) {
    let bx = side === 0 ? 0 : 800;
    const end = side === 0 ? 168 : W;
    while (bx < end) {
      const bw = 34 + rng() * 52;
      const bh = 90 + rng() * 220;
      const by = H - bh;
      x.fillStyle = '#0a0c12';
      x.fillRect(bx, by, bw, bh);
      for (let wy = by + 10; wy < H - 8; wy += 16) {
        for (let wx = bx + 6; wx < bx + bw - 6; wx += 12) {
          if (rng() < 0.28) {
            x.fillStyle = rng() < 0.6 ? 'rgba(0,188,255,0.5)' : 'rgba(187,243,81,0.45)';
            x.fillRect(wx, wy, 3, 4);
          }
        }
      }
      bx += bw + 6 + rng() * 20;
    }
  }
  return c;
}

// Pre-rendered road tile (TECHART §2): one dash period, two periods stacked
// so any 30px band can be sliced without wrapping. Tile row v (0..239)
// shows the pattern for q = (119 - v) mod 120, where q = d mod 120 is the
// distance phase (dash on while q < 60); the top half (rows 0..119) is the
// even-120px shade, the bottom half (rows 120..239) the odd shade.
// Tile columns mirror drawRoad's old per-row layout: shoulders 0..24 and
// 600..624, asphalt 24..600, lime edges 24..27 / 597..600, cyan dashes
// 214..218 / 406..410 (lane dividers at centre +/- 96).
function makeRoadTile() {
  const c = document.createElement('canvas');
  c.width = ROAD_TILE_W; c.height = ROAD_TILE_H * 2;
  const x = c.getContext('2d');
  for (let half = 0; half < 2; half++) {
    const base = half * ROAD_TILE_H;
    const asphalt = half === 0 ? COLORS.asphalt : COLORS.asphalt2;
    for (let v = 0; v < ROAD_TILE_H; v++) {
      const y = base + v;
      const q = ROAD_TILE_H - 1 - v; // q = 119 - v within this period
      // shoulders
      x.fillStyle = COLORS.asphalt2;
      x.fillRect(0, y, 24, 1);
      x.fillRect(ROAD_TILE_W - 24, y, 24, 1);
      // asphalt
      x.fillStyle = asphalt;
      x.fillRect(24, y, TRACK_HALF * 2, 1);
      // edge lines (lime, 3px)
      x.fillStyle = COLORS.lime;
      x.fillRect(24, y, 3, 1);
      x.fillRect(ROAD_TILE_W - 24 - 3, y, 3, 1);
      // dashed centre lane dividers (cyan) while q < 60
      if (q < 60) {
        x.fillStyle = COLORS.cyan;
        x.fillRect(ROAD_TILE_W / 2 - 96 - 2, y, 4, 1);
        x.fillRect(ROAD_TILE_W / 2 + 96 - 2, y, 4, 1);
      }
    }
  }
  return c;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.glow = {
      lime: makeGlowSprite(187, 243, 81),
      cyan: makeGlowSprite(0, 188, 255),
      red: makeGlowSprite(255, 59, 48),
      orange: makeGlowSprite(255, 107, 26),
      purple: makeGlowSprite(122, 92, 255),
      white: makeGlowSprite(242, 245, 247),
    };
    this.sky = makeSkyTile();
    this.roadTile = makeRoadTile();
    // Sky lives on its own canvas (#sky, painted once here): the game
    // canvas no longer blits a full 960x540 tile every frame (perf
    // Medium). Parallax is a CSS translate on #sky, updated by updateSky().
    this.skyCanvas = document.getElementById('sky');
    this.lastSkyY = null;
    this.lastSkyStatic = null;
    if (this.skyCanvas) {
      const sx = this.skyCanvas.getContext('2d');
      sx.drawImage(this.sky, 0, 0);
      sx.drawImage(this.sky, 0, H);
    }
    // Degradation tier, synced from Game.update() every frame (TECHART §3).
    this.tier = 0;
    this.particles = [];
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({ alive: false, kind: '', x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 1, size: 2, color: '#ffffff', ring: false });
    }
    this.popups = [];
    for (let i = 0; i < 8; i++) this.popups.push({ alive: false, x: 0, y: 0, text: '', life: 0 });
    this.speedLineX = [];
    const rng = mulberry32(99);
    for (let i = 0; i < 14; i++) this.speedLineX.push(rng());
    this.frame = 0;
  }

  spawnParticle(kind, x, y, vx, vy, life, size, color, ring) {
    // TECHART §3 tier caps (perf HIGH 2): Tier 2 caps live particles at
    // 60; Tier 3 spawns nothing except crash sparks, capped at 12 live.
    if (this.tier >= 3) {
      if (kind !== 'spark') return;
      if (this.liveCount('spark') >= 12) return;
    } else if (this.tier >= 2) {
      if (this.liveCount() >= 60) return;
    }
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.alive) {
        p.alive = true; p.kind = kind; p.x = x; p.y = y; p.vx = vx; p.vy = vy;
        p.life = life; p.maxLife = life; p.size = size; p.color = color; p.ring = !!ring;
        return;
      }
    }
  }

  /** Live particle count, optionally restricted to one kind. */
  liveCount(kind) {
    let n = 0;
    for (const p of this.particles) {
      if (p.alive && (kind === undefined || p.kind === kind)) n++;
    }
    return n;
  }

  burst(x, y, colors, count, speed, life, size) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.4 + Math.random() * 0.6);
      this.spawnParticle('spark', x, y, Math.cos(a) * v, Math.sin(a) * v, life * (0.6 + Math.random() * 0.4), size, colors[i % colors.length], false);
    }
  }

  popup(x, y, text) {
    for (let i = 0; i < this.popups.length; i++) {
      const p = this.popups[i];
      if (!p.alive) { p.alive = true; p.x = x; p.y = y; p.text = text; p.life = 1.1; return; }
    }
  }

  clearFx() {
    for (const p of this.particles) p.alive = false;
    for (const p of this.popups) p.alive = false;
  }

  updateParticles(dt) {
    for (const p of this.particles) {
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) { p.alive = false; continue; }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.98; p.vy *= 0.98;
    }
    for (const p of this.popups) {
      if (!p.alive) continue;
      p.life -= dt;
      p.y -= 34 * dt;
      if (p.life <= 0) p.alive = false;
    }
  }

  draw(game, dt, time) {
    const ctx = this.ctx;
    const g = game;
    this.frame++;
    ctx.save();
    // The sky now lives on its own canvas (see updateSky), so this canvas
    // must be cleared explicitly — the old full-screen sky blit used to do
    // the clearing. clearRect is a plain fill, far cheaper than blitting
    // the 960x540 sky tile (twice, with parallax) every frame.
    ctx.clearRect(0, 0, W, H);
    this.updateSky(g);
    // screen shake (skipped under reduced motion / high degradation tier)
    if (g.shakeTime > 0 && !g.reducedMotion && g.tier < 2) {
      const amp = g.shakeTime * 40;
      ctx.translate((Math.random() - 0.5) * amp, (Math.random() - 0.5) * amp);
    }
    this.drawRoad(g);
    this.drawFinishLines(g);
    this.drawOilTrails(g);
    this.drawObstacles(g, time);
    this.drawPlayer(g, time);
    this.drawParticles();
    this.drawSpeedLines(g);
    this.drawPopups();
    this.drawChevrons(g, time);
    ctx.restore();
  }

  // Sky parallax without repainting: #sky holds two copies of the sky tile
  // (painted once in the constructor) and is moved with a CSS transform.
  // The transform is only written when it actually changes (same-value
  // writes are skipped), so a static sky costs nothing per frame.
  updateSky(g) {
    const c = this.skyCanvas;
    if (!c) return;
    const staticSky = g.tier >= 3 || g.reducedMotion;
    const off = staticSky ? 0 : (g.scrollPx * 0.3) % H;
    // Canvas top edge sits at (off - H) backing px; convert to CSS px.
    const y = (off - H) * (c.clientHeight / (H * 2));
    if (this.lastSkyY !== null && Math.abs(y - this.lastSkyY) < 0.25 && this.lastSkyStatic === staticSky) return;
    this.lastSkyY = y;
    this.lastSkyStatic = staticSky;
    c.style.transform = 'translateY(' + y.toFixed(2) + 'px)';
  }

  // Road from the pre-rendered tile (TECHART §2): the old loop issued ~270
  // fillRects + ~180 fillStyle changes per frame. Now each 30px band is one
  // drawImage slice (18/frame), with the curve offset taken at the band
  // centre. Distance phase: d = distancePx + (PLAYER_Y - y) decreases
  // downward, so within a band q = d mod 120 counts down from qTop; a band
  // that crosses a period boundary is split in two draws (shade flips).
  drawRoad(g) {
    const ctx = this.ctx;
    const lap = g.lap;
    for (let y = 0; y < H; y += ROAD_BAND) {
      const dTop = g.distancePx + (PLAYER_Y - y);
      const qTop = ((dTop % ROAD_TILE_H) + ROAD_TILE_H) % ROAD_TILE_H;
      const kTop = Math.floor(dTop / ROAD_TILE_H);
      const dMid = dTop - ROAD_BAND / 2;
      const center = ROAD_CENTER + roadOffsetAt(dMid, lap);
      const dx = Math.round(center - ROAD_TILE_W / 2);
      const len1 = Math.min(ROAD_BAND, qTop + 1);
      const half1 = ((kTop % 2) + 2) % 2;
      const sy1 = half1 * ROAD_TILE_H + (ROAD_TILE_H - 1 - qTop);
      ctx.drawImage(this.roadTile, 0, sy1, ROAD_TILE_W, len1, dx, y, ROAD_TILE_W, len1);
      if (len1 < ROAD_BAND) {
        const len2 = ROAD_BAND - len1;
        const half2 = (((kTop - 1) % 2) + 2) % 2;
        ctx.drawImage(this.roadTile, 0, half2 * ROAD_TILE_H, ROAD_TILE_W, len2, dx, y + len1, ROAD_TILE_W, len2);
      }
    }
  }

  drawFinishLines(g) {
    const ctx = this.ctx;
    const lines = [LAP_LEN, LAP_LEN * 2, TOTAL_LEN];
    for (let i = 0; i < lines.length; i++) {
      const y = PLAYER_Y - (lines[i] - g.distancePx);
      if (y < -30 || y > H + 10) continue;
      const center = ROAD_CENTER + roadOffsetAt(lines[i], clamp(i + 1, 1, 3));
      const cols = 12;
      const cw = (TRACK_HALF * 2) / cols;
      for (let cxi = 0; cxi < cols; cxi++) {
        for (let r = 0; r < 2; r++) {
          ctx.fillStyle = (cxi + r) % 2 === 0 ? '#f2f5f7' : '#07090f';
          ctx.fillRect(center - TRACK_HALF + cxi * cw, y + r * 12, cw, 12);
        }
      }
      if (lines[i] === TOTAL_LEN) {
        ctx.fillStyle = COLORS.lime;
        ctx.font = '900 22px Orbitron, "Arial Black", sans-serif';
        ctx.textAlign = 'center';
        // Label below the line when the line is near the top (HUD sits there).
        ctx.fillText('FINISH', center, y < 60 ? y + 46 : y - 10);
      }
    }
  }

  drawOilTrails(g) {
    const ctx = this.ctx;
    for (const t of g.oilTrails) {
      if (!t.alive) continue;
      ctx.globalAlpha = clamp(t.life / 0.6, 0, 1) * 0.7;
      ctx.fillStyle = COLORS.purple;
      ctx.beginPath();
      ctx.ellipse(t.x, t.y, 26, 12, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  obstacleScreenY(o, g) {
    return PLAYER_Y - (o.dist - g.distancePx);
  }

  drawObstacles(g, time) {
    const ctx = this.ctx;
    for (const o of g.obstacles) {
      if (!o.alive) continue;
      const y = this.obstacleScreenY(o, g);
      if (y < -220 || y > H + 220) continue;
      const x = laneX(o.lane, o.dist, g.lap) + (o.xOff || 0);
      if (o.kind === 'slow') this.drawSlowCar(x, y, o, g);
      else if (o.kind === 'barrier') this.drawBarrier(x, y);
      else if (o.kind === 'oil') this.drawOil(x, y, time);
      else if (o.kind === 'pickup') this.drawPickup(x, y, time, g);
    }
  }

  drawSlowCar(x, y, o, g) {
    const ctx = this.ctx;
    const near = Math.abs(y - PLAYER_Y) < 150;
    if (g.tier < 2 && near) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.5;
      ctx.drawImage(this.glow.red, x - 48, y + 40, 96, 96);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.fillStyle = COLORS.slow;
    ctx.strokeStyle = '#07090f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x - 48, y - 84, 96, 168, 10);
    ctx.fill(); ctx.stroke();
    // windshield + roof
    ctx.fillStyle = '#0d1017';
    ctx.beginPath();
    ctx.moveTo(x - 36, y - 52); ctx.lineTo(x + 36, y - 52);
    ctx.lineTo(x + 30, y - 8); ctx.lineTo(x - 30, y - 8);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#1a1d29';
    ctx.fillRect(x - 34, y + 6, 68, 34);
    // brake lights (bright while telegraphing a lane change)
    ctx.fillStyle = o.signalling ? '#ff6b5e' : COLORS.red;
    ctx.fillRect(x - 40, y + 66, 16, 10);
    ctx.fillRect(x + 24, y + 66, 16, 10);
  }

  drawBarrier(x, y) {
    const ctx = this.ctx;
    ctx.fillStyle = COLORS.orange;
    ctx.strokeStyle = '#07090f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x - 55, y - 26, 110, 52, 6);
    ctx.fill(); ctx.stroke();
    ctx.strokeStyle = '#f2f5f7';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(x - 44, y + 18); ctx.lineTo(x - 10, y - 18);
    ctx.moveTo(x - 4, y + 18); ctx.lineTo(x + 30, y - 18);
    ctx.moveTo(x + 36, y + 18); ctx.lineTo(x + 48, y + 6);
    ctx.stroke();
  }

  drawOil(x, y, time) {
    const ctx = this.ctx;
    ctx.fillStyle = '#5a3fd4';
    ctx.beginPath();
    ctx.ellipse(x, y, 60, 35, 0, 0, Math.PI * 2);
    ctx.fill();
    // thin white rim (A11Y F14) + moving specular arc
    ctx.strokeStyle = 'rgba(242,245,247,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(x, y, 60, 35, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(242,245,247,0.4)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(x, y, 44, 22, 0, Math.PI * 1.15 + Math.sin(time * 2) * 0.2, Math.PI * 1.65);
    ctx.stroke();
  }

  drawPickup(x, y, time, g) {
    const ctx = this.ctx;
    const pulse = g.reducedMotion ? 1 : 1 + 0.06 * Math.sin(time * 10.5);
    const s = 30 * pulse;
    if (g.tier < 2) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.7;
      ctx.drawImage(this.glow.cyan, x - 48, y - 48, 96, 96);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.fillStyle = COLORS.cyan;
    ctx.strokeStyle = '#07090f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + 6, y - s);
    ctx.lineTo(x - 14, y + 2);
    ctx.lineTo(x - 2, y + 2);
    ctx.lineTo(x - 8, y + s);
    ctx.lineTo(x + 14, y - 4);
    ctx.lineTo(x + 2, y - 4);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  }

  drawPlayer(g, time) {
    const ctx = this.ctx;
    const x = g.playerX;
    const y = PLAYER_Y;
    // invulnerability blink
    if (g.invulnTime > 0 && Math.floor(time * 12) % 2 === 0) ctx.globalAlpha = 0.35;
    // glow (bigger on nitro). TECHART §3 exempts the player car from the
    // Tier 2 glow cut, and at Tier 3 the enlarged nitro glow is the static
    // stand-in for the flame — so the player glow is drawn at every tier.
    {
      const gs = g.nitroActive ? 300 : 230;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.55;
      ctx.drawImage(this.glow.lime, x - gs / 2, y - gs / 2, gs, gs);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(g.tilt);
    const scale = g.nitroActive ? 1.04 : 1;
    ctx.scale(scale, scale);
    // body: tapered nose
    ctx.fillStyle = COLORS.lime;
    ctx.strokeStyle = '#07090f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -84);
    ctx.lineTo(38, -58);
    ctx.lineTo(48, 40);
    ctx.lineTo(44, 84);
    ctx.lineTo(-44, 84);
    ctx.lineTo(-48, 40);
    ctx.lineTo(-38, -58);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
    // centre stripe
    ctx.fillStyle = '#07090f';
    ctx.fillRect(-3, -80, 6, 150);
    // windshield
    ctx.fillStyle = '#0d1017';
    ctx.beginPath();
    ctx.moveTo(-32, -46); ctx.lineTo(32, -46);
    ctx.lineTo(28, -6); ctx.lineTo(-28, -6);
    ctx.closePath(); ctx.fill();
    // headlights
    ctx.fillStyle = COLORS.cyan;
    ctx.beginPath(); ctx.arc(-30, -70, 6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(30, -70, 6, 0, Math.PI * 2); ctx.fill();
    // brake lights
    if (g.braking) {
      ctx.fillStyle = COLORS.red;
      ctx.fillRect(-42, 70, 18, 10);
      ctx.fillRect(24, 70, 18, 10);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  drawParticles() {
    const ctx = this.ctx;
    for (const p of this.particles) {
      if (!p.alive) continue;
      const a = clamp(p.life / p.maxLife, 0, 1);
      if (p.ring) {
        ctx.globalAlpha = a;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size + (1 - a) * 46, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      }
    }
    ctx.globalAlpha = 1;
  }

  drawSpeedLines(g) {
    if (g.reducedMotion || g.tier >= 1) return;
    const eff = g.effectiveSpeed;
    const cap = g.currentCap;
    if (eff < cap * 0.6) return;
    const ctx = this.ctx;
    const n = Math.min(14, Math.floor(4 + (eff / cap) * 10));
    const alpha = 0.15 + 0.25 * (eff / (cap * 1.45));
    ctx.strokeStyle = 'rgba(0,188,255,' + alpha.toFixed(2) + ')';
    ctx.lineWidth = 2;
    for (let i = 0; i < n; i++) {
      const side = i % 2 === 0 ? 0 : 1;
      const fx = this.speedLineX[i];
      const x = side === 0 ? 8 + fx * 120 : W - 8 - fx * 120;
      const len = 40 + (eff / (cap * 1.45)) * 120;
      const y = ((i * 97 + g.scrollPx * 2.2) % (H + 160)) - 80;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + len);
      ctx.stroke();
    }
  }

  drawPopups() {
    const ctx = this.ctx;
    ctx.textAlign = 'center';
    ctx.font = '900 22px Orbitron, "Arial Black", sans-serif';
    for (const p of this.popups) {
      if (!p.alive) continue;
      ctx.globalAlpha = clamp(p.life, 0, 1);
      ctx.fillStyle = COLORS.lime;
      ctx.fillText(p.text, p.x, p.y);
    }
    ctx.globalAlpha = 1;
  }

  drawChevrons(g, time) {
    const ctx = this.ctx;
    const blink = Math.floor(time * 4) % 2 === 0 ? 1 : 0.35;
    ctx.globalAlpha = blink;
    for (const o of g.obstacles) {
      if (!o.alive || o.kind === 'pickup') continue;
      const y = this.obstacleScreenY(o, g);
      if (y >= -30 || y < -800) continue;
      const x = laneX(o.lane, o.dist, g.lap) + (o.xOff || 0);
      ctx.fillStyle = o.kind === 'barrier' ? COLORS.orange : o.kind === 'oil' ? COLORS.purple : COLORS.slow;
      ctx.beginPath();
      ctx.moveTo(x, 26);
      ctx.lineTo(x - 16, 4);
      ctx.lineTo(x + 16, 4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#07090f';
      ctx.font = '900 13px Orbitron, "Arial Black", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('!', x, 17);
    }
    ctx.globalAlpha = 1;
  }
}
