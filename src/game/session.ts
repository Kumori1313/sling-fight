import { MatchTransport } from '../online/transport.ts';
import type { Result, Room } from '../online/hub.ts';
import type { Simulation } from './simulation.ts';
import { Action, STEP, delta, magnitude, scale, vec, type Command, type Fighter, type Frame, type Mode, type Player } from './types.ts';
import { blendFighter, FrameBuffer } from './frame-buffer.ts';
import { COMBAT_ACTIONS } from './combat.ts';
import { TRAINING_SEATS } from './city.ts';

export function matchResult(frame: Frame): Result {
  return {
    winners: frame.winners ?? [],
    scores: frame.fighters.map(({ seat, name, kills, deaths }) => ({ seat, name, kills, deaths }))
      .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.seat - b.seat),
  };
}

const replayable = Action.jump | Action.zip | Action.dodge | COMBAT_ACTIONS;

type Hooks = {
  status: (text: string, online: boolean) => void;
  result: (result: Result) => void;
  error: (message: string) => void;
};

export class Session {
  private worker?: Worker;
  private prediction?: Simulation;
  private transport?: MatchTransport;
  private latest?: Frame;
  private readonly history = new FrameBuffer();
  private commands: Command[] = [];
  private newActions = 0;
  private accumulator = 0;
  private ended = false;
  private finishing = false;
  private predictedBefore?: Fighter;
  private correction = vec();
  private localReady = false;
  private relay = false;
  private room?: Room;
  private closed = false;

  constructor(readonly mode: Mode, readonly local: Player, readonly hooks: Hooks, room?: Room, actor?: string, botCount = 4) {
    this.room = room;
    const host = !room || room.host_id === actor;
    if (room && actor) {
      this.transport = new MatchTransport(room, actor, {
        command: (seat, command) => this.worker?.postMessage({ type: 'input', seat, command }),
        ability: (seat, ability) => this.worker?.postMessage({ type: 'action', seat, seq: ability.seq, actions: ability.bits }),
        frame: frame => this.receive(frame, false),
        reconnect: seat => this.worker?.postMessage({ type: 'reconnect', seat }),
        state: (status, connected) => {
          this.relay = status === 'Supabase relay';
          hooks.status(status, connected);
        },
        result: result => this.finish(result),
      });
    }
    if (host) {
      const players = room ? room.members.map(member => ({ seat: member.seat, name: member.display_name })) : [local];
      if (mode === 'bots') {
        const names = ['Vesper', 'Torque', 'Rook', 'Switch', 'Trace', 'Fuse'];
        players.push(...names.slice(0, botCount).map((name, i) => ({ name, seat: i + 2 })));
      } else if (mode === 'training') {
        players.push({ seat: TRAINING_SEATS.dummy, name: 'Training dummy' }, { seat: TRAINING_SEATS.bot, name: 'Sparring bot' });
      }
      this.worker = new Worker(new URL('./simulation-worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<Frame | { error: string }>) => {
        if ('error' in data) hooks.error(data.error);
        else {
          this.localReady = true;
          this.receive(data, true);
        }
      };
      this.worker.onerror = event => hooks.error(event.message || 'Could not start the simulation worker.');
      this.worker.postMessage({ type: 'start', mode, players });
    } else {
      void import('./simulation.ts').then(async ({ loadPhysics, Simulation }) => {
        await loadPhysics();
        if (this.closed) return;
        this.prediction = new Simulation('online', [local], true);
        const initial = this.latest?.fighters.find(f => f.seat === local.seat);
        if (initial && this.latest) {
          this.prediction.observe(this.latest.fighters);
          this.prediction.restore(initial, this.latest.tick);
        }
      }).catch(() => hooks.error('Could not load local physics.'));
    }
  }

  private receive(frame: Frame, authoritative: boolean) {
    if (this.closed) return;
    this.latest = frame;
    this.history.push(frame, performance.now(), authoritative ? 250 : 1050);
    if (authoritative) {
      this.transport?.hostFrame(frame);
      this.transport?.pump(performance.now());
    } else {
      const state = frame.fighters.find(f => f.seat === this.local.seat);
      if (state && this.prediction) {
        const before = this.prediction.fighter(state.seat);
        this.commands = this.commands.filter(command => command.seq > state.ack);
        this.prediction.observe(frame.fighters);
        this.prediction.restore(state, frame.tick);
        this.predictedBefore = state;
        for (const command of this.commands.slice(-20)) {
          this.prediction.submit(this.local.seat, command);
          if ((command.actions & replayable) && command.seq > state.actionAck) {
            this.prediction.ability(this.local.seat, command.seq, command.actions & replayable);
          }
          this.advancePrediction();
        }
        const after = this.prediction.fighter(state.seat);
        if (before && after && !before.respawn && !after.respawn) {
          const difference = delta(before.p, after.p);
          if (magnitude(difference) > 8) this.correction = vec();
          else {
            const residual = vec(this.correction.x + difference.x, this.correction.y + difference.y, this.correction.z + difference.z);
            const length = magnitude(residual);
            this.correction = length > 5 ? scale(residual, 5 / length) : residual;
          }
        } else this.correction = vec();
      }
    }
    if (frame.winners && !this.ended && !this.finishing) {
      const result = matchResult(frame);
      if (authoritative && this.transport) {
        this.finishing = true;
        this.transport.finish(result);
      } else if (authoritative) {
        this.finish(result);
      } else {
        this.publishResult(result);
      }
    }
  }

  private publishResult(result: Result) {
    if (this.ended) return;
    this.ended = true;
    this.hooks.result(result);
  }

  private finish(result: Result) {
    this.publishResult(result);
    this.transport?.close();
    this.worker?.terminate();
  }

  get hasFrame() { return !!this.latest; }
  get finished() { return this.ended; }

  updateRoom(room: Room) {
    const old = this.room;
    this.room = room;
    for (const member of old?.members ?? []) {
      if (!room.members.some(current => current.seat === member.seat)) this.worker?.postMessage({ type: 'remove', seat: member.seat });
    }
    this.transport?.update(room);
    if (room.status === 'finished' && room.sling_result) this.finish(room.sling_result);
  }

  pause(paused: boolean) {
    if (this.mode !== 'online') this.worker?.postMessage({ type: 'pause', paused });
  }

  update(time: number, dt: number, command: Command) {
    this.transport?.pump(time);
    if (this.ended || this.closed) return;
    this.newActions |= command.actions;
    this.accumulator = Math.min(this.accumulator + dt, STEP * 4);
    if (this.accumulator < STEP) return;
    this.accumulator -= STEP;
    if (this.localReady) {
      this.worker?.postMessage({ type: 'input', seat: this.local.seat, command });
      if (this.newActions) this.worker?.postMessage({ type: 'action', seat: this.local.seat, seq: command.seq, actions: this.newActions });
    } else if (!this.worker) {
      command = { ...command, actions: this.newActions };
      this.transport?.input(command);
      if (this.prediction && this.latest && time - this.history.latestArrival < 1400) {
        const hasAction = command.actions & replayable;
        for (let count = 0; count < 4; count++) {
          this.prediction.submit(this.local.seat, command);
          if (hasAction && count === 0) this.prediction.ability(this.local.seat, command.seq, hasAction);
          this.advancePrediction();
          this.commands.push(command);
          if (this.accumulator < STEP) break;
          this.accumulator -= STEP;
        }
        if (this.commands.length > 36) this.commands.splice(0, this.commands.length - 36);
      }
    }
    this.newActions = 0;
  }

  private advancePrediction() {
    const state = this.prediction?.fighter(this.local.seat);
    if (state) this.predictedBefore = { ...state };
    this.prediction?.step();
  }

  scene(now: number, dt: number): { frame?: Frame; local?: Fighter; localTick?: number } {
    const frame = this.history.sample(now, this.worker ? 1.35 : this.relay ? 15 : 6);
    const state = this.latest?.fighters.find(fighter => fighter.seat === this.local.seat);
    if (!state || !frame) return { frame };
    const buffered = frame.fighters.find(fighter => fighter.seat === state.seat) ?? state;
    const predicted = this.prediction?.fighter(state.seat);
    if (!predicted || state.respawn || now - this.history.latestArrival >= 1400) return { frame, local: buffered };
    const local = this.predictedBefore
      ? blendFighter(this.predictedBefore, predicted, Math.min(1, this.accumulator / STEP), 3) : predicted;
    this.correction = scale(this.correction, Math.exp(-15 * dt));
    return { frame, localTick: this.prediction?.tick, local: { ...state, p: vec(local.p.x + this.correction.x, local.p.y + this.correction.y, local.p.z + this.correction.z),
      v: local.v, yaw: local.yaw, pose: local.pose,
      anchor: local.anchor, rope: local.rope, traversal: local.traversal, dash: local.dash,
      lock: local.lock, combat: local.combat, link: local.link } };
  }

  close() {
    this.closed = true;
    this.transport?.close();
    this.worker?.terminate();
    this.prediction?.dispose();
  }
}
