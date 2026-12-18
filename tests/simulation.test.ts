import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { anchors, buildings, TRAINING_WALL, trainingSpawns } from '../src/game/city.ts';
import { loadPhysics, Simulation } from '../src/game/simulation.ts';
import { Action, heading, idle, magnitude, ROUND_TICKS, vec } from '../src/game/types.ts';
import { decode, VERSION } from '../src/online/protocol.ts';
import { FrameBuffer } from '../src/game/frame-buffer.ts';
import { aimPivot, ROPE_MAX, zipTarget } from '../src/game/traversal.ts';

before(loadPhysics);

test('the training station supports a wall pin and slam without engaging the sparring bot', () => {
  const sim = new Simulation('training', [{ name: 'You', seat: 1 }, { name: 'Dummy', seat: 2 }, { name: 'Bot', seat: 3 }]);
  try {
    const step = (count: number) => { for (let i = 0; i < count; i++) sim.step(); };
    step(100);
    assert.equal(sim.frame().training?.sparring, false);
    assert.equal(sim.fighter(1)!.hp, 100);
    assert.ok(Math.abs(sim.fighter(2)!.p.z - trainingSpawns[1].z) < 0.01);
    assert.ok(Math.abs(sim.fighter(3)!.p.x - trainingSpawns[2].x) < 0.01);
    assert.equal(zipTarget(vec(0, 4, 0), heading(Math.PI), true)?.p.z, TRAINING_WALL.z + TRAINING_WALL.d / 2);
    sim.submit(1, { ...idle(Math.PI), seq: 1 });
    sim.ability(1, 1, Action.lock | Action.web);
    step(13);
    assert.equal(sim.fighter(1)!.lock, 2);
    for (let seq = 2; seq <= 5; seq++) {
      sim.ability(1, seq, Action.web);
      step(13);
    }
    step(25);
    assert.equal(sim.fighter(2)!.web?.pinned, true);
    assert.equal(sim.frame().training?.lastDamage, 5);
    sim.ability(1, 6, Action.pull);
    step(7);
    sim.ability(1, 7, Action.slam);
    step(110);
    assert.equal(sim.frame().training?.damage, 25);
    assert.equal(sim.frame().training?.lastDamage, 20);
    assert.equal(sim.fighter(2)!.web, undefined);
    step(200);
    assert.equal(sim.fighter(2)!.hp, 100);
    assert.ok(Math.abs(sim.fighter(2)!.p.z - trainingSpawns[1].z) < 0.01);
    assert.equal(sim.frame().training?.sparring, false);
    sim.restore({ ...sim.fighter(1)!, p: vec(12, 1.05, -3) }, ROUND_TICKS);
    sim.step();
    assert.equal(sim.frame().training?.sparring, true);
    assert.equal(sim.frame().winners, null);
    step(65);
    assert.ok(sim.fighter(1)!.hp < 100, 'the sparring bot attacks the player');
    assert.equal(sim.fighter(2)!.hp, 100);
  } finally { sim.dispose(); }
});

test('a taut web pulls towards an anchor and releasing preserves flight momentum', () => {
  const sim = new Simulation('online', [{ name: 'Player', seat: 1 }], true);
  try {
    const start = sim.fighter(1)!;
    const anchor = anchors.find(a => a.y > 12 && Math.hypot(a.x, a.z) < 80)!;
    const p = vec(anchor.x, anchor.y - 10, anchor.z);
    sim.restore({ ...start, p, v: vec(10, 0, 1), anchor: anchor.id, rope: 6 }, 30);
    sim.submit(1, { ...idle(), seq: 1, swing: true });
    sim.step();
    const linked = sim.fighter(1)!;
    assert.equal(linked.anchor, anchor.id);
    assert.ok(linked.v.y > 0);
    const velocity = magnitude(linked.v);
    sim.submit(1, { ...idle(), seq: 2 });
    sim.step();
    assert.equal(sim.fighter(1)!.anchor, -1);
    assert.ok(Math.abs(magnitude(sim.fighter(1)!.v) - velocity) < 1);
  } finally { sim.dispose(); }
});

test('a high anchor catches a fall gradually and clears the street', () => {
  const sim = new Simulation('online', [{ name: 'Player', seat: 1 }], true);
  try {
    const yaw = Math.PI / 2;
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 16, 0), v: vec(0, -17, 0) }, 30);
    sim.submit(1, { ...idle(yaw), seq: 1, z: 1, pitch: -1, swing: true });
    sim.step();
    const attached = sim.fighter(1)!;
    assert.ok(attached.anchor >= 0, 'swing uses horizontal camera heading even when looking down');
    assert.ok(attached.rope <= ROPE_MAX);
    assert.ok(attached.v.y < -9, 'initial web tension preserves the downward part of the arc');
    let minimumHeight = attached.p.y;
    for (let i = 0; i < 115; i++) {
      sim.submit(1, { ...idle(yaw), seq: i + 2, z: 1, swing: true });
      sim.step();
      minimumHeight = Math.min(minimumHeight, sim.fighter(1)!.p.y);
    }
    assert.ok(minimumHeight > 5, 'the swing clears the street');
    assert.ok(sim.fighter(1)!.p.y > 24, 'the fall transitions into an upward arc');
  } finally { sim.dispose(); }
});

test('a ground-level swing lifts off from the plaza without a jump input', () => {
  const sim = new Simulation('roam', [{ name: 'Player', seat: 1 }]);
  try {
    let touchedStreetAgain = false;
    for (let i = 0; i < 110; i++) {
      sim.submit(1, { ...idle(Math.PI), seq: i + 1, swing: true, z: 1 });
      sim.step();
      if (i >= 28 && sim.fighter(1)!.p.y < 2) touchedStreetAgain = true;
    }
    assert.ok(!touchedStreetAgain);
    assert.ok(sim.fighter(1)!.p.y > 20);
  } finally { sim.dispose(); }
});

test('strafe turns the fighter towards velocity while camera yaw and combat aim stay independent', () => {
  const sim = new Simulation('online', [{ name: 'Player', seat: 1 }], true);
  try {
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 1.02, 0) }, 30);
    sim.submit(1, { ...idle(0), seq: 1, x: 1 });
    for (let i = 0; i < 26; i++) sim.step();
    assert.ok(sim.fighter(1)!.p.x < -4);
    assert.ok(Math.abs(sim.fighter(1)!.yaw + Math.PI / 2) < 0.04);
  } finally { sim.dispose(); }
});

test('air steering can brake and reverse momentum without changing the fall rate', () => {
  const sim = new Simulation('online', [{ name: 'Player', seat: 1 }], true);
  try {
    const start = { ...sim.fighter(1)!, p: vec(0, 42, 0), v: vec(0, 0, 30) };
    const duration = 24;
    sim.restore(start, 30);
    sim.submit(1, { ...idle(), seq: 1 });
    for (let i = 0; i < duration; i++) sim.step();
    const coast = { ...sim.fighter(1)! };
    assert.ok(Math.abs(coast.v.z - 30) < 0.01);

    sim.restore(start, 30);
    sim.submit(1, { ...idle(), seq: 1, z: -1 });
    for (let i = 0; i < duration; i++) sim.step();
    const reversed = sim.fighter(1)!;
    assert.ok(reversed.v.z < -16);
    assert.ok(Math.abs(reversed.v.y - coast.v.y) < 0.01);
  } finally { sim.dispose(); }
});

test('an air dash gives an immediate boost and converts only after six held ticks', () => {
  const sim = new Simulation('online', [{ name: 'Player', seat: 1 }], true);
  try {
    const start = { ...sim.fighter(1)!, p: vec(0, 145, 0) };
    const press = { ...idle(), seq: 1, dashHeld: true };
    const release = { ...idle(), seq: 2, dashHeld: false };
    sim.restore(start, 30);
    sim.submit(1, press);
    sim.ability(1, 1, Action.dodge);
    sim.step();
    assert.ok(sim.fighter(1)!.v.z > 50);
    sim.submit(1, release);
    for (let i = 0; i < 8; i++) sim.step();
    assert.equal(sim.fighter(1)!.dash?.mode, undefined);

    sim.restore(start, 30);
    sim.submit(1, press);
    sim.ability(1, 1, Action.dodge);
    for (let i = 0; i < 6; i++) sim.step();
    const pending = sim.frame();
    assert.equal(pending.fighters[0].dash?.mode, undefined);
    sim.restore(pending.fighters[0], pending.tick);
    sim.submit(1, press);
    sim.step();
    assert.equal(sim.fighter(1)!.dash?.mode, 'dive');
    assert.ok(sim.fighter(1)!.dash!.dodgeUntil <= sim.tick, 'air dive ends dash invulnerability');
    assert.ok(sim.fighter(1)!.v.y < 0);
    for (let i = 0; i < 53; i++) sim.step();
    assert.equal(sim.fighter(1)!.dash?.mode, 'dive');
    assert.ok(sim.fighter(1)!.v.z > 62 && sim.fighter(1)!.v.y < -25);
    sim.submit(1, release);
    sim.step();
    assert.equal(sim.fighter(1)!.dash?.mode, undefined);
    assert.ok(sim.fighter(1)!.v.z > 62, 'releasing preserves forward momentum');
  } finally { sim.dispose(); }
});

test('landing a held air dive slides along incoming momentum until release', () => {
  const sim = new Simulation('roam', [{ name: 'Player', seat: 1 }]);
  try {
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 10, 0) }, 30);
    const command = { ...idle(Math.PI / 4), seq: 1, dashHeld: true };
    sim.submit(1, command);
    sim.ability(1, 1, Action.dodge);
    let incoming = sim.fighter(1)!.v;
    for (let i = 0; i < 40 && sim.fighter(1)!.dash?.mode !== 'slide'; i++) {
      incoming = sim.fighter(1)!.v;
      sim.step();
    }
    const landing = { ...sim.fighter(1)! };
    assert.equal(landing.dash?.mode, 'slide');
    assert.ok(decode(JSON.stringify({ v: VERSION, kind: 'frame', frame: sim.frame() }), true));
    assert.ok(landing.v.x > 36 && landing.v.z > 36);
    assert.ok(Math.abs(incoming.x / incoming.z - landing.v.x / landing.v.z) < 0.01);
    sim.submit(1, { ...command, seq: 2, z: -1, swing: true });
    sim.ability(1, 2, Action.zip | Action.jump);
    for (let i = 0; i < 17; i++) sim.step();
    const sliding = sim.fighter(1)!;
    assert.equal(sliding.dash?.mode, 'slide');
    assert.ok(sliding.v.x > 10 && sliding.v.x < landing.v.x);
    assert.ok(Math.abs(sliding.v.x / sliding.v.z - landing.v.x / landing.v.z) < 0.01);
    sim.submit(1, { ...idle(), seq: 3, dashHeld: false });
    sim.step();
    assert.equal(sim.fighter(1)!.dash?.mode, undefined);
  } finally { sim.dispose(); }
});

test('crosshair zip latches onto a facade and transitions into a wall run and jump', () => {
  const sim = new Simulation('online', [{ name: 'Player', seat: 1 }], true);
  try {
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 1.05, 0) }, 10);
    const command = { ...idle(Math.PI), seq: 1, pitch: 0.2 };
    sim.submit(1, command);
    sim.ability(1, 1, Action.zip);
    for (let i = 0; i < 100; i++) sim.step();
    assert.equal(sim.fighter(1)!.traversal?.kind, 'wall');
    const latchedHeight = sim.fighter(1)!.p.y;
    sim.submit(1, { ...command, seq: 2, z: 1 });
    for (let i = 0; i < 14; i++) sim.step();
    assert.ok(sim.fighter(1)!.p.y > latchedHeight + 3);
    sim.ability(1, 2, Action.jump);
    sim.step();
    assert.equal(sim.fighter(1)!.traversal, undefined);
    assert.ok(sim.fighter(1)!.v.z > 12);
  } finally { sim.dispose(); }
});

test('a rooftop zip perches until jump and a charged launch carries more speed', () => {
  const launch = (heldTicks: number) => {
    const sim = new Simulation('online', [{ name: 'Player', seat: 1 }], true);
    try {
      const p = vec(0, 48, 0);
      const pitch = Math.atan2(25 - aimPivot(p).y, 69);
      const command = { ...idle(Math.PI), seq: 1, pitch };
      assert.equal(zipTarget(aimPivot(p), heading(command.yaw, pitch))?.normal.y, 1);
      sim.restore({ ...sim.fighter(1)!, p }, 10);
      sim.submit(1, command);
      sim.ability(1, 1, Action.zip);
      for (let i = 0; i < 100; i++) sim.step();
      assert.equal(sim.fighter(1)!.traversal?.kind, 'perch');
      const perched = sim.fighter(1)!.p;
      sim.submit(1, { ...command, seq: 2, z: 1 });
      for (let i = 0; i < 10; i++) sim.step();
      assert.ok(Math.abs(perched.z - sim.fighter(1)!.p.z) < 0.01);
      sim.ability(1, 2, Action.jump);
      for (let i = 0; i < heldTicks; i++) {
        sim.submit(1, { ...command, seq: i + 3, jumpHeld: true });
        sim.step();
      }
      sim.submit(1, { ...command, seq: heldTicks + 3 });
      sim.step();
      assert.equal(sim.fighter(1)!.traversal, undefined);
      return magnitude(sim.fighter(1)!.v);
    } finally { sim.dispose(); }
  };
  assert.ok(launch(45) > launch(0) * 1.6);
});

test('the presentation buffer interpolates between physics ticks on an irregular render clock', () => {
  const sim = new Simulation('roam', [{ name: 'Player', seat: 1 }]);
  try {
    const base = sim.frame();
    const fighter = base.fighters[0];
    const frames = new FrameBuffer();
    for (const [tick, arrival] of [[0, 1000], [1, 1018], [2, 1038], [3, 1051], [4, 1072]]) {
      frames.push({ ...base, tick, fighters: [{ ...fighter, p: vec(tick / 2, 1, 0), v: vec(30, 0, 0) }] }, arrival);
    }
    const a = frames.sample(1057, 1.35)!.fighters[0].p.x;
    const b = frames.sample(1065, 1.35)!.fighters[0].p.x;
    const c = frames.sample(1073, 1.35)!.fighters[0].p.x;
    assert.ok(a < b && b < c, 'render movement advances between whole physics ticks');
    assert.ok(Math.abs(b - a - 0.24) < 0.01 && Math.abs(c - b - 0.24) < 0.01);
  } finally { sim.dispose(); }
});

test('continuous collision bounds fast movement through a facade', () => {
  const sim = new Simulation('online', [{ name: 'Player', seat: 1 }], true);
  try {
    const b = buildings[0];
    const near = b.x + b.w / 2;
    sim.restore({ ...sim.fighter(1)!, p: vec(near + 0.57, 11, b.z), v: vec(-68, 0, 0) }, 20);
    for (let i = 0; i < 9; i++) sim.step();
    assert.ok(sim.fighter(1)!.p.x > near, 'the player did not cross the facade');
  } finally { sim.dispose(); }
});

test('seven fighters can step together and bots move through the district', () => {
  const roster = Array.from({ length: 7 }, (_, i) => ({ seat: i + 1, name: 'Player ' + (i + 1) }));
  const sim = new Simulation('bots', roster);
  try {
    const before = sim.frame();
    for (let i = 0; i < 480; i++) sim.step();
    const after = sim.frame();
    assert.equal(after.fighters.length, 7);
    assert.equal(after.left, before.left - 480);
    assert.ok(after.fighters.slice(1).every((fighter, index) => {
      const initial = before.fighters[index + 1];
      return Math.hypot(fighter.p.x - initial.p.x, fighter.p.z - initial.p.z) > 1;
    }));
  } finally { sim.dispose(); }
});

test('a launch resolves once when its action is duplicated', () => {
  const sim = new Simulation('online', [{ name: 'One', seat: 1 }, { name: 'Two', seat: 2 }]);
  try {
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 1.05, 0), v: vec() }, 100);
    sim.restore({ ...sim.fighter(2)!, p: vec(0, 1.05, 2.5), v: vec() }, 100);
    sim.submit(1, { ...idle(), seq: 7 });
    sim.ability(1, 7, Action.launch);
    sim.ability(1, 7, Action.launch);
    for (let i = 0; i < 16; i++) sim.step();
    assert.equal(sim.fighter(2)!.hp, 93);
    assert.ok(sim.fighter(2)!.v.y > 10);
    assert.equal(sim.fighter(1)!.actionAck, 7);
  } finally { sim.dispose(); }
});

test('a lock keeps the same target through camera turns, movement, and closer opponents', () => {
  const sim = new Simulation('online', [{ name: 'One', seat: 1 }, { name: 'Two', seat: 2 }, { name: 'Three', seat: 3 }]);
  try {
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 29, 0), v: vec(-15, -22, -17) }, 100);
    sim.restore({ ...sim.fighter(2)!, p: vec(0, 30, 5), v: vec(7, 0, 0) }, 100);
    sim.restore({ ...sim.fighter(3)!, p: vec(3, 29, 0) }, 100);
    sim.ability(1, 1, Action.lock);
    sim.step();
    assert.equal(sim.fighter(1)!.lock, 2);
    sim.submit(1, { ...idle(Math.PI / 2), seq: 2 });
    sim.ability(1, 2, Action.strike);
    sim.step();
    const tracking = sim.fighter(1)!;
    assert.equal(tracking.combat?.target, 2);
    assert.ok(Math.abs(tracking.v.x) < 8 && Math.abs(tracking.v.y) < 8 && Math.abs(tracking.v.z) < 8);
    for (let i = 0; i < 10; i++) sim.step();
    assert.equal(sim.fighter(2)!.hp, 93);
    assert.equal(sim.fighter(3)!.hp, 100);
    assert.ok(decode(JSON.stringify({ v: VERSION, kind: 'frame', frame: sim.frame() }), true));
    sim.ability(1, 3, Action.lock);
    sim.step();
    assert.equal(sim.fighter(1)!.lock, undefined);
  } finally { sim.dispose(); }
});

test('lock-on can acquire a high opponent to the side while ignoring one directly behind', () => {
  const sim = new Simulation('online', [{ name: 'One', seat: 1 }, { name: 'Two', seat: 2 }, { name: 'Three', seat: 3 }]);
  try {
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 100, 0) }, 100);
    sim.restore({ ...sim.fighter(2)!, p: vec(41, 124, 14) }, 100);
    sim.restore({ ...sim.fighter(3)!, p: vec(0, 100, -3) }, 100);
    sim.submit(1, { ...idle(), seq: 1, pitch: -0.35 });
    sim.ability(1, 1, Action.lock);
    sim.step();
    assert.equal(sim.fighter(1)!.lock, 2);
    sim.restore({ ...sim.fighter(2)!, p: vec(0, 100, 76) }, sim.tick);
    sim.step();
    assert.equal(sim.fighter(1)!.lock, undefined);
    sim.ability(1, 2, Action.lock);
    sim.step();
    assert.equal(sim.fighter(1)!.lock, undefined);
  } finally { sim.dispose(); }
});

test('target switches choose adjacent opponents without dropping the current lock', () => {
  const players = Array.from({ length: 6 }, (_, index) => ({ seat: index + 1, name: `Player ${index + 1}` }));
  const sim = new Simulation('online', players);
  try {
    const positions = [vec(0, 100, 0), vec(0, 100, 10), vec(-3, 100, 12), vec(-7, 100, 9), vec(3, 113, 10), vec(-80, 100, 10)];
    for (const player of players) sim.restore({ ...sim.fighter(player.seat)!, p: positions[player.seat - 1] }, 100);
    sim.ability(1, 1, Action.lockRight);
    sim.step();
    assert.equal(sim.fighter(1)!.lock, undefined);
    sim.ability(1, 2, Action.lock);
    sim.step();
    assert.equal(sim.fighter(1)!.lock, 2);
    const switches = [
      [Action.lockRight, 3], [Action.lockRight, 4], [Action.lockRight, 4],
      [Action.lockLeft, 3], [Action.lockLeft, 2], [Action.lockLeft, 5],
    ];
    for (const [index, [action, target]] of switches.entries()) {
      sim.ability(1, index + 3, action);
      sim.step();
      assert.equal(sim.fighter(1)!.lock, target);
    }
    sim.ability(1, 9, Action.lockRight | Action.strike);
    sim.step();
    assert.equal(sim.fighter(1)!.combat?.target, 2);
  } finally { sim.dispose(); }
});

test('an unlocked air strike picks up a moving bot inside the aim cone', () => {
  const sim = new Simulation('bots', [{ name: 'One', seat: 1 }, { name: 'Bot', seat: 2 }]);
  try {
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 25, 0) }, 100);
    sim.restore({ ...sim.fighter(2)!, p: vec(2, 25, 5), v: vec(6, -2, 1) }, 100);
    sim.ability(1, 1, Action.strike);
    for (let i = 0; i < 10; i++) sim.step();
    const attacker = sim.fighter(1)!;
    assert.equal(attacker.lock, undefined);
    assert.equal(attacker.combat?.target, 2);
    assert.ok(attacker.p.x > 0.35 && attacker.p.z > 1);
    assert.equal(sim.fighter(2)!.hp, 93);
  } finally { sim.dispose(); }
});

test('launch and four follow-ups each deal seven damage on half-second beats', () => {
  const sim = combatScene(vec(0, 1.05, 0), vec(0, 1.05, 3));
  try {
    sim.ability(1, 1, Action.launch);
    const hitTimes: number[] = [];
    for (let count = 1; count <= 5; count++) {
      for (let i = 0; i < 32 && sim.fighter(2)!.hp > 100 - 7 * count; i++) sim.step();
      const target = sim.fighter(2)!;
      assert.equal(target.hp, 100 - 7 * count);
      assert.equal(target.stunUntil, sim.tick + 45);
      assert.equal(sim.fighter(1)!.combat?.count, count);
      hitTimes.push(sim.tick);
      if (count === 2) assert.ok(sim.fighter(1)!.p.y > 2 && target.p.y > 2);
      sim.ability(1, count + 1, Action.strike);
    }
    assert.deepEqual(hitTimes.map(tick => tick - hitTimes[0]), [0, 30, 60, 90, 120]);
    for (let i = 0; i < 30; i++) sim.step();
    assert.equal(sim.fighter(2)!.hp, 65);
  } finally { sim.dispose(); }
});

function combatScene(p: ReturnType<typeof vec>, target: ReturnType<typeof vec>) {
  const sim = new Simulation('online', [{ name: 'One', seat: 1 }, { name: 'Two', seat: 2 }]);
  sim.restore({ ...sim.fighter(1)!, p, lock: 2 }, 100);
  sim.restore({ ...sim.fighter(2)!, p: target }, 100);
  return sim;
}

test('web zip and pull deal five damage on contact and can feed into a buffered strike', () => {
  for (const [action, kind, traveler] of [[Action.pull, 'zip', 1], [Action.yank, 'pull', 2]] as const) {
    const sim = combatScene(vec(0, 1.05, 0), vec(0, 1.05, 9));
    try {
      sim.ability(1, 1, action);
      sim.step();
      assert.equal(sim.fighter(1)!.link?.kind, kind);
      assert.equal(sim.fighter(2)!.hp, 100);
      assert.ok(Math.abs(sim.fighter(traveler)!.v.z) > 40);
      if (kind === 'zip') sim.ability(1, 2, Action.strike);
      for (let i = 0; i < 24; i++) sim.step();
      assert.equal(sim.fighter(2)!.hp, kind === 'zip' ? 88 : 95);
      assert.equal(sim.fighter(1)!.link, undefined);
    } finally { sim.dispose(); }
  }
});

test('a near-contact dodge breaks a grapple and stuns the other fighter', () => {
  for (const who of [1, 2]) {
    const sim = combatScene(vec(0, 1.05, 0), vec(0, 1.05, 4));
    try {
      sim.ability(1, 1, Action.yank);
      sim.step();
      sim.ability(who, 3, Action.dodge);
      sim.step();
      assert.equal(sim.fighter(who === 1 ? 2 : 1)!.stunUntil, sim.tick + 45);
      assert.equal(sim.fighter(1)!.link, undefined);
      assert.equal(sim.fighter(2)!.hp, 100);
    } finally { sim.dispose(); }
  }
});

test('shots stack to five, pin a nearby wall for five damage, and free on a strike', () => {
  const roof = buildings.find(building => Math.abs(building.x) < 10 && building.z > 0)!;
  const wall = roof.z - roof.d / 2;
  const sim = combatScene(vec(roof.x, 4, wall - 13), vec(roof.x, 4, wall - 5));
  try {
    for (let count = 1; count <= 5; count++) {
      sim.ability(1, count, Action.web);
      for (let i = 0; i < 13; i++) sim.step();
      assert.equal(sim.fighter(2)!.web?.count, count);
      if (count < 5) assert.equal(sim.fighter(2)!.hp, 100);
    }
    for (let i = 0; i < 25; i++) sim.step();
    const target = sim.fighter(2)!;
    assert.equal(target.web?.pinned, true);
    assert.equal(target.hp, 95);
    sim.restore({ ...sim.fighter(1)!, p: vec(target.p.x, target.p.y, target.p.z - 2.5), v: vec() }, sim.tick);
    sim.ability(1, 6, Action.strike);
    for (let i = 0; i < 9; i++) sim.step();
    assert.equal(sim.fighter(2)!.hp, 88);
    assert.equal(sim.fighter(2)!.web, undefined);
  } finally { sim.dispose(); }
});

test('wrapped-target double taps select all three slam paths and deal twenty on impact', () => {
  for (const [style, attackerY, targetY] of [['above', 1.05, 8], ['below', 16, 9], ['front', 1.05, 1.05]] as const) {
    const sim = combatScene(vec(0, attackerY, 0), vec(0, targetY, 8));
    try {
      sim.restore({ ...sim.fighter(2)!, web: { count: 5, until: 370 } }, sim.tick);
      sim.ability(1, 1, Action.pull);
      for (let i = 0; i < 9; i++) sim.step();
      sim.ability(1, 2, Action.slam);
      sim.step();
      assert.equal(sim.fighter(1)!.link?.style, style);
      assert.equal(sim.fighter(2)!.hp, 100);
      for (let i = 0; i < 130 && sim.fighter(2)!.hp === 100; i++) sim.step();
      const target = sim.fighter(2)!;
      assert.equal(target.hp, 80);
      assert.equal(target.web, undefined);
      assert.equal(target.stunUntil, sim.tick + 30);
    } finally { sim.dispose(); }
  }
});

test('a defender can dodge out of a follow-up during hitstun without redirecting it', () => {
  const sim = new Simulation('online', [{ name: 'One', seat: 1 }, { name: 'Two', seat: 2 }, { name: 'Three', seat: 3 }]);
  try {
    sim.restore({ ...sim.fighter(1)!, p: vec(0, 29, 0) }, 100);
    sim.restore({ ...sim.fighter(2)!, p: vec(0, 29, 3.1) }, 100);
    sim.restore({ ...sim.fighter(3)!, p: vec(0.9, 29, 2) }, 100);
    sim.ability(1, 1, Action.lock | Action.launch);
    for (let i = 0; i < 12; i++) sim.step();
    assert.equal(sim.fighter(2)!.hp, 93);
    sim.ability(1, 2, Action.strike);
    sim.ability(2, 1, Action.dodge);
    sim.step();
    assert.equal(sim.fighter(2)!.pose, 'dodge');
    for (let i = 0; i < 34; i++) sim.step();
    assert.equal(sim.fighter(2)!.hp, 93);
    assert.equal(sim.fighter(3)!.hp, 100);
    assert.equal(sim.fighter(1)!.combat?.confirmed, false);
  } finally { sim.dispose(); }
});

test('the timed free-for-all shares a win between tied leaders', () => {
  const sim = new Simulation('online', [{ name: 'One', seat: 1 }, { name: 'Two', seat: 2 }, { name: 'Three', seat: 3 }]);
  try {
    sim.restore({ ...sim.fighter(1)!, kills: 4 }, ROUND_TICKS - 1);
    sim.restore({ ...sim.fighter(2)!, kills: 4 }, ROUND_TICKS - 1);
    sim.step();
    assert.deepEqual(sim.frame().winners, [1, 2]);
    assert.equal(sim.frame().left, 0);
  } finally { sim.dispose(); }
});

test('network payloads enforce sender role, revision, and value bounds', () => {
  const valid = { v: VERSION, kind: 'input', command: idle(), abilities: [] };
  assert.ok(decode(JSON.stringify(valid), false));
  assert.ok(decode(JSON.stringify({ ...valid, command: { ...idle(), jumpHeld: true } }), false));
  assert.equal(decode(JSON.stringify({ ...valid, command: { ...idle(), jumpHeld: 'true' } }), false), null);
  assert.ok(decode(JSON.stringify({ ...valid, command: { ...idle(), dashHeld: true } }), false));
  assert.equal(decode(JSON.stringify({ ...valid, command: { ...idle(), dashHeld: 1 } }), false), null);
  assert.equal(decode(JSON.stringify(valid), true), null);
  assert.equal(decode(JSON.stringify({ ...valid, v: 1 }), false), null);
  assert.equal(decode(JSON.stringify({ ...valid, command: { ...idle(), x: 99 } }), false), null);
  assert.ok(decode(JSON.stringify({ ...valid, abilities: [{ seq: 4, bits: Action.lock | Action.launch }] }), false));
  assert.ok(decode(JSON.stringify({ ...valid, abilities: [{ seq: 5, bits: Action.lockLeft | Action.lockRight }] }), false));
  assert.equal(decode(JSON.stringify({ ...valid, abilities: [{ seq: 4, bits: 4096 }] }), false), null);
});
