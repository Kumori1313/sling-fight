import RAPIER from '@dimforge/rapier3d-compat';
import { anchors, buildings, LIMIT, spawns, TRAINING_SEATS, TRAINING_WALL, trainingSpawns } from './city.ts';
import { botCommand } from './bots.ts';
import { adjacentLockTarget, aimTarget, ATTACKS, COMBO_BEAT, GRAPPLE_RANGE, HIT_STUN, LOCK_BREAK_RANGE, LOCK_CONE, LOCK_RANGE, MAX_COMBO, WRAP_STACKS } from './combat.ts';
import { aimPivot, GRAVITY, ROPE_MIN, surfaceRest, swingAnchor, swingVelocity, zipTarget } from './traversal.ts';
import { Action, KILL_LIMIT, ROUND_TICKS, STEP, clamp, delta, dot, heading, idle, magnitude, scale, unit, vec,
  type Attack, type Command, type Fighter, type Frame, type Mode, type Player, type Vec, type WebLink } from './types.ts';

const STATIC = RAPIER.QueryFilterFlags.ONLY_FIXED;
const DIVE_HOLD_TICKS = Math.ceil(0.1 / STEP);
const COMBO_WINDOW = 28;
const WRAP_TICKS = 270;
const SHOT_SPEED = 108;
type Shot = { id: number; seat: number; target?: number; p: Vec; v: Vec; expires: number };

type Actor = {
  state: Fighter;
  body: RAPIER.RigidBody;
  command: Command;
  actionSeq: number;
  lastTick: number;
  actions: number;
  webRequests: number;
  zip: number;
  wallReady: number;
  safe: number;
  lastHit: { seat: number; expires: number } | null;
  bot: boolean;
};

export async function loadPhysics() { await RAPIER.init(); }

export class Simulation {
  readonly world = new RAPIER.World(vec(0, -GRAVITY, 0));
  private readonly actors = new Map<number, Actor>();
  private readonly feed: Frame['feed'] = [];
  private shots: Shot[] = [];
  private shotId = 0;
  private readonly throws = new Map<number, { attacker: number; at: number; until: number; yaw: number; forward: boolean }>();
  private observed: readonly Fighter[] = [];
  private winners: number[] | null = null;
  private readonly training?: NonNullable<Frame['training']>;
  tick = 0;

  constructor(readonly mode: Mode, players: Player[], readonly prediction = false) {
    if (mode === 'training') this.training = { damage: 0, lastDamage: 0, lastTarget: TRAINING_SEATS.dummy, sparring: false };
    this.world.timestep = STEP;
    this.world.maxCcdSubsteps = 3;
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(LIMIT + 25, 0.5, LIMIT + 25).setTranslation(0, -0.5, 0));
    for (const b of this.training ? [...buildings, TRAINING_WALL] : buildings) {
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2).setTranslation(b.x, b.h / 2, b.z));
    }
    for (const player of players) this.add(player);
    // Rapier refreshes its spatial queries on the first step.
    this.world.step();
  }

  private add(player: Player) {
    const p = this.mode === 'roam' ? vec(0, 1.1, 0) : (this.training ? trainingSpawns : spawns)[player.seat - 1];
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(p.x, p.y, p.z).lockRotations().setCcdEnabled(true).setCanSleep(false));
    this.world.createCollider(RAPIER.ColliderDesc.capsule(0.53, 0.43).setFriction(0)
      .setCollisionGroups(0x00020001), body);
    const state: Fighter = { ...player, p, v: vec(), yaw: 0, hp: 100, kills: 0, deaths: 0,
      anchor: -1, rope: 0, pose: 'stand', respawn: 0, ack: 0, actionAck: -1 };
    this.actors.set(player.seat, {
      state, body, command: idle(), actions: 0, webRequests: 0, actionSeq: -1, lastTick: 0, zip: 0, wallReady: 0,
      safe: 0, lastHit: null,
      bot: this.training ? player.seat === TRAINING_SEATS.bot : this.mode === 'bots' && player.seat !== 1,
    });
  }

  reconnect(seat: number) {
    const actor = this.actors.get(seat);
    if (!actor) return;
    actor.command = idle(actor.state.yaw);
    actor.lastTick = this.tick;
    actor.actions = 0;
    actor.webRequests = 0;
    actor.actionSeq = -1;
    actor.state.ack = 0;
    actor.state.actionAck = -1;
    actor.state.nextAttack = undefined;
  }

  remove(seat: number) {
    const actor = this.actors.get(seat);
    if (!actor) return;
    this.world.removeRigidBody(actor.body);
    this.actors.delete(seat);
    if (this.mode === 'online' && !this.prediction && this.actors.size === 1) this.winners = [...this.actors.keys()];
  }

  submit(seat: number, command: Command) {
    const actor = this.actors.get(seat);
    if (!actor) return;
    if (command.seq >= actor.command.seq) {
      actor.command = command;
      actor.lastTick = this.tick;
    }
  }

  ability(seat: number, sequence: number, actions: number) {
    const actor = this.actors.get(seat);
    if (!actor || sequence <= actor.actionSeq) return;
    actor.actionSeq = sequence;
    actor.state.actionAck = sequence;
    if (actions & Action.web) actor.webRequests = Math.min(3, actor.webRequests + 1);
    actor.actions |= actions;
  }

  restore(state: Fighter, tick: number) {
    const actor = this.actors.get(state.seat);
    if (!actor) return;
    actor.state = { ...state };
    actor.command = { ...idle(state.yaw), seq: state.ack };
    actor.actionSeq = state.actionAck;
    actor.actions = 0;
    actor.webRequests = 0;
    actor.lastTick = tick;
    actor.body.setEnabled(!state.respawn);
    actor.body.setTranslation(state.p, true);
    actor.body.setLinvel(state.v, true);
    this.tick = tick;
  }

  observe(fighters: readonly Fighter[]) { this.observed = fighters; }

  private cast(from: Vec, direction: Vec, distance: number) {
    return this.world.castRay(new RAPIER.Ray(from, direction), distance, true, STATIC);
  }

  private clear(from: Vec, to: Vec) {
    const offset = delta(to, from);
    const length = magnitude(offset);
    return length < 0.35 || !this.cast(from, scale(offset, 1 / length), length - 0.32);
  }

  private opponent(seat?: number) {
    const opponent = seat === undefined ? undefined
      : this.actors.get(seat)?.state ?? this.observed.find(fighter => fighter.seat === seat);
    return opponent?.hp && !opponent.respawn ? opponent : undefined;
  }

  private targetRoster() {
    return this.prediction ? this.observed : Array.from(this.actors.values(), actor => actor.state);
  }

  private chooseTarget(state: Fighter, command: Command, range: number, cone: number, useBearing = false) {
    return aimTarget(state, heading(command.yaw, command.pitch), this.targetRoster(), range, cone, (a, b) => this.clear(a, b), useBearing);
  }

  private updateLock(state: Fighter, command: Command, actions: number) {
    if (actions & Action.lock) {
      state.lock = state.lock === undefined ? this.chooseTarget(state, command, LOCK_RANGE, LOCK_CONE, true)?.seat : undefined;
      return;
    }
    if (state.lock === undefined) return;
    const target = this.opponent(state.lock);
    if (!target || magnitude(delta(target.p, state.p)) > LOCK_BREAK_RANGE) {
      state.lock = undefined;
      return;
    }
    const side = actions & (Action.lockLeft | Action.lockRight);
    if (side === Action.lockLeft || side === Action.lockRight) {
      const next = adjacentLockTarget(state, target, command.yaw, side === Action.lockLeft ? -1 : 1,
        this.targetRoster(), (a, b) => this.clear(a, b));
      if (next) state.lock = next.seat;
    }
  }

  private focusTarget(state: Fighter, command: Command, reach: number, cone: number) {
    return state.lock === undefined ? this.chooseTarget(state, command, reach, cone) : this.opponent(state.lock);
  }

  private moveAttack(actor: Actor, command: Command, p: Vec, v: Vec, grounded: boolean, dodging: boolean) {
    const { state } = actor;
    if (state.nextAttack && state.nextAttack.until < this.tick) state.nextAttack = undefined;
    const previous = state.combat;
    const chaining = previous?.confirmed && previous.count < MAX_COMBO && this.tick <= previous.end + COMBO_WINDOW;
    if (state.nextAttack && !dodging && (!previous || this.tick >= previous.end)) {
      const { kind } = state.nextAttack;
      state.nextAttack = undefined;
      const attack = ATTACKS[kind];
      const last = chaining ? this.opponent(previous.target) : undefined;
      const target = state.lock ?? (last && magnitude(delta(last.p, p)) <= attack.reach ? last.seat
        : this.chooseTarget(state, command, attack.reach, 0.29)?.seat);
      const count = chaining && target === previous.target ? previous.count + 1 : 1;
      state.combat = { kind, target, count, start: this.tick, hit: this.tick + attack.windup,
        end: this.tick + (count === MAX_COMBO ? 54 : COMBO_BEAT) };
      state.anchor = -1;
      state.traversal = undefined;
      v.x *= 0.23; v.y *= 0.23; v.z *= 0.23;
    }
    const combat = state.combat;
    if (!combat) return false;
    if (this.tick >= combat.end) {
      if (!chaining) state.combat = undefined;
      return false;
    }
    const target = this.opponent(combat.target);
    let pursuit = vec();
    if (target && this.clear(p, target.p)) {
      const offset = delta(target.p, p);
      const distance = magnitude(offset);
      if (distance <= ATTACKS[combat.kind].reach + 2) {
        const speed = combat.hit ? clamp((distance - 1.8) * 8, 0, 40) : clamp((distance - 2.1) * 6, 0, 24);
        pursuit = scale(unit(offset), speed);
        if (!grounded || offset.y > 1.25) pursuit.y += GRAVITY * STEP / 0.28;
        if (combat.confirmed && !grounded && offset.y > -2) pursuit.y = Math.max(pursuit.y, 2.8);
      }
    }
    const blend = combat.hit ? 0.28 : 0.13;
    v.x += (pursuit.x - v.x) * blend;
    v.y += (pursuit.y - v.y) * blend;
    v.z += (pursuit.z - v.z) * blend;
    state.pose = 'strike';
    actor.body.setLinvel(v, true);
    return true;
  }

  private beginWebAction(actor: Actor, command: Command, actions: number) {
    const { state } = actor;
    if ((actions & Action.web || command.webHeld || actor.webRequests) && (state.webReady ?? 0) <= this.tick) {
      actor.webRequests = Math.max(0, actor.webRequests - 1);
      state.webReady = this.tick + 12;
      const target = this.focusTarget(state, command, 55, 0.76);
      const p = vec(state.p.x, state.p.y + 0.28, state.p.z);
      const aim = target && magnitude(delta(target.p, p)) <= 55 && this.clear(p, target.p)
        ? unit(delta(target.p, p)) : heading(command.yaw, command.pitch);
      if (!this.prediction) this.shots.push({
        id: ++this.shotId, seat: state.seat, target: target?.seat, p, v: scale(aim, SHOT_SPEED), expires: this.tick + 32,
      });
    }
    if (!(actions & (Action.pull | Action.yank | Action.slam))) return;
    const target = this.focusTarget(state, command, GRAPPLE_RANGE, 0.42);
    if (!target || magnitude(delta(target.p, state.p)) > GRAPPLE_RANGE || !this.clear(state.p, target.p)) return;
    const slam = !!(actions & Action.slam) && state.lock === target.seat && target.web?.count === WRAP_STACKS;
    if (state.link?.kind === 'slam' || !slam && (state.link || (state.pullReady ?? 0) > this.tick)) return;
    const offset = delta(target.p, state.p);
    const kind = slam ? 'slam' : actions & Action.yank ? 'pull' : 'zip';
    const relativeHeight = offset.y < -2.25 ? 'below' : offset.y > 2.25 ? 'above' : 'front';
    const style = slam && state.link?.target === target.seat ? state.link.style ?? relativeHeight
      : target.web?.count === WRAP_STACKS ? relativeHeight : undefined;
    const yaw = Math.hypot(offset.x, offset.z) > 0.4 ? Math.atan2(offset.x, offset.z) : command.yaw;
    state.link = { target: target.seat, kind, start: this.tick,
      until: this.tick + (slam ? 230 : 90), yaw, style };
    state.pullReady = this.tick + 26;
    state.anchor = -1;
    state.traversal = undefined;
    state.combat = undefined;
    state.nextAttack = undefined;
  }

  private traverse(actor: Actor, command: Command, actions: number, p: Vec, v: Vec, forward: Vec) {
    const surface = actor.state.traversal;
    if (!surface) return false;
    const destination = surfaceRest(surface);
    const offset = delta(destination, p);
    if (surface.kind === 'zip') {
      const distance = magnitude(offset);
      if (distance < 0.95) {
        actor.body.setTranslation(destination, true);
        actor.state.traversal = { ...surface, kind: surface.normal.y > 0.5 ? 'perch' : 'wall', charge: 0, until: 0 };
        v.x = 0; v.y = 0; v.z = 0;
        actor.state.pose = surface.normal.y > 0.5 ? 'stand' : 'wall';
        return true;
      }
      if (this.tick >= surface.until || actions & Action.jump) {
        actor.state.traversal = undefined;
        return false;
      }
      const pull = scale(unit(offset), Math.min(56, 8 + distance * 11));
      v.x += (pull.x - v.x) * 0.32;
      v.y += (pull.y - v.y) * 0.32;
      v.z += (pull.z - v.z) * 0.32;
      actor.state.pose = 'swing';
      return true;
    }
    if (surface.kind === 'perch') {
      if ((actions & Action.jump || surface.charge) && !command.jumpHeld) {
        const launch = scale(forward, 23 + surface.charge * 23);
        v.x = launch.x; v.y = 15 + surface.charge * 12; v.z = launch.z;
        actor.state.traversal = undefined;
        actor.state.pose = 'air';
      } else {
        if (command.jumpHeld) actor.state.traversal = { ...surface, charge: clamp(surface.charge + STEP / 0.75, 0, 1) };
        v.x = 0; v.y = 0; v.z = 0;
        actor.state.pose = 'stand';
      }
      return true;
    }
    const { normal } = surface;
    if (actions & Action.jump) {
      v.x = normal.x * 19; v.y = 15; v.z = normal.z * 19;
      actor.state.traversal = undefined;
      actor.wallReady = this.tick + 12;
      actor.state.pose = 'air';
      return true;
    }
    const contact = this.cast(p, scale(normal, -1), 0.98);
    if (!contact || surface.until && this.tick > surface.until) {
      actor.state.traversal = undefined;
      actor.wallReady = this.tick + 12;
      return false;
    }
    const along = vec(normal.z, 0, -normal.x);
    const speed = 19;
    const adhesion = 1.6;
    v.x = along.x * command.x * speed - normal.x * adhesion;
    v.y = command.z * speed + GRAVITY * STEP;
    v.z = along.z * command.x * speed - normal.z * adhesion;
    actor.state.pose = 'wall';
    return true;
  }

  private moveHeldDash(actor: Actor, v: Vec, direction: Vec, grounded: boolean) {
    const { state } = actor;
    const dash = state.dash;
    if (!dash || !dash.mode && (dash.diveAt === undefined || this.tick < dash.diveAt)) return false;

    if (!dash.mode) {
      state.anchor = -1;
      state.traversal = undefined;
      state.combat = undefined;
      state.nextAttack = undefined;
    }
    if (grounded) {
      const friction = Math.exp(-2.2 * STEP);
      v.x *= friction;
      v.z *= friction;
      v.y = 0;
      const yaw = Math.hypot(v.x, v.z) > 0.5 ? Math.atan2(v.x, v.z) : dash.yaw;
      state.dash = { ...dash, dodgeUntil: Math.min(dash.dodgeUntil, this.tick), diveAt: undefined, mode: 'slide', yaw };
      state.pose = 'dodge';
    } else {
      let yaw = dash.yaw;
      const input = magnitude(direction);
      if (input > 0.1) {
        const turn = Math.atan2(direction.x, direction.z) - yaw;
        yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-2.8 * input * STEP));
        yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      }
      const forward = scale(heading(yaw), 64);
      v.x += (forward.x - v.x) * 0.24;
      v.z += (forward.z - v.z) * 0.24;
      v.y += (-27 - v.y) * 0.22;
      state.dash = { ...dash, dodgeUntil: Math.min(dash.dodgeUntil, this.tick), diveAt: undefined, mode: 'dive', yaw };
      state.pose = 'dive';
    }
    actor.body.setLinvel(v, true);
    return true;
  }

  private move(actor: Actor, command: Command, actions: number) {
    const { state, body } = actor;
    const p = body.translation();
    const v = body.linvel();
    const forward = heading(command.yaw);
    const right = vec(-forward.z, 0, forward.x);
    if (state.web && state.web.until <= this.tick) state.web = undefined;
    const slowdown = state.web ? 0.82 : 1;
    const wish = vec(forward.x * command.z + right.x * command.x, 0, forward.z * command.z + right.z * command.x);
    const direction = magnitude(wish) > 1 ? unit(wish) : wish;
    const ground = this.cast(p, vec(0, -1, 0), 10);
    const clearance = ground?.timeOfImpact ?? Infinity;
    const grounded = clearance <= 1.08 && v.y <= 1.5;
    const dash = state.dash;
    if (dash) {
      if (!command.dashHeld && dash.mode) {
        state.dash = { ...dash, mode: undefined, readyAt: Math.max(dash.readyAt, this.tick + 18) };
      } else if (dash.diveAt !== undefined && (!command.dashHeld || grounded)) {
        state.dash = { ...dash, diveAt: undefined };
      } else if (!dash.mode && this.tick >= dash.readyAt) {
        state.dash = undefined;
      }
    }
    this.updateLock(state, command, actions);
    if (actions & Action.dodge && state.web?.count !== WRAP_STACKS && !state.dash?.mode
      && (state.dash?.readyAt ?? 0) <= this.tick) {
      const aim = magnitude(direction) > 0.1 ? unit(direction) : forward;
      const speed = grounded ? 21 : clamp(Math.hypot(v.x, v.z), 53, 66);
      v.x = aim.x * speed; v.y = grounded ? 0 : Math.max(v.y, 2.5); v.z = aim.z * speed;
      state.dash = { dodgeUntil: this.tick + 12, readyAt: this.tick + 49, yaw: Math.atan2(aim.x, aim.z),
        diveAt: !grounded && command.dashHeld ? this.tick + DIVE_HOLD_TICKS : undefined };
      actor.wallReady = this.tick + 12;
      state.anchor = -1;
      state.traversal = undefined;
      state.combat = undefined;
      state.nextAttack = undefined;
      state.stunUntil = undefined;
      state.dragUntil = undefined;
    }
    if (state.web?.count === WRAP_STACKS && this.tick >= (state.dragUntil ?? 0)) {
      if (state.web.pin) {
        const pin = delta(state.web.pin, p);
        const distance = magnitude(pin);
        if (distance <= 0.8 || state.web.pinned) {
          const firstContact = !state.web.pinned;
          body.setTranslation(state.web.pin, true);
          body.setLinvel(vec(0, GRAVITY * STEP, 0), true);
          if (firstContact && !this.prediction) {
            state.web = { ...state.web, pinned: true };
            const shooter = this.actors.get(state.impact?.from ?? -1);
            if (shooter) this.damage(shooter, actor, 'web', 5, HIT_STUN, true);
          }
        } else body.setLinvel(scale(unit(pin), Math.min(34, distance * 18)), true);
      } else body.setLinvel(vec(0, Math.min(v.y, 0), 0), true);
      state.pose = 'hurt';
      return;
    }
    if (this.tick < (state.dragUntil ?? 0) && !this.invulnerable(actor)) {
      state.pose = 'hurt';
      return;
    }
    if (this.tick < (state.stunUntil ?? 0)) {
      state.pose = 'hurt';
      return;
    }
    if (this.moveHeldDash(actor, v, direction, grounded)) return;
    const dodging = (state.dash?.dodgeUntil ?? 0) > this.tick;
    if (this.mode !== 'roam') {
      if (!dodging) this.beginWebAction(actor, command, actions);
      if (actions & (Action.strike | Action.launch)) {
        state.nextAttack = { kind: actions & Action.launch ? 'launch' : 'strike', until: this.tick + 38 };
      }
      if (state.link && !dodging && state.link.kind !== 'pull' && !state.link.release) {
        state.pose = 'swing';
        return;
      }
      if (this.moveAttack(actor, command, p, v, grounded, dodging)) return;
    }

    if (actions & Action.zip && !dodging && actor.zip <= this.tick) {
      const target = zipTarget(aimPivot(p), heading(command.yaw, command.pitch), !!this.training);
      if (target) {
        const distance = magnitude(delta(target.p, p));
        state.traversal = { ...target, kind: 'zip', charge: 0, until: this.tick + Math.ceil((distance / 40 + 0.65) / STEP) };
        state.anchor = -1;
        actor.zip = this.tick + 48;
        // A simultaneous jump is for the next surface, not a zip cancel.
        actions &= ~Action.jump;
      }
    }

    if (command.swing && (!command.swingAirOnly || !grounded) && state.anchor < 0 && state.traversal?.kind !== 'zip' && state.traversal?.kind !== 'perch'
      && !dodging && (this.tick % 3 === state.seat % 3 || actions)) {
      const selected = swingAnchor(p, command.yaw, anchor => this.clear(p, anchor));
      if (selected) {
        state.anchor = selected.anchor.id;
        state.rope = selected.rope;
        state.traversal = undefined;
        const carry = 5 + Math.min(Math.max(0, -v.y) * 0.19, 6);
        v.x += forward.x * carry;
        v.z += forward.z * carry;
        if (grounded) v.y = 9;
      }
    }
    if (!command.swing) state.anchor = -1;

    if (state.anchor >= 0) {
      const anchor = anchors[state.anchor];
      if (magnitude(delta(anchor, p)) > state.rope + 42 || !this.clear(p, anchor)) {
        state.anchor = -1;
      } else {
        const automaticReel = 10 + Math.max(0, 5 - clearance) * 2.4;
        state.rope = Math.max(Math.min(ROPE_MIN, state.rope), state.rope - automaticReel * STEP);
        const drive = magnitude(direction) > 0.1 ? direction : scale(forward, 0.3);
        const swing = swingVelocity(p, v, anchor, state.rope, drive, STEP);
        v.x = swing.x; v.y = swing.y; v.z = swing.z;
        if (clearance < 3.6 && v.y < 0) {
          const timeToFloor = Math.max(0.06, (clearance - 1.25) / -v.y);
          v.y += Math.min(-v.y, -v.y * STEP / timeToFloor * 1.9);
        }
      }
    }

    if (!grounded && state.anchor < 0 && !state.traversal && actor.wallReady <= this.tick
      && v.y > -16 && magnitude(direction) > 0.2) {
      const wall = [unit(direction), right, scale(right, -1)]
        .map(ray => this.world.castRayAndGetNormal(new RAPIER.Ray(p, ray), 0.74, true, STATIC))
        .find(hit => hit && Math.abs(hit.normal.y) < 0.2);
      if (wall && dot(direction, wall.normal) < 0.25) {
        state.traversal = { kind: 'wall', p, normal: wall.normal, until: this.tick + 68, charge: 0 };
      }
    }

    const traversing = this.traverse(actor, command, actions, p, v, forward);
    if (!traversing) {
      if (grounded && state.anchor < 0 && !dodging) {
        const blend = 1 - Math.exp(-(magnitude(wish) > 0.05 ? 15 : 19) * STEP);
        v.x += (direction.x * 20 * slowdown - v.x) * blend;
        v.z += (direction.z * 20 * slowdown - v.z) * blend;
        if (actions & Action.jump) v.y = 15;
      } else if (state.anchor < 0) {
        const input = magnitude(direction);
        if (input > 0.001) {
          // Steer the horizontal velocity directly. With no input, carry the
          // momentum from a swing release, jump, or knockback.
          const speed = Math.max(24 * input * slowdown, Math.hypot(v.x, v.z));
          const response = dodging ? 3.5 : 7;
          const blend = 1 - Math.exp(-response * input * STEP);
          v.x += (direction.x * speed / input - v.x) * blend;
          v.z += (direction.z * speed / input - v.z) * blend;
        }
      }
      state.pose = dodging ? 'dodge' : state.anchor >= 0 ? 'swing'
        : !grounded || v.y > 2 ? 'air' : Math.hypot(v.x, v.z) > 1.25 ? 'run' : 'stand';
    }
    const speed = magnitude(v);
    if (speed > 72 * slowdown) {
      const capped = scale(v, 72 * slowdown / speed);
      v.x = capped.x; v.y = capped.y; v.z = capped.z;
    }

    body.setLinvel(v, true);
  }

  private faceMovement(actor: Actor) {
    const { state } = actor;
    const wallNormal = state.traversal?.kind === 'wall' ? state.traversal.normal : undefined;
    const speed = Math.hypot(state.v.x, state.v.z);
    const attacking = !!state.link && !state.link.release || !!state.combat && this.tick < state.combat.end && state.pose === 'strike';
    const target = attacking ? this.opponent(state.link?.target ?? state.combat?.target) : undefined;
    const offset = target ? delta(target.p, state.p) : undefined;
    if (speed < 1.15 && !wallNormal && !attacking) return;
    const desired = offset && Math.hypot(offset.x, offset.z) > 0.25 ? Math.atan2(offset.x, offset.z)
      : attacking ? actor.command.yaw : wallNormal ? Math.atan2(-wallNormal.x, -wallNormal.z) : Math.atan2(state.v.x, state.v.z);
    const difference = Math.atan2(Math.sin(desired - state.yaw), Math.cos(desired - state.yaw));
    const yaw = state.yaw + difference * (1 - Math.exp(-15 * STEP));
    state.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  }

  private invulnerable(actor: Actor) {
    return (actor.state.dash?.dodgeUntil ?? 0) > this.tick && !actor.state.dash?.mode;
  }

  private canHit(actor: Actor) {
    return actor.state.hp > 0 && actor.safe <= this.tick && !this.invulnerable(actor);
  }

  private setVelocity(actor: Actor, velocity: Vec) {
    actor.body.setLinvel(velocity, true);
    actor.state.v = velocity;
  }

  private stagger(actor: Actor, ticks: number) {
    actor.webRequests = 0;
    actor.state.anchor = -1;
    actor.state.traversal = undefined;
    actor.state.combat = undefined;
    actor.state.nextAttack = undefined;
    actor.state.link = undefined;
    actor.state.stunUntil = Math.max(actor.state.stunUntil ?? 0, this.tick + ticks);
    actor.state.pose = 'hurt';
    actor.wallReady = this.tick + ticks;
  }

  private damage(attacker: Actor, target: Actor, kind: Attack, amount: number, stun: number, preserveWrap = false) {
    if (!this.canHit(target)) return false;
    if (!preserveWrap) {
      target.state.web = undefined;
      this.throws.delete(target.state.seat);
    }
    target.state.dragUntil = undefined;
    this.stagger(target, stun);
    target.state.impact = { kind, at: this.tick, from: attacker.state.seat };
    target.lastHit = { seat: attacker.state.seat, expires: this.tick + 240 };
    if (this.training && attacker.state.seat === TRAINING_SEATS.player) {
      this.training.lastTarget = target.state.seat;
      this.training.lastDamage = amount;
      this.training.damage += amount;
      if (target.bot) this.training.sparring = true;
    }
    target.state.hp = Math.max(0, target.state.hp - amount);
    if (!target.state.hp) this.knockout(target, attacker.state.seat);
    return true;
  }

  private resolveAttacks() {
    const hits: { attacker: Actor; target: Actor; kind: 'strike' | 'launch' }[] = [];
    for (const attacker of this.actors.values()) {
      const attack = attacker.state.combat;
      if (!attack?.hit || attack.hit > this.tick || !attacker.state.hp) continue;
      const target = attack.target === undefined ? undefined : this.actors.get(attack.target);
      const p = attacker.state.p;
      const confirmed = !!target && this.canHit(target) && magnitude(delta(target.state.p, p)) <= ATTACKS[attack.kind].range
        && this.clear(p, target.state.p);
      attacker.state.combat = { ...attack, hit: 0, confirmed };
      if (confirmed && target) hits.push({ attacker, target, kind: attack.kind });
    }
    for (const { attacker, target, kind } of hits) {
      if (!this.damage(attacker, target, kind, ATTACKS[kind].damage, HIT_STUN)) continue;
      const offset = unit(delta(target.state.p, attacker.state.p));
      const aerial = !this.cast(target.state.p, vec(0, -1, 0), 1.45);
      const lift = kind === 'launch' ? 19 : aerial ? 7 : 1.5;
      this.setVelocity(target, vec(offset.x * 3, lift, offset.z * 3));
      if (kind === 'launch') {
        const v = attacker.body.linvel();
        this.setVelocity(attacker, vec(v.x, Math.max(v.y, 18), v.z));
      }
    }
  }

  private wallPin(position: Vec, flight: Vec) {
    const yaw = Math.atan2(flight.x, flight.z);
    let pin: Vec | undefined;
    let best = Infinity;
    for (const step of [0, -1, 1, -2, 2, -3, 3, 4]) {
      const direction = heading(yaw + step * Math.PI / 4);
      const hit = this.world.castRayAndGetNormal(new RAPIER.Ray(position, direction), 8, true, STATIC);
      if (hit && Math.abs(hit.normal.y) < 0.2) {
        const score = hit.timeOfImpact + Math.abs(step) * 0.7;
        if (score < best) {
          best = score;
          pin = vec(position.x + direction.x * hit.timeOfImpact + hit.normal.x * 0.56, position.y,
            position.z + direction.z * hit.timeOfImpact + hit.normal.z * 0.56);
        }
      }
    }
    return pin;
  }

  private landWeb(shot: Shot, target: Actor) {
    if (!this.canHit(target)) return;
    const { state } = target;
    const count = Math.min(WRAP_STACKS, (state.web?.count ?? 0) + 1);
    if (state.web?.count === WRAP_STACKS) return;
    const pin = count === WRAP_STACKS ? this.wallPin(state.p, shot.v) : undefined;
    state.web = { count, until: this.tick + WRAP_TICKS, pin };
    if (this.training && shot.seat === TRAINING_SEATS.player) {
      this.training.lastTarget = state.seat;
      if (target.bot) this.training.sparring = true;
    }
    if (count === 1) this.setVelocity(target, scale(target.body.linvel(), 0.82));
    if (count === WRAP_STACKS) {
      this.stagger(target, HIT_STUN);
      state.impact = { kind: 'web', at: this.tick, from: shot.seat };
      this.setVelocity(target, pin ? scale(unit(delta(pin, state.p)), 30) : vec());
    }
  }

  private advanceShots() {
    this.shots = this.shots.filter(shot => {
      if (shot.expires <= this.tick) return false;
      const target = this.opponent(shot.target);
      if (target && this.clear(shot.p, target.p)) {
        const desired = scale(unit(delta(target.p, shot.p)), SHOT_SPEED);
        shot.v = scale(unit(vec(shot.v.x + (desired.x - shot.v.x) * 0.14,
          shot.v.y + (desired.y - shot.v.y) * 0.14, shot.v.z + (desired.z - shot.v.z) * 0.14)), SHOT_SPEED);
      }
      const ray = unit(shot.v);
      const distance = SHOT_SPEED * STEP;
      const wall = this.cast(shot.p, ray, distance);
      let nearest: Actor | undefined;
      let closest = wall?.timeOfImpact ?? distance + 0.01;
      for (const actor of this.actors.values()) {
        if (actor.state.seat === shot.seat || !actor.state.hp) continue;
        const offset = delta(actor.state.p, shot.p);
        const along = dot(offset, ray);
        const radiusSquared = 0.86 ** 2 - (dot(offset, offset) - along * along);
        if (radiusSquared < 0 || along < 0) continue;
        const contact = Math.max(0, along - Math.sqrt(radiusSquared));
        if (contact < closest) { nearest = actor; closest = contact; }
      }
      if (nearest) this.landWeb(shot, nearest);
      if (nearest || wall) return false;
      shot.p = vec(shot.p.x + ray.x * distance, shot.p.y + ray.y * distance, shot.p.z + ray.z * distance);
      return true;
    });
  }

  private orbitSlam(attacker: Actor, target: Actor, link: WebLink, origin: Vec) {
    const forward = heading(link.yaw);
    const age = this.tick - link.start;
    const windup = link.style === 'above' ? 13 : 28;
    const progress = clamp(age / windup, 0, 1);
    if (progress === 1) {
      attacker.state.link = { ...link, release: this.tick };
      this.throws.set(target.state.seat, { attacker: attacker.state.seat, at: this.tick, until: link.until,
        yaw: link.yaw, forward: link.style === 'front' });
      const speed = link.style === 'front' ? 45 : link.style === 'below' ? 9 : 0;
      const lift = link.style === 'front' ? 7 : -43;
      this.setVelocity(target, vec(forward.x * speed, lift, forward.z * speed));
      return;
    }
    const angle = progress * (link.style === 'below' ? Math.PI * 1.65 : Math.PI * -1.5);
    const side = link.style === 'front' ? Math.sin(angle) * 3 : 0;
    const ahead = link.style === 'above' ? 1.7 : Math.cos(angle) * 3;
    const height = link.style === 'below' ? -Math.cos(angle) * 3.4 : link.style === 'above' ? 2.5 : 0.45;
    const goal = vec(origin.x + forward.x * ahead - forward.z * side, Math.max(1.0, origin.y + height),
      origin.z + forward.z * ahead + forward.x * side);
    const offset = delta(goal, target.body.translation());
    this.setVelocity(target, scale(unit(offset), Math.min(65, magnitude(offset) * 24)));
  }

  private advanceWebLinks() {
    const driven = new Set<number>();
    for (const attacker of this.actors.values()) {
      const { state } = attacker;
      const link = state.link;
      if (!link) continue;
      const opponent = this.opponent(link.target);
      if (!opponent || link.release || link.until <= this.tick) {
        state.link = undefined;
        continue;
      }
      const target = this.actors.get(link.target);
      const origin = attacker.body.translation();
      const destination = target?.body.translation() ?? opponent.p;
      const offset = delta(destination, origin);
      const distance = magnitude(offset);
      if (link.kind === 'slam' && opponent.web?.count !== WRAP_STACKS) {
        state.link = undefined;
        continue;
      }
      const attackerDodges = this.invulnerable(attacker);
      const defenderDodges = target ? this.invulnerable(target)
        : (opponent.dash?.dodgeUntil ?? 0) > this.tick && !opponent.dash?.mode;
      if (attackerDodges || defenderDodges || !this.clear(origin, destination)
        || driven.has(state.seat) || driven.has(link.target)) {
        state.link = undefined;
        if (link.kind === 'zip' && !attackerDodges && !state.dash?.mode) this.setVelocity(attacker, scale(attacker.body.linvel(), 0.15));
        if (target) {
          target.state.dragUntil = undefined;
          if (link.kind !== 'zip' && !defenderDodges && !opponent.dash?.mode) this.setVelocity(target, scale(target.body.linvel(), 0.15));
          if (distance <= 4.25 && attackerDodges !== defenderDodges) {
            this.stagger(attackerDodges ? target : attacker, HIT_STUN);
          }
        }
        continue;
      }
      if (link.kind === 'slam') {
        if (target) {
          target.state.dragUntil = this.tick + 5;
          driven.add(link.target);
          if (target.state.web && (target.state.web.pin || target.state.web.until < link.until)) {
            target.state.web = { ...target.state.web, until: Math.max(target.state.web.until, link.until), pin: undefined, pinned: undefined };
          }
          this.setVelocity(attacker, vec(0, GRAVITY * STEP, 0));
          this.orbitSlam(attacker, target, link, origin);
        }
        continue;
      }

      if (distance <= 2.7) {
        // Keep the first tap's zip available long enough to recognize a wrapped-target double tap.
        if (link.kind === 'zip' && state.lock === link.target && opponent.web?.count === WRAP_STACKS && this.tick - link.start < 38) {
          this.setVelocity(attacker, vec(0, GRAVITY * STEP, 0));
          continue;
        }
        if (target) {
          target.state.dragUntil = undefined;
          if (this.damage(attacker, target, 'pull', 5, HIT_STUN)) {
            this.setVelocity(target, vec(0, Math.max(0, origin.y - destination.y) * 1.5, 0));
            if (link.kind === 'zip') this.setVelocity(attacker, scale(attacker.body.linvel(), 0.16));
          }
        } else if (link.kind === 'zip') this.setVelocity(attacker, scale(attacker.body.linvel(), 0.16));
        state.link = undefined;
        continue;
      }

      const velocity = scale(unit(offset), clamp((distance - 1.6) * 10, 12, 66));
      if (link.kind === 'zip') {
        driven.add(state.seat);
        this.setVelocity(attacker, velocity);
        state.pose = 'swing';
      } else if (target) {
        target.state.anchor = -1;
        target.state.traversal = undefined;
        target.state.dragUntil = this.tick + 5;
        if (target.state.web?.pin) target.state.web = { ...target.state.web, pin: undefined, pinned: undefined };
        driven.add(link.target);
        this.setVelocity(target, scale(velocity, -1));
      }
    }
  }

  private resolveSlams() {
    for (const [seat, thrown] of this.throws) {
      const target = this.actors.get(seat);
      const attacker = this.actors.get(thrown.attacker);
      if (!attacker || !target || !target.state.hp || target.state.web?.count !== WRAP_STACKS || thrown.until <= this.tick) {
        this.throws.delete(seat);
        continue;
      }
      target.state.dragUntil = this.tick + 5;
      if (this.tick - thrown.at < 4) continue;
      const floor = this.cast(target.state.p, vec(0, -1, 0), 1.12);
      const wall = thrown.forward ? this.cast(target.state.p, heading(thrown.yaw), 0.65) : null;
      if (!floor && !wall) continue;
      this.throws.delete(seat);
      this.damage(attacker, target, 'slam', 20, 30);
      this.setVelocity(target, vec());
    }
  }

  private knockout(target: Actor, seat: number) {
    const attacker = this.actors.get(seat);
    if (attacker && attacker !== target) attacker.state.kills++;
    target.state.hp = 0;
    this.throws.delete(target.state.seat);
    target.state.deaths++;
    target.state.anchor = -1;
    target.state.traversal = undefined;
    target.state.dash = undefined;
    target.state.lock = undefined;
    target.state.combat = undefined;
    target.state.nextAttack = undefined;
    target.state.web = undefined;
    target.state.link = undefined;
    target.state.dragUntil = undefined;
    target.state.respawn = this.tick + (this.training ? 60 : 145);
    target.body.setEnabled(false);
    if (this.training && target.bot) this.training.sparring = false;
    this.feed.push({ tick: this.tick, attacker: attacker?.state.seat ?? 0, target: target.state.seat });
    if (this.feed.length > 7) this.feed.shift();
  }

  private respawn(actor: Actor) {
    const state = actor.state;
    const p = this.training ? trainingSpawns[state.seat - 1] : spawns[(state.seat - 1 + state.deaths) % spawns.length];
    actor.body.setTranslation(p, true);
    actor.body.setLinvel(vec(), true);
    actor.body.setEnabled(true);
    state.p = p;
    state.v = vec();
    state.hp = 100;
    state.respawn = 0;
    state.pose = 'air';
    state.anchor = -1;
    state.traversal = undefined;
    state.dash = undefined;
    state.lock = undefined;
    state.combat = undefined;
    state.nextAttack = undefined;
    state.link = undefined;
    state.web = undefined;
    state.dragUntil = undefined;
    state.webReady = undefined;
    state.pullReady = undefined;
    state.impact = undefined;
    state.stunUntil = undefined;
    actor.safe = this.training ? 0 : this.tick + 95;
    actor.lastHit = null;
  }

  private updateTraining() {
    if (!this.training) return;
    const player = this.actors.get(TRAINING_SEATS.player);
    const bot = this.actors.get(TRAINING_SEATS.bot);
    if (player && bot && player.state.hp > 0 && bot.state.hp > 0
      && magnitude(delta(bot.state.p, player.state.p)) <= 8) this.training.sparring = true;
    const dummy = this.actors.get(TRAINING_SEATS.dummy);
    if (dummy?.lastHit && dummy.state.hp > 0 && !dummy.state.web && (dummy.state.dragUntil ?? 0) <= this.tick
      && dummy.lastHit.expires - 60 <= this.tick) this.respawn(dummy);
  }

  step() {
    if (this.winners) return;
    this.tick++;
    this.updateTraining();
    const states = [...this.actors.values()].map(actor => actor.state);
    const sparringOpponent = this.training ? states.filter(state => state.seat === TRAINING_SEATS.player) : states;
    for (const actor of this.actors.values()) {
      const state = actor.state;
      if (state.respawn && state.respawn <= this.tick && !this.prediction) this.respawn(actor);
      const dummy = this.training && state.seat === TRAINING_SEATS.dummy;
      const controlledBySimulation = actor.bot || dummy;
      let command = !controlledBySimulation && this.tick - actor.lastTick <= 62 ? actor.command
        : idle(controlledBySimulation ? state.yaw : actor.command.yaw);
      if (actor.bot && (!this.training || this.training.sparring)) command = botCommand(state, sparringOpponent, this.tick);
      const actions = controlledBySimulation ? command.actions : actor.actions;
      actor.actions = 0;
      if (!state.respawn) this.move(actor, command, actions);
      state.ack = actor.command.seq;
    }
    if (this.mode !== 'roam') this.advanceWebLinks();
    this.world.step();
    for (const actor of this.actors.values()) {
      const state = actor.state;
      state.p = actor.body.translation();
      state.v = actor.body.linvel();
      if (!state.respawn) this.faceMovement(actor);
      if (state.respawn || this.prediction) continue;
      if (Math.abs(state.p.x) > LIMIT || Math.abs(state.p.z) > LIMIT || state.p.y < -8) {
        if (this.mode === 'roam') this.respawn(actor);
        else this.knockout(actor, actor.lastHit && actor.lastHit.expires >= this.tick ? actor.lastHit.seat : 0);
      }
    }
    if (!this.prediction && this.mode !== 'roam') {
      this.resolveAttacks();
      this.advanceShots();
      this.resolveSlams();
      if (!this.training) {
        const top = Math.max(0, ...states.map(state => state.kills));
        if (top >= KILL_LIMIT || this.tick >= ROUND_TICKS) this.winners = states.filter(s => s.kills === top).map(s => s.seat);
      }
    }
  }

  fighter(seat: number) { return this.actors.get(seat)?.state; }

  frame(): Frame {
    return { tick: this.tick, left: Math.max(0, ROUND_TICKS - this.tick),
      fighters: [...this.actors.values()].map(actor => ({ ...actor.state })),
      winners: this.winners, shots: this.shots.map(({ id, p, v }) => ({ id, p, v })), feed: [...this.feed],
      training: this.training ? { ...this.training } : undefined };
  }

  dispose() { this.world.free(); }
}
