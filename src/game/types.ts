import type { Traversal } from './traversal.ts';

export type Vec = { x: number; y: number; z: number };

export const Action = {
  jump: 1, zip: 2, dodge: 4, strike: 8, launch: 16, web: 32, pull: 64,
  lock: 128, lockLeft: 256, lockRight: 512, yank: 1024, slam: 2048,
} as const;
export const STEP = 1 / 60;
export const ROUND_TICKS = 5 * 60 * 60;
export const KILL_LIMIT = 15;
export const MAX_PLAYERS = 7;

export type Mode = 'roam' | 'bots' | 'training' | 'online';
export type Player = { seat: number; name: string };
export type Command = {
  seq: number;
  x: number;
  z: number;
  yaw: number;
  pitch: number;
  swing: boolean;
  swingAirOnly?: boolean;
  jumpHeld?: boolean;
  dashHeld?: boolean;
  webHeld?: boolean;
  actions: number;
};
export type Dash = {
  dodgeUntil: number;
  readyAt: number;
  yaw: number;
  diveAt?: number;
  mode?: 'dive' | 'slide';
};
export type Attack = 'strike' | 'launch' | 'pull' | 'web' | 'slam';
export type WebLink = {
  target: number;
  kind: 'zip' | 'pull' | 'slam';
  start: number;
  until: number;
  yaw: number;
  style?: 'below' | 'front' | 'above';
  release?: number;
};
export type WebWrap = { count: number; until: number; pin?: Vec; pinned?: boolean };
export type Combat = {
  kind: 'strike' | 'launch';
  target?: number;
  count: number;
  start: number;
  hit: number;
  end: number;
  confirmed?: boolean;
};
export type Fighter = Player & {
  p: Vec;
  v: Vec;
  yaw: number;
  hp: number;
  kills: number;
  deaths: number;
  anchor: number;
  rope: number;
  traversal?: Traversal;
  dash?: Dash;
  lock?: number;
  combat?: Combat;
  nextAttack?: { kind: 'strike' | 'launch'; until: number };
  link?: WebLink;
  web?: WebWrap;
  dragUntil?: number;
  webReady?: number;
  pullReady?: number;
  impact?: { kind: Attack; at: number; from: number };
  stunUntil?: number;
  pose: 'stand' | 'run' | 'air' | 'swing' | 'wall' | 'strike' | 'dive' | 'dodge' | 'hurt';
  respawn: number;
  ack: number;
  actionAck: number;
};
export type Frame = {
  tick: number;
  left: number;
  fighters: Fighter[];
  winners: number[] | null;
  shots?: { id: number; p: Vec; v: Vec }[];
  training?: { damage: number; lastDamage: number; lastTarget: number; sparring: boolean };
  feed: { tick: number; attacker: number; target: number }[];
};

export function idle(yaw = 0): Command {
  return { seq: 0, x: 0, z: 0, yaw, pitch: 0, swing: false, actions: 0 };
}
export const vec = (x = 0, y = 0, z = 0): Vec => ({ x, y, z });
export const delta = (a: Vec, b: Vec): Vec => vec(a.x - b.x, a.y - b.y, a.z - b.z);
export const magnitude = (v: Vec) => Math.hypot(v.x, v.y, v.z);
export const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y + a.z * b.z;
export const scale = (v: Vec, k: number) => vec(v.x * k, v.y * k, v.z * k);
export const unit = (v: Vec) => scale(v, 1 / (magnitude(v) || 1));
export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const heading = (yaw: number, pitch = 0) => vec(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
