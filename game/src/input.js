// Input for NEON RUSH: keyboard (global shortcuts, A11Y F03 — bound on
// window so they work whatever has focus) + touch buttons + canvas tap zones.
// Exposes live control state; game actions go through the handlers object.
export class Input {
  constructor(handlers) {
    this.h = handlers;
    this.steer = 0; // -1 left, +1 right (continuous while held)
    this.braking = false;
    this.nitroHeld = false;
    this.leftHeld = false;
    this.rightHeld = false;
    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  onKeyDown(e) {
    const c = e.code;
    if (c === 'ArrowLeft' || c === 'ArrowRight' || c === 'ArrowDown' || c === 'ArrowUp' || c === 'Space') {
      e.preventDefault();
    }
    if (e.repeat) {
      // Holding a steer key keeps steering (state already set); ignore repeats for actions.
      if (c === 'ArrowLeft' || c === 'KeyA') this.leftHeld = true;
      if (c === 'ArrowRight' || c === 'KeyD') this.rightHeld = true;
      this.updateSteer();
      return;
    }
    switch (c) {
      case 'ArrowLeft': case 'KeyA':
        this.leftHeld = true; this.updateSteer(); this.h.onAnyInput(); break;
      case 'ArrowRight': case 'KeyD':
        this.rightHeld = true; this.updateSteer(); this.h.onAnyInput(); break;
      case 'ArrowDown': case 'KeyS':
        this.braking = true; this.h.onAnyInput(); break;
      case 'Space':
        this.nitroHeld = true; this.h.onSpace(); break;
      case 'Enter':
        this.h.onConfirm(); break;
      case 'KeyR':
        this.h.onRestartKey(); break;
      case 'KeyP':
        this.h.onPauseKey(); break;
      case 'KeyM':
        this.h.onMuteKey(); break;
      default: break;
    }
  }

  onKeyUp(e) {
    const c = e.code;
    switch (c) {
      case 'ArrowLeft': case 'KeyA': this.leftHeld = false; this.updateSteer(); break;
      case 'ArrowRight': case 'KeyD': this.rightHeld = false; this.updateSteer(); break;
      case 'ArrowDown': case 'KeyS': this.braking = false; break;
      case 'Space': this.nitroHeld = false; break;
      default: break;
    }
  }

  updateSteer() {
    this.steer = (this.rightHeld ? 1 : 0) - (this.leftHeld ? 1 : 0);
  }

  /** Bind an on-screen hold button (touch + mouse) to a steer direction or nitro. */
  bindHoldButton(el, kind) {
    const down = (e) => {
      e.preventDefault();
      if (kind === 'left') { this.leftHeld = true; }
      else if (kind === 'right') { this.rightHeld = true; }
      else if (kind === 'nitro') { this.nitroHeld = true; }
      this.updateSteer();
      this.h.onAnyInput();
    };
    const up = (e) => {
      e.preventDefault();
      if (kind === 'left') this.leftHeld = false;
      else if (kind === 'right') this.rightHeld = false;
      else if (kind === 'nitro') this.nitroHeld = false;
      this.updateSteer();
    };
    el.addEventListener('touchstart', down, { passive: false });
    el.addEventListener('touchend', up, { passive: false });
    el.addEventListener('touchcancel', up, { passive: false });
    el.addEventListener('mousedown', down);
    el.addEventListener('mouseup', up);
    el.addEventListener('mouseleave', up);
    // Click = single short nudge (covers CDP tap dispatch that only fires click).
    el.addEventListener('click', (e) => {
      e.preventDefault();
      if (kind === 'left' || kind === 'right') {
        this.nudge(kind === 'left' ? -1 : 1);
      } else if (kind === 'nitro') {
        this.nitroHeld = true;
        setTimeout(() => { this.nitroHeld = false; }, 350);
      }
    });
  }

  /** A 160ms steering pulse (used by click/tap on a steer button). */
  nudge(dir) {
    if (dir < 0) this.leftHeld = true; else this.rightHeld = true;
    this.updateSteer();
    this.h.onAnyInput();
    setTimeout(() => {
      if (dir < 0) this.leftHeld = false; else this.rightHeld = false;
      this.updateSteer();
    }, 160);
  }

  /** Canvas tap zones: left half = steer left, right half = steer right. */
  bindCanvasTap(canvas) {
    canvas.addEventListener('touchstart', (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const t = e.touches[0];
      const x = (t.clientX - rect.left) / rect.width;
      this.nudge(x < 0.5 ? -1 : 1);
    }, { passive: false });
    canvas.addEventListener('mousedown', (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      this.nudge(x < 0.5 ? -1 : 1);
    });
  }
}
