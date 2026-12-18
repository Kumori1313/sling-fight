import { Action } from './types.ts';

export const bindingNames = {
  forward: 'Move forward', backward: 'Move backward', left: 'Move left', right: 'Move right',
  lookLeft: 'Look left', lookRight: 'Look right', lookUp: 'Look up', lookDown: 'Look down',
  jump: 'Jump / launch from perch', swing: 'Web swing', zip: 'Zip to a surface', dodge: 'Dodge / air dash',
  damage: 'Damage', pull: 'Web Pull', web: 'Web Shooter', lock: 'Target lock',
  lockLeft: 'Switch target left', lockRight: 'Switch target right', score: 'Scoreboard',
  pause: 'Pause / resume', capture: 'Retry mouse capture',
} as const;

export type BindingName = keyof typeof bindingNames;
export type BindingDevice = 'keyboard' | 'controller';
type Binding = { keyboard: string[]; controller: number | null };
type Bindings = Record<BindingName, Binding>;

const defaults: Bindings = {
  forward: { keyboard: ['KeyW'], controller: null }, backward: { keyboard: ['KeyS'], controller: null },
  left: { keyboard: ['KeyA'], controller: null }, right: { keyboard: ['KeyD'], controller: null },
  lookLeft: { keyboard: ['ArrowLeft'], controller: null }, lookRight: { keyboard: ['ArrowRight'], controller: null },
  lookUp: { keyboard: ['ArrowUp'], controller: null }, lookDown: { keyboard: ['ArrowDown'], controller: null },
  jump: { keyboard: ['Space'], controller: 0 }, swing: { keyboard: ['Space'], controller: 7 },
  zip: { keyboard: ['KeyR'], controller: 4 }, dodge: { keyboard: ['ShiftLeft', 'ShiftRight'], controller: 1 },
  damage: { keyboard: ['Mouse0'], controller: 2 }, pull: { keyboard: ['Mouse2'], controller: 3 },
  web: { keyboard: ['KeyQ'], controller: 5 }, lock: { keyboard: ['KeyT'], controller: 11 },
  lockLeft: { keyboard: ['KeyZ'], controller: null }, lockRight: { keyboard: ['KeyX'], controller: null },
  score: { keyboard: ['Tab'], controller: 8 }, pause: { keyboard: ['Escape'], controller: 9 },
  capture: { keyboard: ['KeyP'], controller: null },
};

export const bindingKeys = Object.keys(bindingNames) as BindingName[];
export const actionBindings = {
  jump: Action.jump, zip: Action.zip, dodge: Action.dodge, web: Action.web, lock: Action.lock,
  lockLeft: Action.lockLeft, lockRight: Action.lockRight,
} as const;

export class BindingsStore {
  private readonly key = 'sling-fight.bindings-v2';
  private values: Bindings = structuredClone(defaults);

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(this.key) ?? 'null') as Partial<Bindings> | null;
      for (const name of bindingKeys) {
        const entry = saved?.[name];
        if (!entry || !Array.isArray(entry.keyboard) || entry.keyboard.length > 2
          || !entry.keyboard.every(code => typeof code === 'string' && /^[A-Za-z][A-Za-z0-9]{0,23}$/.test(code))
          || entry.controller !== null && (!Number.isInteger(entry.controller) || entry.controller < 0 || entry.controller > 15)) continue;
        this.values[name] = entry;
      }
    } catch { /* Keep defaults when preferences are unavailable. */ }
  }

  isBound(code: string) { return bindingKeys.some(name => this.keyboard(name, code)); }
  keys(name: BindingName) { return this.values[name].keyboard; }
  keyboard(name: BindingName, code: string) { return this.keys(name).includes(code); }
  mask(name: BindingName) {
    const index = this.values[name].controller;
    return index === null ? 0 : 1 << index;
  }

  assign(name: BindingName, device: BindingDevice, input: string | number) {
    const old = this.values[name];
    if (device === 'keyboard' && typeof input === 'string') {
      for (const other of bindingKeys) {
        if (other !== name && this.keyboard(other, input)
          && !((name === 'jump' || name === 'swing') && (other === 'jump' || other === 'swing'))) {
          this.values[other].keyboard = old.keyboard.filter(code => code !== input);
        }
      }
      old.keyboard = [input];
    } else if (device === 'controller' && typeof input === 'number') {
      for (const other of bindingKeys) {
        if (other !== name && this.values[other].controller === input) this.values[other].controller = old.controller;
      }
      old.controller = input;
    }
    this.save();
  }

  reset() { this.values = structuredClone(defaults); this.save(); }

  text(name: BindingName, device: BindingDevice) {
    if (device === 'keyboard') return this.keys(name).map(keyLabel).join(' / ') || 'Unbound';
    const index = this.values[name].controller;
    return index === null ? 'Unbound' : (['A / Cross', 'B / Circle', 'X / Square', 'Y / Triangle', 'LB / L1', 'RB / R1',
      'LT / L2', 'RT / R2', 'View / Create', 'Menu / Options', 'L3', 'R3', 'D-pad Up', 'D-pad Down', 'D-pad Left', 'D-pad Right'][index] ?? 'Unbound');
  }

  private save() {
    try { localStorage.setItem(this.key, JSON.stringify(this.values)); } catch { /* Keep session bindings. */ }
  }
}

function keyLabel(code: string) {
  const labels: Record<string, string> = { Mouse0: 'Left click', Mouse1: 'Middle click', Mouse2: 'Right click',
    ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', Escape: 'Esc' };
  return labels[code] ?? code.replace(/^(Key|Digit)/, '').replace('Arrow', 'Arrow ');
}
