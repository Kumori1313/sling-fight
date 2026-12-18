import { anchors, buildings, TRAINING_WALL, type Anchor } from './city.ts';
import { clamp, delta, dot, heading, magnitude, scale, vec, type Vec } from './types.ts';

export const GRAVITY = 29;
export const SWING_RANGE = 108;
export const ZIP_RANGE = 115;
export const ROPE_MIN = 9;
export const ROPE_MAX = 68;
export const ZIP_EYE_HEIGHT = 1.28;
const STREET_CLEARANCE = 4;
const STRETCH_RESERVE = 6;

export type Surface = { p: Vec; normal: Vec };
export type Traversal = Surface & {
  kind: 'zip' | 'wall' | 'perch';
  until: number;
  charge: number;
};

export function aimPivot(p: Vec) {
  return vec(p.x, p.y + ZIP_EYE_HEIGHT, p.z);
}

export function swingAnchor(p: Vec, yaw: number, visible: (anchor: Anchor) => boolean) {
  const forward = heading(yaw);
  const candidates = [];
  for (const anchor of anchors) {
    const offset = delta(anchor, p);
    const horizontal = Math.hypot(offset.x, offset.z);
    if (horizontal < 5 || offset.y < 6) continue;
    const length = magnitude(offset);
    const alignment = dot(offset, forward) / horizontal;
    const elevation = offset.y / length;
    if (length > SWING_RANGE || alignment < 0.27 || elevation < 0.31) continue;
    // Leave room below the pendulum for elastic stretch as well as the body.
    const maximum = anchor.y - STREET_CLEARANCE - STRETCH_RESERVE;
    const rope = Math.min(length * 0.975, maximum, ROPE_MAX);
    // Street starts need a larger reach before the first arc has gained height.
    const maxExtension = clamp(37 - p.y * 0.72, 15, 37);
    if (rope < ROPE_MIN || length - rope > maxExtension) continue;
    const score = alignment * 46 + elevation * 26 - length * 0.22 - (length - rope) * 0.8;
    candidates.push({ anchor, rope, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.find(({ anchor }) => visible(anchor));
}

export function swingVelocity(p: Vec, v: Vec, anchor: Anchor, rope: number, steer: Vec, dt: number) {
  const offset = delta(anchor, p);
  const length = magnitude(offset);
  if (length < 0.1) return v;
  const radial = scale(offset, 1 / length);
  const extension = length - rope;
  const tension = extension > 0 ? clamp(extension * 19 - dot(v, radial) * 2.4, 0, 185) : 0;
  const pump = delta(steer, scale(radial, dot(steer, radial)));
  const pull = scale(radial, tension * dt);
  const push = scale(pump, 29 * dt);
  return vec(v.x + pull.x + push.x, v.y + pull.y + push.y, v.z + pull.z + push.z);
}

const trainingBuildings = [...buildings, TRAINING_WALL];

// Raycast the same authored bounds in the UI and the simulation.
export function zipTarget(origin: Vec, direction: Vec, training = false): Surface | undefined {
  let closest = ZIP_RANGE;
  let hit: Surface | undefined;
  for (const block of training ? trainingBuildings : buildings) {
    const min = vec(block.x - block.w / 2, 0, block.z - block.d / 2);
    const max = vec(block.x + block.w / 2, block.h, block.z + block.d / 2);
    let near = -Infinity;
    let far = closest;
    let normal = vec();
    for (const axis of ['x', 'y', 'z'] as const) {
      const component = direction[axis];
      if (Math.abs(component) < 1e-6) {
        if (origin[axis] < min[axis] || origin[axis] > max[axis]) { far = -1; break; }
        continue;
      }
      const a = (min[axis] - origin[axis]) / component;
      const b = (max[axis] - origin[axis]) / component;
      const entry = Math.min(a, b);
      if (entry > near) {
        near = entry;
        normal = vec();
        normal[axis] = -Math.sign(component);
      }
      far = Math.min(far, Math.max(a, b));
      if (far < near) break;
    }
    if (near < 0 || far < near || near >= closest) continue;
    closest = near;
    hit = { p: vec(origin.x + direction.x * near, origin.y + direction.y * near, origin.z + direction.z * near), normal };
  }
  return closest >= 3 && hit && hit.p.y >= 2.5 && hit.normal.y >= 0 ? hit : undefined;
}

export function surfaceRest(target: Surface) {
  const offset = target.normal.y > 0.5 ? 1.03 : 0.63;
  return vec(target.p.x + target.normal.x * offset, target.p.y + target.normal.y * offset, target.p.z + target.normal.z * offset);
}
