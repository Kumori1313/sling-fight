import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arrowBounds, edgeArrow, followAngles, opponentProjection, spaceEdgeArrows } from '../src/game/camera.ts';
import { STEP, vec } from '../src/game/types.ts';

test('lock follow takes the short turn across the yaw boundary and tracks elevation', () => {
  let angles = { yaw: Math.PI - 0.1, pitch: 0 };
  const target = vec(-1, 5, -10);
  const first = followAngles(angles.yaw, angles.pitch, target, STEP);
  assert.ok(first.yaw > angles.yaw && first.yaw - angles.yaw < 0.1);
  for (let i = 0; i < 60; i++) angles = followAngles(angles.yaw, angles.pitch, target, STEP);
  assert.ok(Math.abs(Math.sin(angles.yaw) - target.x / Math.hypot(target.x, target.z)) < 0.001);
  assert.ok(Math.abs(angles.pitch - Math.atan2(target.y, Math.hypot(target.x, target.z))) < 0.001);
  assert.equal(followAngles(angles.yaw, angles.pitch, vec(0, 10, 0), STEP).yaw, angles.yaw);
});

test('direction arrows point toward off-screen and rear opponents on a narrow HUD', () => {
  const width = 390, height = 760;
  const bounds = arrowBounds(width, height);
  assert.equal(opponentProjection(vec(0, 0, -10), width, height, 62).onScreen, true);
  const right = opponentProjection(vec(20, 0, -10), width, height, 62);
  const rear = opponentProjection(vec(7, 0, 12), width, height, 62);
  assert.equal(right.onScreen, false);
  assert.equal(rear.onScreen, false);
  const arrows = [edgeArrow(right.dx, right.dy, bounds), edgeArrow(rear.dx, rear.dy, bounds), edgeArrow(8, 0.05, bounds)];
  assert.ok(arrows.every(arrow => arrow.edge === 'right'));
  spaceEdgeArrows(arrows, bounds);
  assert.ok(arrows[2].y - arrows[0].y >= 28.99);
  const behind = opponentProjection(vec(0, 0, 10), width, height, 62);
  assert.equal(edgeArrow(behind.dx, behind.dy, bounds).edge, 'bottom');
});
