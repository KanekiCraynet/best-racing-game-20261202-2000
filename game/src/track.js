// Track layout + spawn director for NEON RUSH.
//
// Balance numbers win over every other spec (coordinator ruling):
// canvas 960x540, track 576px, 3 lanes x 192px, lap 12,000px, 3 laps.
// Curve keyframes are the TRACK-SPEC segment list scaled to a 12,000px lap
// (proportions kept, shifts scaled: +5m->+30px, -8m->-48px, +10m->+60px,
// chicane +/-4m->+/-24px, kink -4m->-24px, S12 -5m->-30px, eased back to 0
// at the lap line so the road never pops at the wrap).
import { mulberry32, clamp, smoothstep } from './util.js';

export const LAP_LEN = 12000;
export const TOTAL_LEN = LAP_LEN * 3;
export const TRACK_HALF = 288; // half of 576px track
export const LANE_W = 192;
export const ROAD_CENTER = 480;

// [distance into lap, lateral shift px] — shift eases in/out via smoothstep.
const CURVE_KEYS = [
  [0, 0], [1500, 0], [2500, 30], [3250, 0], [4500, -48], [5500, 0],
  [6000, 24], [6500, -24], [7250, 0], [8000, 60], [9000, 0],
  [9750, -24], [11000, 0], [11500, -30], [12000, 0],
];

const LAP_CURVE_FACTOR = [0, 0.6, 1.0]; // lap 1 straight, lap 2 x0.6, lap 3 full

/** Lateral road-centre offset (px) at an absolute track distance. */
export function roadOffsetAt(distancePx, lap) {
  const inLap = ((distancePx % LAP_LEN) + LAP_LEN) % LAP_LEN;
  const factor = LAP_CURVE_FACTOR[clamp(lap - 1, 0, 2)];
  if (factor === 0) return 0;
  for (let i = 0; i < CURVE_KEYS.length - 1; i++) {
    const d0 = CURVE_KEYS[i][0];
    const d1 = CURVE_KEYS[i + 1][0];
    if (inLap >= d0 && inLap <= d1) {
      const t = smoothstep(d0, d1, inLap);
      return (CURVE_KEYS[i][1] + (CURVE_KEYS[i + 1][1] - CURVE_KEYS[i][1]) * t) * factor;
    }
  }
  return 0;
}

/** Screen x of a lane centre at a given track distance. */
export function laneX(lane, distancePx, lap) {
  return ROAD_CENTER + roadOffsetAt(distancePx, lap) + (lane - 1) * LANE_W;
}

// ---------------------------------------------------------------------------
// Spawn director: scripted opening 10s (BALANCE §1) then a seeded grammar.
// Fairness rules enforced here, not hoped for:
//  - never all 3 lanes blocked in any 600px window (events leave >=1 free lane)
//  - max 2 obstacles on screen at once (oil + pickup excluded from the count)
//  - pickup never within 300px of an obstacle event
//  - no barrier pair before 6s; nothing in the last 2400px before the finish
//  - no events within 1200px after any lap line
// ---------------------------------------------------------------------------

export class SpawnDirector {
  constructor(seed) {
    this.rng = mulberry32(seed >>> 0 || 1);
    this.reset();
  }

  reset() {
    this.scriptedStep = 0;
    this.nextEventDist = 7000; // procedural pacing starts after the scripted opening
    this.nextPickupDist = 5200;
    this.barrierPairsLap1 = 0;
    this.lastFreeLane = 1;
    this.pending = null; // decided-but-unspawned procedural event (see due())
  }

  /** Distance pacing (px between events) per lap. */
  pacing(lap) {
    if (lap === 1) return 1400;
    if (lap === 2) return 1100;
    return 850;
  }

  minGap(lap) {
    if (lap === 1) return 700;
    if (lap === 2) return 600;
    return 500;
  }

  /** Pick a free lane that is not `blocked` and (when possible) differs from the
   *  previous event's free lane so consecutive rows share a way through. */
  pickFreeLane(blocked) {
    const free = [0, 1, 2].filter((l) => blocked.indexOf(l) === -1);
    if (free.length === 0) return 1;
    const notLast = free.filter((l) => l !== this.lastFreeLane);
    const lane = (notLast.length > 0 ? notLast : free)[Math.floor(this.rng() * (notLast.length > 0 ? notLast.length : free.length))];
    this.lastFreeLane = lane;
    return lane;
  }

  /** Emit events due at this distance. Returns an array of event descriptors
   *  (reused scratch array — caller must consume immediately).
   *  `active` is the caller's live obstacle pool (objects with
   *  {alive, kind, lane, dist}); oil + pickup never block a lane and are
   *  ignored here. Fairness (BALANCE §3 rules 1-2) is enforced with two
   *  gates, both deliberately conservative because slow cars MOVE:
   *  a slow car ahead of the player advances at 60-70% of scroll, so it
   *  drifts INTO a barrier pair's 600px window after the pair spawns, and
   *  25% of slow cars change lanes — into the pair's free lane (that is
   *  exactly the lap-2 crash in balance-test races 1-2: the slow car was
   *  in a barrier lane at spawn time, signalled, and moved into the free
   *  lane). A spawn-time lane check cannot see that coming, so:
   *   - a barrier pair spawns only when no slow car is still in play
   *     ahead of the player or visible on screen (a slow car alongside
   *     the player is still visible at the bottom edge while the pair
   *     enters at the top — 3 on screen — so the gate waits until the
   *     slow car has fully exited, dist < D-194) and no barrier pair
   *     is ahead of the player;
   *   - a slow car spawns only when < 2 blocking obstacles are on
   *     screen AND no barrier pair is ahead of the player (never into
   *     the pair's free lane, and a later lane change cannot close it).
   *  A slow car fully behind the player (off-screen below) does not gate
   *  a barrier pair: it falls behind in track distance (player scroll
   *  outruns it), so it can never catch a barrier row ahead while that
   *  row is still alive. A gated event is DELAYED, never dropped: its kind is decided once (see `pending`
   *  below) and it spawns as soon as the road clears, so event density
   *  per lap is preserved. */
  due(distancePx, raceTime, lap, playerLane, active, nitroActive, out) {
    out.length = 0;
    // Blocking obstacles that can still matter to a future spawn.
    // onScreenCount: y-span intersects [0, 540] — centre y in (-84, 624)
    // for a slow car (168 tall) <=> dist in [D-194, D+514], and (-26, 566)
    // for a barrier (52 tall) <=> dist in [D-136, D+456].
    // slowInPlay: any slow car ahead of the player or still visible
    // (dist >= D-194); one fully behind that has exited the screen
    // bottom can never catch a row spawned ahead.
    let onScreenCount = 0;
    let slowInPlay = false;
    let barrierAhead = false;
    for (let i = 0; i < active.length; i++) {
      const o = active[i];
      if (!o.alive || (o.kind !== 'slow' && o.kind !== 'barrier')) continue;
      if (o.kind === 'slow') {
        if (o.dist >= distancePx - 194) slowInPlay = true;
        if (o.dist >= distancePx - 194 && o.dist <= distancePx + 514) onScreenCount++;
      } else {
        if (o.dist >= distancePx - 136 && o.dist <= distancePx + 456) onScreenCount++;
      }
      if (o.kind === 'barrier' && o.dist >= distancePx) barrierAhead = true;
    }

    // --- scripted opening (BALANCE §1): slow car ~3s, nitro ~5s, barriers ~7.5s, slow car ~9.5s
    // One step per call: a step emitted this frame is not yet in the
    // caller's `active` snapshot, so the next step must wait for the
    // next frame, where the fairness gate below can see it.
    const script = [
      { t: 3.0, kind: 'slow', lane: 1 },
      { t: 5.0, kind: 'pickup', lane: -1 }, // -1 = player's current lane
      { t: 7.5, kind: 'barrier', lane: -2 }, // -2 = pair, free lane seeded
      { t: 9.5, kind: 'slow', lane: -1 },
    ];
    if (this.scriptedStep < script.length && raceTime >= script[this.scriptedStep].t) {
      const s = script[this.scriptedStep];
      // Fairness gates: defer the step (no RNG consumed, step not
      // advanced) until the road ahead is clear.
      if (s.kind === 'barrier' && (slowInPlay || barrierAhead)) return out;
      if (s.kind === 'slow' && barrierAhead) return out;
      this.scriptedStep++;
      // Barriers spawn further out than other events: chevron window is
      // (spawnDist - 460) px of travel, so 880 px gives (880-460)/820
      // = 0.51s at the lap-3 cap — the BALANCE §3 0.5s chevron contract
      // (650 px only gave ~0.23s). Other kinds keep 650 px.
      const spawnDist = distancePx + (s.kind === 'barrier' ? 880 : 650);
      if (s.kind === 'pickup') out.push({ kind: 'pickup', lane: playerLane, dist: spawnDist });
      else if (s.kind === 'barrier') {
        const free = Math.floor(this.rng() * 3);
        this.lastFreeLane = free;
        for (let l = 0; l < 3; l++) if (l !== free) out.push({ kind: 'barrier', lane: l, dist: spawnDist });
      } else out.push({ kind: s.kind, lane: s.lane === -1 ? playerLane : s.lane, dist: spawnDist }); // -1 = player's current lane (same as pickup)
      return out;
    }

    // --- no spawns in the final 2400px sprint or right after a lap line
    const inLap = distancePx % LAP_LEN;
    if (distancePx > TOTAL_LEN - 2400) { this.pending = null; return out; }
    if (inLap < 1200 && distancePx > 100) return out;
    // --- no new static spawns while nitro is active (BALANCE §2)
    if (nitroActive) return out;

    // --- procedural pacing: decide the kind ONCE per slot, then hold it
    // in `pending` until the fairness gates pass. Re-rolling every frame
    // while waiting would make the spawn pattern depend on frame rate
    // (RNG calls per slot would vary with how many frames the gate held),
    // breaking ?seed=N determinism (BALANCE §3 rule 5) — so the roll
    // happens exactly once, at decision time, and a gated event costs
    // zero RNG while it waits.
    if (!this.pending && distancePx >= this.nextEventDist) {
      const gap = this.pacing(lap) * (0.85 + this.rng() * 0.3);
      this.nextEventDist = distancePx + Math.max(gap, this.minGap(lap));
      const roll = this.rng();
      let kind;
      if (lap === 1) kind = roll < 0.6 ? 'slow' : roll < 0.85 ? 'barrier' : 'oil';
      else if (lap === 2) kind = roll < 0.4 ? 'slow' : roll < 0.8 ? 'barrier' : 'oil';
      else kind = roll < 0.35 ? 'slow' : roll < 0.8 ? 'barrier' : 'oil';
      if (kind === 'barrier' && lap === 1) {
        if (this.barrierPairsLap1 >= 1) kind = 'slow'; // lap 1: scripted pair + 1 more, max
        else this.barrierPairsLap1++;
      }
      this.pending = { kind };
    }
    if (this.pending) {
      const kind = this.pending.kind;
      // Fairness gates (BALANCE §3 rules 1-2). A barrier pair adds 2
      // blocking obstacles at once, so it needs no slow car and no
      // barrier pair ahead of the player; a slow car adds 1, so it needs
      // < 2 blocking obstacles on screen and no barrier pair ahead.
      // Oil blocks no lane, so it only waits on the max-2 cap.
      if (kind === 'barrier' && (slowInPlay || barrierAhead)) return out;
      if (kind === 'slow' && (onScreenCount >= 2 || barrierAhead)) return out;
      if (kind === 'oil' && onScreenCount >= 2) return out;
      // Gates pass: emit. Keep the next decision at least minGap after
      // this emission, so a long deferral cannot bunch two events.
      this.nextEventDist = Math.max(this.nextEventDist, distancePx + this.minGap(lap));
      this.pending = null;
      // Barriers spawn 880 px out (chevron 0.5s at lap-3 cap, BALANCE §3);
      // other kinds keep 650 px.
      const spawnDist = distancePx + (kind === 'barrier' ? 880 : 650);
      if (kind === 'barrier') {
        const free = this.pickFreeLane([]);
        for (let l = 0; l < 3; l++) if (l !== free) out.push({ kind: 'barrier', lane: l, dist: spawnDist });
      } else if (kind === 'oil') {
        out.push({ kind: 'oil', lane: Math.floor(this.rng() * 3), dist: spawnDist });
      } else {
        out.push({ kind: 'slow', lane: Math.floor(this.rng() * 3), dist: spawnDist });
      }
      return out;
    }

    // --- nitro pickups: ~1 per 3000px, never within 300px of an event
    if (distancePx >= this.nextPickupDist) {
      this.nextPickupDist = distancePx + 3000 * (0.9 + this.rng() * 0.2);
      if (Math.abs(this.nextEventDist - distancePx) > 300) {
        out.push({ kind: 'pickup', lane: Math.floor(this.rng() * 3), dist: distancePx + 650 });
      }
    }
    return out;
  }
}
