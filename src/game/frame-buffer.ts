import { clamp, STEP, type Fighter, type Frame, type Vec } from './types.ts';

const TICK_MS = STEP * 1000;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function blendVector(a: Vec, b: Vec, t: number): Vec {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) };
}

export function blendFighter(a: Fighter, b: Fighter, t: number, maxDistance: number): Fighter {
  if (a.respawn !== b.respawn || Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y, a.p.z - b.p.z) > maxDistance) return b;
  const turn = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
  return { ...(t < 0.5 ? a : b), yaw: a.yaw + turn * t, p: blendVector(a.p, b.p, t), v: blendVector(a.v, b.v, t) };
}

type Sample = { frame: Frame; arrival: number };

export class FrameBuffer {
  private readonly samples: Sample[] = [];
  private renderedTick = -Infinity;

  push(frame: Frame, arrival: number, maxGap = 900) {
    const last = this.samples.at(-1);
    if (last && frame.tick < last.frame.tick) return;
    if (last && frame.tick === last.frame.tick) {
      last.frame = frame;
      return;
    }
    if (last && arrival - last.arrival > maxGap) {
      this.samples.length = 0;
      this.renderedTick = -Infinity;
    }
    this.samples.push({ frame, arrival });
    if (this.samples.length > 16) this.samples.shift();
  }

  get latestArrival() { return this.samples.at(-1)?.arrival ?? -Infinity; }

  sample(now: number, delayTicks: number): Frame | undefined {
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!first || !last) return;
    if (first === last) return first.frame;
    // Use the least delayed sample as a clock reference, rather than moving
    // the render clock each time a snapshot arrives a few milliseconds late.
    let origin = Infinity;
    for (const sample of this.samples) origin = Math.min(origin, sample.arrival - sample.frame.tick * TICK_MS);
    const target = clamp((now - origin) / TICK_MS - delayTicks, first.frame.tick, last.frame.tick);
    this.renderedTick = Math.max(this.renderedTick, target);
    const after = this.samples.findIndex(sample => sample.frame.tick >= this.renderedTick);
    if (after <= 0) return after === 0 ? first.frame : last.frame;
    const a = this.samples[after - 1].frame;
    const b = this.samples[after].frame;
    const ticks = b.tick - a.tick;
    const fraction = clamp((this.renderedTick - a.tick) / ticks, 0, 1);
    const maxDistance = Math.max(3, ticks * STEP * 100);
    const visibleFrame = fraction < 0.5 ? a : b;
    const otherFrame = visibleFrame === a ? b : a;
    const shots = visibleFrame.shots?.map(shot => {
      const other = otherFrame.shots?.find(candidate => candidate.id === shot.id);
      return other ? { ...shot, p: blendVector(shot.p, other.p, visibleFrame === a ? fraction : 1 - fraction) } : shot;
    });
    return { ...last.frame, shots, training: visibleFrame.training, tick: Math.floor(this.renderedTick), fighters: b.fighters.map(next => {
      const prev = a.fighters.find(fighter => fighter.seat === next.seat);
      return prev ? blendFighter(prev, next, fraction, maxDistance) : next;
    }) };
  }
}
