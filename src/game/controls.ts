import { type PadInput } from './gamepad.ts';
import { followAngles } from './camera.ts';
import { Action, clamp, type Command, type Vec } from './types.ts';

import { actionBindings, type BindingName, type BindingsStore } from './bindings.ts';
import { DOUBLE_TAP_MS, HOLD_MS } from './combat.ts';

type Gesture = { kind: 'tap' | 'hold'; start: number; at: number };

class TapHold {
  private started?: number;
  private pending: Gesture[] = [];

  down(now: number) { this.started ??= now; }

  up(now: number) {
    if (this.started === undefined) return;
    const kind = now - this.started >= HOLD_MS ? 'hold' : 'tap';
    this.pending.push({ kind, start: this.started, at: now });
    this.started = undefined;
  }

  take(now: number) {
    if (this.started !== undefined && now - this.started >= HOLD_MS) this.up(this.started + HOLD_MS);
    const gestures = this.pending;
    this.pending = [];
    return gestures;
  }

  finishEarlyAfter(firstTap: number) {
    if (this.started === undefined || this.started < firstTap || this.started - firstTap > DOUBLE_TAP_MS) return false;
    this.started = undefined;
    return true;
  }

  clear() { this.started = undefined; this.pending = []; }
}

type MouseMode = 'idle' | 'requesting' | 'locked' | 'free';

export class Controls {
  yaw = Math.PI;
  pitch = 0.09;
  private readonly keys = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly damage = new TapHold();
  private readonly pull = new TapHold();
  private readonly padDamage = new TapHold();
  private readonly padPull = new TapHold();
  private lastPullTap = -Infinity;
  private seq = 0;
  private mode: MouseMode = 'idle';
  private requestTimeout?: ReturnType<typeof setTimeout>;
  private pointer?: { x: number; y: number };
  private edge = 0;
  private following = false;
  private lastInput: 'pointer' | 'controller' = 'pointer';
  private readonly listeners = new AbortController();

  constructor(readonly canvas: HTMLCanvasElement, private readonly bindings: BindingsStore) {
    const { signal } = this.listeners;
    canvas.addEventListener('click', () => { if (this.mode === 'idle') this.capture(); }, { signal });
    canvas.addEventListener('contextmenu', event => event.preventDefault(), { signal });
    canvas.addEventListener('pointerleave', () => {
      this.pointer = undefined;
      this.edge = 0;
    }, { signal });
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement === canvas) {
        if (this.mode === 'idle') document.exitPointerLock();
        else {
          clearTimeout(this.requestTimeout);
          this.reset();
          this.setMode('locked');
        }
      } else if (this.mode === 'locked') {
        this.useFreeLook();
      }
    }, { signal });
    document.addEventListener('pointerlockerror', () => {
      // Promise-based implementations report the reason in capture().
      if (this.mode === 'requesting') this.useFreeLook();
    }, { signal });
    window.addEventListener('blur', () => this.reset(), { signal });
    window.addEventListener('keydown', event => {
      if (this.mode === 'idle') return;
      if (this.bindings.keyboard('capture', event.code) && this.mode === 'free' && !event.repeat) {
        this.capture();
        return;
      }
      if (this.bindings.isBound(event.code)) event.preventDefault();
      this.keys.add(event.code);
      this.lastInput = 'pointer';
      if (!event.repeat) this.beginInput(event.code, event.timeStamp);
    }, { signal });
    window.addEventListener('keyup', event => this.endInput(event.code, event.timeStamp), { signal });
    document.addEventListener('mousemove', event => {
      if (this.mode === 'locked') {
        this.look(event.movementX, event.movementY);
        if (event.movementX || event.movementY) this.lastInput = 'pointer';
      } else if (this.mode === 'free' && event.target === canvas) {
        const { clientX: x, clientY: y } = event;
        if (this.pointer) this.look(x - this.pointer.x, y - this.pointer.y);
        this.pointer = { x, y };
        this.lastInput = 'pointer';
        const bounds = canvas.getBoundingClientRect();
        const margin = 22;
        const nearestEdge = x - bounds.left < margin ? (x - bounds.left) / margin - 1
          : bounds.right - x < margin ? 1 - (bounds.right - x) / margin : 0;
        this.edge = clamp(nearestEdge, -1, 1);
      } else {
        this.pointer = undefined;
        this.edge = 0;
      }
    }, { signal });
    document.addEventListener('mousedown', event => {
      if (this.mode !== 'locked' && !(this.mode === 'free' && event.target === canvas)) return;
      this.lastInput = 'pointer';
      const code = 'Mouse' + event.button;
      if (this.mode === 'free' && this.bindings.keyboard('capture', code)) {
        this.capture();
        return;
      }
      this.keys.add(code);
      this.beginInput(code, event.timeStamp);
    }, { signal });
    window.addEventListener('mouseup', event => this.endInput('Mouse' + event.button, event.timeStamp), { signal });
  }

  get hint() {
    if (this.lastInput === 'controller') return '';
    if (this.mode === 'free') return 'Move the mouse to aim. ' + this.bindings.text('capture', 'keyboard') + ' retries capture.';
    if (this.mode === 'idle') return 'Click the arena to capture the mouse.';
    return '';
  }

  get showScore() { return this.bindings.keys('score').some(code => this.keys.has(code)); }

  capture() {
    if (this.mode === 'locked' || this.mode === 'requesting') return;
    this.canvas.focus({ preventScroll: true });
    this.lastInput = 'pointer';
    this.setMode('requesting');
    // Some embedded browsers leave pointer lock pending without a result.
    this.requestTimeout = setTimeout(() => {
      if (this.mode === 'requesting') this.useFreeLook();
    }, 700);
    try {
      if (typeof this.canvas.requestPointerLock !== 'function') this.useFreeLook();
      else void this.canvas.requestPointerLock()?.catch(error => this.captureFailed(error));
    } catch (error) {
      this.captureFailed(error);
    }
  }

  suspend() {
    clearTimeout(this.requestTimeout);
    this.setMode('idle');
    this.following = false;
    this.reset();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  private captureFailed(error: unknown) {
    if (import.meta.env.DEV) console.debug('Mouse capture unavailable', error instanceof Error ? error.message : String(error));
    if (this.mode === 'requesting') this.useFreeLook();
  }

  private setMode(mode: MouseMode) {
    this.mode = mode;
    this.canvas.dataset.mouse = mode;
  }

  private useFreeLook() {
    clearTimeout(this.requestTimeout);
    this.reset();
    this.setMode('free');
  }

  private look(x: number, y: number) {
    if (this.following) return;
    this.yaw = (this.yaw - x * 0.0026) % (2 * Math.PI);
    this.pitch = clamp(this.pitch - y * 0.0023, -1.36, 1.36);
  }

  private beginInput(code: string, now: number) {
    this.pressed.add(code);
    if (this.bindings.keyboard('damage', code)) this.damage.down(now);
    if (this.bindings.keyboard('pull', code)) this.pull.down(now);
  }

  private endInput(code: string, now: number) {
    this.keys.delete(code);
    if (this.bindings.keyboard('damage', code)) this.damage.up(now);
    if (this.bindings.keyboard('pull', code)) this.pull.up(now);
  }

  private reset() {
    this.keys.clear();
    this.pressed.clear();
    this.damage.clear();
    this.pull.clear();
    this.padDamage.clear();
    this.padPull.clear();
    this.lastPullTap = -Infinity;
    this.pointer = undefined;
    this.edge = 0;
  }

  sample(dt: number, pad?: PadInput, lockedTarget?: { offset: Vec; wrapped: boolean }, followLock = false): Command {
    const keyDown = (name: BindingName) => this.bindings.keys(name).some(code => this.keys.has(code));
    const padDown = (name: BindingName) => !!((pad?.held ?? 0) & this.bindings.mask(name));
    const down = (name: BindingName) => Number(keyDown(name) || padDown(name));
    const edge = (name: BindingName) => this.bindings.keys(name).some(code => this.pressed.has(code))
      || !!((pad?.pressed ?? 0) & this.bindings.mask(name));
    if (edge('capture') && this.mode !== 'locked') this.capture();
    let actions = pad?.actions ?? 0;
    for (const [name, action] of Object.entries(actionBindings)) if (edge(name as BindingName)) actions |= action;
    const now = performance.now();
    const padEdge = (name: BindingName) => !!((pad?.pressed ?? 0) & this.bindings.mask(name));
    if (padEdge('damage')) this.padDamage.down(now);
    if (padEdge('pull')) this.padPull.down(now);
    if (!padDown('damage')) this.padDamage.up(now);
    if (!padDown('pull')) this.padPull.up(now);
    for (const damage of [...this.damage.take(now), ...this.padDamage.take(now)]) {
      actions |= damage.kind === 'hold' ? Action.launch : Action.strike;
    }
    const pulls = [...this.pull.take(now), ...this.padPull.take(now)].sort((a, b) => a.at - b.at);
    for (const pull of pulls) {
      const double = pull.start >= this.lastPullTap && pull.start - this.lastPullTap <= DOUBLE_TAP_MS;
      if (pull.kind === 'hold' && !(double && lockedTarget?.wrapped)) {
        actions |= Action.yank;
        this.lastPullTap = -Infinity;
      } else {
        actions |= double ? Action.slam : Action.pull;
        this.lastPullTap = double ? -Infinity : pull.at;
      }
    }
    if (lockedTarget?.wrapped && (this.pull.finishEarlyAfter(this.lastPullTap) || this.padPull.finishEarlyAfter(this.lastPullTap))) {
      actions |= Action.slam;
      this.lastPullTap = -Infinity;
    }
    this.pressed.clear();
    if (pad && (pad.held || pad.x || pad.z || pad.lookX || pad.lookY)) this.lastInput = 'controller';
    const locked = !!lockedTarget && !(actions & Action.lock);
    if (!locked) actions &= ~(Action.lockLeft | Action.lockRight);
    this.following = locked && followLock;
    if (lockedTarget && this.following) {
      const angles = followAngles(this.yaw, this.pitch, lockedTarget.offset, dt);
      this.yaw = angles.yaw;
      this.pitch = angles.pitch;
    } else {
      if (this.lastInput === 'pointer' && this.mode === 'free' && this.edge) this.look(this.edge * 840 * dt, 0);
      const keyLookX = down('lookRight') - down('lookLeft');
      const keyLookY = down('lookDown') - down('lookUp');
      const lookPad = locked && pad?.holdingFlick ? undefined : pad;
      this.look((keyLookX * 940 + (lookPad?.lookX ?? 0) * 1350) * dt,
        (keyLookY * 775 + (lookPad?.lookY ?? 0) * 1050) * dt);
    }
    return {
      seq: ++this.seq,
      x: clamp(down('right') - down('left') + (pad?.x ?? 0), -1, 1),
      z: clamp(down('forward') - down('backward') + (pad?.z ?? 0), -1, 1),
      yaw: this.yaw, pitch: this.pitch, swing: !!down('swing'),
      swingAirOnly: !padDown('swing') && this.bindings.keys('swing').some(code => this.keys.has(code) && this.bindings.keyboard('jump', code))
        && !this.bindings.keys('swing').some(code => this.keys.has(code) && !this.bindings.keyboard('jump', code)),
      jumpHeld: !!down('jump'), dashHeld: !!down('dodge'), webHeld: !!down('web'),
      actions,
    };
  }

  dispose() {
    this.listeners.abort();
    this.suspend();
  }
}
