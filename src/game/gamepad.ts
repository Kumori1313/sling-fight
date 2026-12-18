import { Action } from './types.ts';

// Indices from the Gamepad API's standard mapping.
export const PadButton = {
  accept: 1 << 0, back: 1 << 1, up: 1 << 12, down: 1 << 13,
  left: 1 << 14, right: 1 << 15,
} as const;

export type PadInput = {
  held: number;
  pressed: number;
  navigation: number;
  x: number;
  z: number;
  lookX: number;
  lookY: number;
  holdingFlick: boolean;
  actions: number;
};

function stick(x = 0, y = 0) {
  const deadzone = 0.18;
  const length = Math.hypot(x, y);
  if (length <= deadzone) return [0, 0];
  const scaled = (Math.min(length, 1) - deadzone) / (1 - deadzone) / length;
  return [x * scaled, y * scaled];
}

export class GamepadControls {
  private index = -1;
  private held = 0;
  private navigation = 0;
  private flick: 'idle' | 'ready' | 'held' = 'idle';
  private available = typeof navigator.getGamepads === 'function';

  read(): PadInput | undefined {
    if (!this.available || document.hidden) {
      this.clear();
      return;
    }
    let gamepad: Gamepad | undefined;
    try {
      const devices = Array.from(navigator.getGamepads());
      const standard = devices.filter((pad): pad is Gamepad => !!pad?.connected && pad.mapping === 'standard');
      gamepad = standard.find(pad => pad.index === this.index) ?? standard[0];
    } catch {
      // A browser container can disable access to the Gamepad API.
      this.available = false;
    }
    if (!gamepad) {
      this.clear();
      return;
    }
    if (this.index !== gamepad.index) this.clear();
    this.index = gamepad.index;
    const held = gamepad.buttons.reduce((mask, button, index) =>
      index < 16 && (button.pressed || button.value > 0.35) ? mask | (1 << index) : mask, 0);
    const pressed = held & ~this.held;
    this.held = held;
    const [x, z] = stick(gamepad.axes[0], -(gamepad.axes[1] ?? 0));
    const [lookX, lookY] = stick(gamepad.axes[2], gamepad.axes[3]);
    const direction = held & (PadButton.up | PadButton.down | PadButton.left | PadButton.right)
      || (z > 0.55 ? PadButton.up : z < -0.55 ? PadButton.down
        : x < -0.55 ? PadButton.left : x > 0.55 ? PadButton.right : 0);
    const navigation = direction & ~this.navigation;
    this.navigation = direction;
    let actions = 0;
    const lookStrength = Math.hypot(lookX, lookY);
    if (lookStrength < 0.25) this.flick = 'ready';
    else if (this.flick === 'ready' && lookStrength >= 0.7) {
      this.flick = 'idle';
      if (Math.abs(lookX) >= 0.65 && Math.abs(lookX) > Math.abs(lookY) * 1.2) {
        this.flick = 'held';
        actions |= lookX < 0 ? Action.lockLeft : Action.lockRight;
      }
    }
    return { held, pressed, navigation, x, z, lookX, lookY, actions, holdingFlick: this.flick === 'held' };
  }

  private clear() {
    this.index = -1;
    this.held = 0;
    this.navigation = 0;
    this.flick = 'idle';
  }
}
