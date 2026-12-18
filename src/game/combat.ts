import { Action, delta, dot, magnitude, scale, type Attack, type Fighter, type Vec } from './types.ts';

export const ATTACKS = {
  strike: { windup: 7, reach: 12, range: 4.5, damage: 7 },
  launch: { windup: 7, reach: 12, range: 4.5, damage: 7 },
} as const;
export const ATTACK_NAMES: Attack[] = ['strike', 'launch', 'pull', 'web', 'slam'];
export const COMBAT_ACTIONS = Action.strike | Action.launch | Action.web | Action.pull | Action.yank | Action.slam
  | Action.lock | Action.lockLeft | Action.lockRight;
export const MAX_COMBO = 5;
export const HIT_STUN = 45;
export const COMBO_BEAT = 30;
export const GRAPPLE_RANGE = 33;
export const WRAP_STACKS = 5;
export const HOLD_MS = 210;
export const DOUBLE_TAP_MS = 410;
export const LOCK_RANGE = 58;
export const LOCK_BREAK_RANGE = 74;
export const LOCK_CONE = Math.cos(80 * Math.PI / 180);

export function aimTarget(self: Fighter, aim: Vec, opponents: Iterable<Fighter>, range: number, cone: number,
  clear: (from: Vec, to: Vec) => boolean, useBearing = false) {
  let selected: Fighter | undefined;
  let best = -Infinity;
  const horizontalAim = Math.hypot(aim.x, aim.z);
  for (const opponent of opponents) {
    if (opponent.seat === self.seat || !opponent.hp || opponent.respawn) continue;
    const offset = delta(opponent.p, self.p);
    const distance = magnitude(offset);
    if (distance > range) continue;
    const alignment = distance < 0.2 ? 1 : dot(scale(offset, 1 / distance), aim);
    const horizontalDistance = Math.hypot(offset.x, offset.z);
    const bearing = horizontalDistance < 0.75 || horizontalAim < 0.01 ? 0.4
      : (offset.x * aim.x + offset.z * aim.z) / (horizontalDistance * horizontalAim);
    const score = (useBearing ? bearing * 0.95 + alignment * 0.70 : alignment * 1.65) - distance / range * 0.45;
    if ((useBearing ? bearing : alignment) >= cone && score > best && clear(self.p, opponent.p)) {
      selected = opponent;
      best = score;
    }
  }
  return selected;
}

export function adjacentLockTarget(self: Fighter, current: Fighter, yaw: number, direction: -1 | 1,
  opponents: Iterable<Fighter>, clear: (from: Vec, to: Vec) => boolean) {
  const currentOffset = delta(current.p, self.p);
  const bearing = Math.hypot(currentOffset.x, currentOffset.z) < 0.75
    ? yaw : Math.atan2(currentOffset.x, currentOffset.z);
  let selected: Fighter | undefined;
  let best = Infinity;
  for (const opponent of opponents) {
    if (opponent.seat === self.seat || opponent.seat === current.seat || !opponent.hp || opponent.respawn) continue;
    const offset = delta(opponent.p, self.p);
    const distance = magnitude(offset);
    if (distance > LOCK_RANGE || Math.hypot(offset.x, offset.z) < 0.75) continue;
    const turn = bearing - Math.atan2(offset.x, offset.z);
    const angle = Math.atan2(Math.sin(turn), Math.cos(turn)) * direction;
    const score = angle + distance / LOCK_RANGE * 0.22;
    if (angle > 0.02 && score < best && clear(self.p, opponent.p)) {
      selected = opponent;
      best = score;
    }
  }
  return selected;
}
