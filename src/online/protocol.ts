import { Action, type Command, type Fighter, type Frame, type Vec } from '../game/types.ts';
import { ATTACK_NAMES, MAX_COMBO } from '../game/combat.ts';

export const VERSION = 2;
export type Ability = { seq: number; bits: number };
export type Packet =
  | { v: typeof VERSION; kind: 'input'; command: Command; abilities: Ability[] }
  | { v: typeof VERSION; kind: 'ability'; ability: Ability }
  | { v: typeof VERSION; kind: 'frame'; frame: Frame };

const validNumber = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const validInt = (value: unknown, min: number, max: number): value is number =>
  validNumber(value, min, max) && Number.isInteger(value);
const actionMask = Object.values(Action).reduce((mask, bit) => mask | bit, 0);
const tick = (value: unknown) => validInt(value, 0, 20000);
const seat = (value: unknown) => validInt(value, 1, 7);

function ability(value: Ability) {
  return !!value && validInt(value.seq, 0, 1e9) && validInt(value.bits, 1, actionMask);
}
function command(value: Command) {
  return !!value && validInt(value.seq, 0, 1e9) && validNumber(value.x, -1, 1) && validNumber(value.z, -1, 1)
    && validNumber(value.yaw, -7, 7) && validNumber(value.pitch, -1.4, 1.4) && typeof value.swing === 'boolean'
    && (value.jumpHeld === undefined || typeof value.jumpHeld === 'boolean')
    && (value.dashHeld === undefined || typeof value.dashHeld === 'boolean')
    && (value.swingAirOnly === undefined || typeof value.swingAirOnly === 'boolean')
    && (value.webHeld === undefined || typeof value.webHeld === 'boolean') && value.actions === 0;
}
function vector(value: Vec, limit: number) {
  return !!value && validNumber(value.x, -limit, limit) && validNumber(value.y, -limit, limit) && validNumber(value.z, -limit, limit);
}
const poses = new Set(['stand', 'run', 'air', 'swing', 'wall', 'strike', 'dive', 'dodge', 'hurt']);
function traversal(value: Fighter['traversal']) {
  return value === undefined || !!value && ['zip', 'wall', 'perch'].includes(value.kind)
    && vector(value.p, 300) && vector(value.normal, 1)
    && Math.hypot(value.normal.x, value.normal.y, value.normal.z) >= 0.95
    && Math.hypot(value.normal.x, value.normal.y, value.normal.z) <= 1.05
    && validInt(value.until, 0, 20000) && validNumber(value.charge, 0, 1);
}
function dash(value: Fighter['dash']) {
  return value === undefined || !!value && validInt(value.dodgeUntil, 0, 20000)
    && validInt(value.readyAt, 0, 20000) && validNumber(value.yaw, -Math.PI, Math.PI)
    && (value.diveAt === undefined || validInt(value.diveAt, 0, 20000))
    && (value.mode === undefined || value.mode === 'dive' || value.mode === 'slide');
}
function combat(value: Fighter) {
  const { lock, combat, nextAttack, impact, stunUntil, web, link, dragUntil, webReady, pullReady } = value;
  return (lock === undefined || seat(lock) && lock !== value.seat)
    && (combat === undefined || !!combat && (combat.kind === 'strike' || combat.kind === 'launch')
      && (combat.target === undefined || seat(combat.target) && combat.target !== value.seat)
      && validInt(combat.count, 1, MAX_COMBO) && tick(combat.start) && tick(combat.hit) && tick(combat.end)
      && (combat.confirmed === undefined || typeof combat.confirmed === 'boolean'))
    && (nextAttack === undefined || !!nextAttack && (nextAttack.kind === 'strike' || nextAttack.kind === 'launch') && tick(nextAttack.until))
    && (impact === undefined || !!impact && ATTACK_NAMES.includes(impact.kind) && tick(impact.at) && seat(impact.from))
    && (web === undefined || !!web && validInt(web.count, 1, 5) && tick(web.until)
      && (web.pin === undefined || vector(web.pin, 2500)) && (web.pinned === undefined || typeof web.pinned === 'boolean'))
    && (link === undefined || !!link && seat(link.target) && link.target !== value.seat && ['zip', 'pull', 'slam'].includes(link.kind)
      && tick(link.start) && tick(link.until) && validNumber(link.yaw, -7, 7)
      && (link.style === undefined || ['above', 'below', 'front'].includes(link.style)) && (link.release === undefined || tick(link.release)))
    && [stunUntil, dragUntil, webReady, pullReady].every(value => value === undefined || tick(value));
}
function fighter(value: Fighter) {
  return !!value && validInt(value.seat, 1, 7) && typeof value.name === 'string' && value.name.length <= 64
    && vector(value.p, 2500) && vector(value.v, 500) && validNumber(value.yaw, -7, 7)
    && validInt(value.hp, 0, 100) && validInt(value.kills, 0, 100) && validInt(value.deaths, 0, 600)
    && validInt(value.anchor, -1, 191) && validNumber(value.rope, 0, 140) && poses.has(value.pose) && traversal(value.traversal)
    && dash(value.dash) && combat(value) && validInt(value.respawn, 0, 20000) && validInt(value.ack, 0, 1e9)
    && validInt(value.actionAck, -1, 1e9);
}
function frame(value: Frame) {
  return !!value && validInt(value.tick, 0, 18000) && validInt(value.left, 0, 18000)
    && value.training === undefined
    && Array.isArray(value.fighters) && value.fighters.length <= 7 && value.fighters.every(fighter)
    && new Set(value.fighters.map(f => f.seat)).size === value.fighters.length
    && (value.shots === undefined || Array.isArray(value.shots) && value.shots.length <= 28
      && value.shots.every(shot => !!shot && validInt(shot.id, 1, 20000) && vector(shot.p, 2500) && vector(shot.v, 120)))
    && (value.winners === null || Array.isArray(value.winners) && value.winners.length <= 7 && value.winners.every(seat => validInt(seat, 1, 7)))
    && Array.isArray(value.feed) && value.feed.length <= 7 && value.feed.every(entry => !!entry && validInt(entry.tick, 0, 18000)
      && validInt(entry.attacker, 0, 7) && validInt(entry.target, 1, 7));
}
export function decode(value: unknown, fromHost: boolean): Packet | null {
  if (typeof value !== 'string' || value.length > 11500) return null;
  try {
    const packet = JSON.parse(value) as Packet;
    if (packet?.v !== VERSION) return null;
    if (fromHost) return packet.kind === 'frame' && frame(packet.frame) ? packet : null;
    if (packet.kind === 'ability') return ability(packet.ability) ? packet : null;
    if (packet.kind === 'input' && command(packet.command) && Array.isArray(packet.abilities)
        && packet.abilities.length <= 18 && packet.abilities.every(ability)) return packet;
    return null;
  } catch { return null; }
}
