import { clamp, type Vec } from './types.ts';

export function followAngles(yaw: number, pitch: number, target: Vec, dt: number) {
  const horizontal = Math.hypot(target.x, target.z);
  if (Math.hypot(horizontal, target.y) < 0.6) return { yaw, pitch };
  const difference = horizontal > 0.55 ? Math.atan2(target.x, target.z) - yaw : 0;
  const turn = Math.atan2(Math.sin(difference), Math.cos(difference));
  const blend = 1 - Math.exp(-12 * dt);
  const desiredPitch = clamp(Math.atan2(target.y, horizontal), -1.3, 1.3);
  return {
    yaw: (yaw + clamp(turn * blend, -7.5 * dt, 7.5 * dt)) % (2 * Math.PI),
    pitch: pitch + (desiredPitch - pitch) * blend,
  };
}

export function opponentProjection(view: Vec, width: number, height: number, fov: number) {
  const focalLength = height / (2 * Math.tan(fov * Math.PI / 360));
  const depth = -view.z;
  return {
    dx: view.x,
    dy: -view.y + Math.max(0, -depth) * 0.25,
    onScreen: depth > 0.23 && Math.abs(view.x) * focalLength < depth * width / 2
      && Math.abs(view.y) * focalLength < depth * height / 2,
  };
}

export type EdgeArrow = { x: number; y: number; angle: number; edge: 'left' | 'right' | 'top' | 'bottom' };

export function arrowBounds(width: number, height: number) {
  const x = Math.min(32, width * 0.12);
  const y = Math.min(80, height * 0.18);
  return { x, y, width: width - 2 * x, height: height - 2 * y };
}

export function edgeArrow(dx: number, dy: number, bounds: ReturnType<typeof arrowBounds>): EdgeArrow {
  if (Math.hypot(dx, dy) < 0.01) dy = -1;
  const horizontal = bounds.width / 2 / Math.abs(dx);
  const vertical = bounds.height / 2 / Math.abs(dy);
  const offset = Math.min(horizontal, vertical);
  return {
    x: bounds.x + bounds.width / 2 + dx * offset,
    y: bounds.y + bounds.height / 2 + dy * offset,
    angle: Math.atan2(dy, dx),
    edge: horizontal < vertical ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top'),
  };
}

export function spaceEdgeArrows(arrows: EdgeArrow[], bounds: ReturnType<typeof arrowBounds>) {
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
    const group = arrows.filter(arrow => arrow.edge === edge);
    if (group.length < 2) continue;
    const side = edge === 'left' || edge === 'right';
    const axis = side ? 'y' : 'x';
    const size = side ? bounds.height : bounds.width;
    const end = bounds[axis] + size;
    const spacing = Math.min(29, size / (group.length - 1));
    let cursor = bounds[axis];
    group.sort((a, b) => a[axis] - b[axis]);
    group.forEach((arrow, index) => {
      arrow[axis] = clamp(arrow[axis], cursor, end - spacing * (group.length - index - 1));
      cursor = arrow[axis] + spacing;
    });
  }
}
