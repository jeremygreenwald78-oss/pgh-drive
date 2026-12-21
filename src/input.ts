import type { Controls } from './vehicle/car';

/** Keyboard + gamepad. Steer convention: +1 = left (Rapier), so right key = -1. Touch controls arrive in v1. */
export class Input {
  private keys = new Set<string>();
  private pressed = new Set<string>();
  private steerAxis = 0;

  constructor() {
    addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  /** True once per key press. */
  hit(code: string): boolean {
    const h = this.pressed.has(code);
    this.pressed.delete(code);
    return h;
  }

  read(dt: number): Controls {
    const k = this.keys;
    let throttle = k.has('KeyW') || k.has('ArrowUp') ? 1 : 0;
    let brake = k.has('KeyS') || k.has('ArrowDown') ? 1 : 0;
    const left = k.has('KeyA') || k.has('ArrowLeft'), right = k.has('KeyD') || k.has('ArrowRight');
    let handbrake = k.has('Space');
    // keyboard steering ramps so taps are gentle
    const want = (left ? 1 : 0) - (right ? 1 : 0);
    const rate = want === 0 ? 6 : Math.sign(want) !== Math.sign(this.steerAxis) ? 8 : 3.2;
    this.steerAxis += Math.max(-rate * dt, Math.min(rate * dt, want - this.steerAxis));
    let steer = this.steerAxis;
    const pad = navigator.getGamepads?.().find((p) => p && p.connected);
    if (pad) {
      const ax = pad.axes[0] ?? 0;
      if (Math.abs(ax) > 0.08) steer = -ax;
      throttle = Math.max(throttle, pad.buttons[7]?.value ?? 0);
      brake = Math.max(brake, pad.buttons[6]?.value ?? 0);
      handbrake = handbrake || !!pad.buttons[0]?.pressed;
    }
    return { throttle, brake, steer, handbrake };
  }
}
