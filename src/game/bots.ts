import { spawns } from './city.ts';
import { Action, clamp, delta, heading, magnitude, type Command, type Fighter } from './types.ts';

import { aimPivot, zipTarget } from './traversal.ts';

export function botCommand(self: Fighter, opponents: Fighter[], tick: number): Command {
  const target = opponents.filter(f => f.seat !== self.seat && !f.respawn)
    .sort((a, b) => magnitude(delta(a.p, self.p)) - magnitude(delta(b.p, self.p)))[0];
  const goal = target?.p ?? spawns[self.seat - 1];
  const to = delta(goal, self.p);
  const dist = magnitude(to);
  const phase = tick + self.seat * 23;
  const yaw = Math.atan2(to.x, to.z);
  const pitch = clamp(Math.atan2(to.y, Math.hypot(to.x, to.z)), -1.35, 1.35);
  let actions = 0;
  if (self.traversal?.kind === 'perch') actions |= Action.jump;
  if (dist > 12 && phase % 90 === 0) {
    const target = zipTarget(aimPivot(self.p), heading(yaw, pitch));
    actions |= target && target.p.y >= self.p.y - 4 ? Action.zip : Action.jump;
  }
  if (target?.web?.count === 5 && dist < 30 && phase % 36 === 0) actions |= self.lock === target.seat ? Action.slam : Action.lock;
  else if (dist < 6 && phase % 30 === 0) actions |= phase % 90 === 0 ? Action.launch : Action.strike;
  else if (dist < 26 && phase % 95 === 0) actions |= Action.pull;
  else if (dist < 35 && phase % 22 === 0) actions |= Action.web;
  if (dist < 8 && phase % 127 === 0) actions |= Action.dodge;
  return { seq: tick, x: dist < 6 ? Math.sin(phase / 70) * 0.6 : 0, z: dist > 2.2 ? 1 : 0,
    yaw, pitch, swing: dist > 11 && phase % 113 < 92, actions };
}
