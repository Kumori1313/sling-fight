import type { RealtimeChannel } from '@supabase/supabase-js';
import type { Command, Frame } from '../game/types.ts';
import { connection, isId, supabase, type Result, type Room } from './hub.ts';
import { decode, VERSION, type Ability, type Packet } from './protocol.ts';
import { Action } from '../game/types.ts';
import { COMBAT_ACTIONS } from '../game/combat.ts';

type Signal = { id: string; client: string; fallback: boolean; description?: RTCSessionDescriptionInit };
type Signals = { sender: string; packet: Signal }[];
type Exchange = { signals: Signals; relay: string | null; finished: boolean; result: Result | null };

const rtcConfig: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }],
};
const RELAY_INPUT_INTERVAL = 1000 / 3;

class Link {
  readonly pc = new RTCPeerConnection(rtcConfig);
  private fast?: RTCDataChannel;
  private control?: RTCDataChannel;
  private disposed = false;

  constructor(readonly receive: (data: unknown) => void, readonly change: () => void) {
    this.pc.onconnectionstatechange = change;
    this.pc.ondatachannel = event => this.bind(event.channel);
  }

  get open() {
    return this.pc.connectionState === 'connected' && this.fast?.readyState === 'open' && this.control?.readyState === 'open';
  }

  private bind(channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer';
    channel.onopen = this.change;
    channel.onclose = this.change;
    channel.onmessage = event => { if (!this.disposed) this.receive(event.data); };
    if (channel.label === 'state') this.fast = channel;
    else if (channel.label === 'control') this.control = channel;
    else channel.close();
  }

  async offer() {
    this.bind(this.pc.createDataChannel('state', { ordered: false, maxRetransmits: 0 }));
    this.bind(this.pc.createDataChannel('control', { ordered: true }));
    return this.gather(await this.pc.createOffer());
  }

  async answer(offer: RTCSessionDescriptionInit) {
    await this.pc.setRemoteDescription(offer);
    return this.gather(await this.pc.createAnswer());
  }

  async accept(answer: RTCSessionDescriptionInit) {
    if (!this.pc.remoteDescription && this.pc.signalingState === 'have-local-offer') await this.pc.setRemoteDescription(answer);
  }

  private async gather(description: RTCSessionDescriptionInit) {
    await this.pc.setLocalDescription(description);
    if (this.pc.iceGatheringState !== 'complete') {
      await new Promise<void>(resolve => {
        function done() {
          clearTimeout(timeout);
          pc.removeEventListener('icegatheringstatechange', check);
          resolve();
        }
        function check() { if (pc.iceGatheringState === 'complete') done(); }
        const pc = this.pc;
        const timeout = setTimeout(done, 2800);
        pc.addEventListener('icegatheringstatechange', check);
      });
    }
    return this.pc.localDescription?.toJSON() ?? description;
  }

  send(payload: string, reliable: boolean) {
    const channel = reliable ? this.control : this.fast;
    if (channel?.readyState !== 'open' || (!reliable && channel.bufferedAmount > 32000)) return;
    try { channel.send(payload); } catch { this.change(); }
  }

  close() {
    this.disposed = true;
    this.pc.close();
  }
}

type Peer = { id: string; client: string; fallback: boolean; link?: Link };
type Lane = { channel: RealtimeChannel; ready: boolean };
type Hooks = {
  command: (seat: number, command: Command) => void;
  ability: (seat: number, ability: Ability) => void;
  frame: (frame: Frame) => void;
  reconnect: (seat: number) => void;
  state: (text: string, connected: boolean) => void;
  result: (result: Result) => void;
};

export class MatchTransport {
  private readonly generation = crypto.randomUUID();
  private readonly peers = new Map<string, Peer>();
  private readonly pending = new Map<string, Signal>();
  private readonly lanes = new Map<string, Lane>();
  private readonly queuedAbilities = new Map<number, Ability>();
  private readonly lastInput = new Map<string, { time: number; count: number }>();
  private game: Room;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private relay: string | null = null;
  private guestSignal?: Signal;
  private guestLink?: Link;
  private lastControl?: Link;
  private guestFallbackAt = performance.now() + 6600;
  private guestRetryAt = 0;
  private latestCommand?: Command;
  private latestFrame?: Frame;
  private frameTick = -1;
  private sawResult = false;
  private lastDirect = 0;
  private lastRelay = 0;
  private relayInputTokens = 3;
  private relayInputRefill = 0;
  private lastReceived = 0;
  private finishPending?: Result;
  private readonly host: boolean;

  constructor(room: Room, readonly actor: string, readonly hooks: Hooks) {
    this.game = room;
    this.host = room.host_id === actor;
    if (!this.host) this.newGuestSignal();
    void this.exchange();
  }

  private newGuestSignal() {
    this.guestLink?.close();
    this.guestLink = undefined;
    this.guestSignal = { id: crypto.randomUUID(), client: this.generation, fallback: typeof RTCPeerConnection === 'undefined' || !!this.guestSignal?.fallback };
    this.guestFallbackAt = performance.now() + 6600;
    this.guestRetryAt = performance.now() + 15000;
    this.pending.set(this.game.host_id, this.guestSignal);
  }

  update(room: Room) {
    this.game = room;
    for (const [id, peer] of this.peers) {
      if (!room.members.some(member => member.user_id === id)) {
        peer.link?.close();
        this.peers.delete(id);
        this.pending.delete(id);
        this.lastInput.delete(id);
      }
    }
    this.refreshLanes();
  }

  finish(result: Result) {
    if (!this.host) return;
    this.finishPending = result;
  }

  private async exchange() {
    if (this.closed) return;
    const now = performance.now();
    if (!this.host && this.guestSignal && !this.guestLink?.open && now >= this.guestFallbackAt && !this.guestSignal.fallback) {
      this.guestSignal = { ...this.guestSignal, fallback: true };
      this.pending.set(this.game.host_id, this.guestSignal);
    }
    if (!this.host && this.guestSignal && typeof RTCPeerConnection !== 'undefined' && !this.guestLink?.open && now > this.guestRetryAt) {
      this.newGuestSignal();
    }
    const messages = [...this.pending];
    try {
      const { data, error } = await supabase!.rpc('sling_exchange', {
        p_lobby: this.game.id, p_round: this.game.round, p_connection: connection,
        p_messages: messages.map(([peer, signal]) => ({ peer, ...signal })),
        p_relay: this.host && [...this.peers.values()].some(peer => peer.fallback),
        p_finish: this.finishPending,
      }).abortSignal(AbortSignal.timeout(5000));
      if (this.closed) return;
      if (error) throw error;
      const exchange = data as Exchange;
      for (const [peer, signal] of messages) if (this.pending.get(peer) === signal) this.pending.delete(peer);
      if (exchange.finished && exchange.result) {
        this.hooks.result(exchange.result);
        return;
      }
      if (this.relay !== exchange.relay) {
        this.dropLanes();
        this.relay = isId(exchange.relay) ? exchange.relay : null;
      }
      for (const item of exchange.signals) {
        if (!isId(item.sender) || !isId(item.packet?.id) || !isId(item.packet?.client)) continue;
        if (this.host) this.hostSignal(item.sender, item.packet);
        else if (item.sender === this.game.host_id) this.acceptOffer(item.packet);
      }
      this.refreshLanes();
      this.report();
    } catch (error) {
      if (!this.closed) {
        const code = (error as { code?: string }).code;
        this.hooks.state(code === '42501' ? 'Waiting for your room seat…' : 'Reconnecting to Game Hub…',
          this.host || performance.now() - this.lastReceived < 1800);
      }
    } finally {
      if (!this.closed) this.timer = setTimeout(() => { void this.exchange(); }, this.pending.size ? 160 : 650);
    }
  }

  private hostSignal(sender: string, signal: Signal) {
    const member = this.game.members.find(member => member.user_id === sender && member.connected);
    if (!member) return;
    const existing = this.peers.get(sender);
    if (existing?.id === signal.id) {
      existing.fallback = signal.fallback;
      if (signal.description?.type === 'answer') void existing.link?.accept(signal.description).catch(() => {});
      return;
    }
    existing?.link?.close();
    if (existing && existing.client !== signal.client) this.hooks.reconnect(member.seat);
    const peer: Peer = { id: signal.id, client: signal.client, fallback: signal.fallback };
    this.peers.set(sender, peer);
    if (typeof RTCPeerConnection === 'undefined') return;
    try {
      const link = new Link(data => this.read(sender, data), () => this.report());
      peer.link = link;
      void link.offer().then(description => {
        if (!this.closed && this.peers.get(sender) === peer) {
          this.pending.set(sender, { id: signal.id, client: this.generation, fallback: false, description });
        }
      }).catch(() => link.close());
    } catch { /* The guest can still use the Supabase relay. */ }
  }

  private acceptOffer(signal: Signal) {
    if (signal.id !== this.guestSignal?.id || signal.description?.type !== 'offer' ||
      this.guestLink || typeof RTCPeerConnection === 'undefined') return;
    try {
      const link = new Link(data => this.read(this.game.host_id, data), () => {
        if (link.open && this.guestSignal?.fallback) {
          this.guestSignal = { ...this.guestSignal, fallback: false };
          this.pending.set(this.game.host_id, this.guestSignal);
        } else if (link.pc.connectionState === 'failed') {
          this.guestFallbackAt = 0;
        }
        this.report();
      });
      this.guestLink = link;
      void link.answer(signal.description).then(description => {
        if (!this.closed && this.guestLink === link && this.guestSignal) {
          this.guestSignal = { ...this.guestSignal, description };
          this.pending.set(this.game.host_id, this.guestSignal);
        }
      }).catch(() => { link.close(); this.guestFallbackAt = 0; });
    } catch { this.guestFallbackAt = 0; }
  }

  private refreshLanes() {
    if (!this.relay || this.closed) return;
    const hostLanes = [...this.peers].filter(([, peer]) => peer.fallback).map(([id]) => id);
    const wanted = new Set(this.host ? (hostLanes.length ? [this.game.host_id, ...hostLanes] : [])
      : this.guestSignal?.fallback && !this.guestLink?.open ? [this.game.host_id, this.actor] : []);
    for (const [id, lane] of this.lanes) {
      if (!wanted.has(id)) {
        this.lanes.delete(id);
        void supabase!.removeChannel(lane.channel);
      }
    }
    for (const id of wanted) {
      if (this.lanes.has(id)) continue;
      const topic = 'sling-fight:' + this.game.id + ':' + this.game.round + ':' + this.relay + ':' +
        (id === this.game.host_id ? 'host' : 'guest:' + id);
      const channel = supabase!.channel(topic, { config: { private: true } });
      const lane = { channel, ready: false };
      this.lanes.set(id, lane);
      if (id !== this.actor) channel.on('broadcast', { event: 'match' }, ({ payload }) => {
        if (!this.closed && this.lanes.get(id) === lane) this.read(id, payload.data);
      });
      channel.subscribe(status => {
        if (this.lanes.get(id) !== lane || this.closed) return;
        lane.ready = status === 'SUBSCRIBED';
        this.report();
      });
    }
  }

  private report() {
    if (this.closed) return;
    if (this.host) {
      const direct = [...this.peers.values()].filter(peer => peer.link?.open).length;
      const relays = [...this.lanes.entries()].filter(([id, lane]) => id !== this.actor && lane.ready).length;
      this.hooks.state(`Hosting · ${direct} direct${relays ? ' · ' + relays + ' relay' : ''}`, true);
    } else {
      const fresh = performance.now() - this.lastReceived < 2300 && !!this.lastReceived;
      this.hooks.state(this.guestLink?.open ? (fresh ? 'Direct connection' : 'Waiting for host…')
        : this.lanes.get(this.game.host_id)?.ready ? (fresh ? 'Supabase relay' : 'Waiting for host…')
          : this.guestSignal?.fallback ? 'Connecting through Supabase…' : 'Connecting to host…', fresh);
    }
  }

  private read(sender: string, raw: unknown) {
    if (this.closed) return;
    const member = this.game.members.find(item => item.user_id === sender && item.connected);
    if (!member) return;
    // The lane/peer binding supplies the player identity. Payloads never choose a seat.
    if (this.host) {
      const now = performance.now();
      let budget = this.lastInput.get(sender);
      if (!budget || now - budget.time >= 1000) {
        budget = { time: now, count: 0 };
        this.lastInput.set(sender, budget);
      }
      if (++budget.count > 70) return;
    }
    const packet = decode(raw, !this.host);
    if (!packet) return;
    if (packet.kind === 'frame') {
      // Final state can share a tick with the last running snapshot.
      if (this.sawResult || packet.frame.tick < this.frameTick || packet.frame.tick === this.frameTick && !packet.frame.winners) return;
      this.sawResult = !!packet.frame.winners;
      this.frameTick = packet.frame.tick;
      this.lastReceived = performance.now();
      const self = packet.frame.fighters.find(fighter => fighter.seat === this.game.members.find(m => m.user_id === this.actor)?.seat);
      for (const value of this.queuedAbilities.keys()) if (self && value <= self.actionAck) this.queuedAbilities.delete(value);
      if (this.guestLink?.open && this.lastControl !== this.guestLink) {
        this.lastControl = this.guestLink;
        for (const ability of this.queuedAbilities.values()) {
          this.guestLink.send(JSON.stringify({ v: VERSION, kind: 'ability', ability }), true);
        }
      }
      this.hooks.frame(packet.frame);
      return;
    }
    if (packet.kind === 'ability') this.hooks.ability(member.seat, packet.ability);
    else {
      this.hooks.command(member.seat, packet.command);
      for (const action of packet.abilities) this.hooks.ability(member.seat, action);
    }
  }

  input(command: Command) {
    const heldChanged = !!this.latestCommand?.dashHeld !== !!command.dashHeld
      || !!this.latestCommand?.webHeld !== !!command.webHeld;
    this.latestCommand = { ...command, actions: 0 };
    const ability = command.actions ? { seq: command.seq, bits: command.actions } : undefined;
    if (ability) {
      this.queuedAbilities.set(command.seq, ability);
      if (this.queuedAbilities.size > 18) this.queuedAbilities.delete(this.queuedAbilities.keys().next().value!);
    }
    if (heldChanged || command.actions & (COMBAT_ACTIONS | Action.dodge)) {
      // Ship aim with combat input and deliver held-button changes between heartbeats.
      if (this.guestLink?.open) {
        const packet: Packet = { v: VERSION, kind: 'input', command: this.latestCommand, abilities: ability ? [ability] : [] };
        this.guestLink.send(JSON.stringify(packet), true);
      } else this.sendRelayInput(performance.now(), this.latestCommand);
    } else if (ability && this.guestLink?.open) {
      this.guestLink.send(JSON.stringify({ v: VERSION, kind: 'ability', ability }), true);
    }
  }

  hostFrame(frame: Frame) { this.latestFrame = frame; }

  pump(now: number) {
    if (this.closed) return;
    if (this.host && this.latestFrame) {
      const packet: Packet = { v: VERSION, kind: 'frame', frame: this.latestFrame };
      const data = JSON.stringify(packet);
      if (now - this.lastDirect >= 49.7) {
        this.lastDirect = now;
        for (const peer of this.peers.values()) peer.link?.send(data, !!this.latestFrame.winners);
      }
      const count = [...this.peers.values()].filter(peer => peer.fallback).length;
      const rate = Math.min(12, Math.floor(42 / (count + 1)));
      if (count && now - this.lastRelay >= 1000 / rate) {
        this.lastRelay = now;
        this.sendRelay(data);
      }
    } else if (!this.host && this.latestCommand) {
      if (this.guestLink?.open && now - this.lastDirect >= 32.9) {
        this.lastDirect = now;
        const packet: Packet = { v: VERSION, kind: 'input', command: this.latestCommand, abilities: [] };
        this.guestLink.send(JSON.stringify(packet), false);
      } else if (!this.guestLink?.open && now - this.lastRelay >= RELAY_INPUT_INTERVAL) {
        this.sendRelayInput(now, this.latestCommand);
      }
    }
  }

  private sendRelayInput(now: number, command: Command) {
    if (!this.lanes.get(this.actor)?.ready) return;
    // Allow a press and release between heartbeats while keeping a sustained three sends per second.
    this.relayInputTokens = Math.min(3, this.relayInputTokens + (now - this.relayInputRefill) / RELAY_INPUT_INTERVAL);
    this.relayInputRefill = now;
    if (this.relayInputTokens < 1) return;
    this.relayInputTokens--;
    this.lastRelay = now;
    const packet: Packet = { v: VERSION, kind: 'input', command, abilities: [...this.queuedAbilities.values()] };
    this.sendRelay(JSON.stringify(packet));
  }

  private sendRelay(data: string) {
    const lane = this.lanes.get(this.actor);
    if (lane?.ready) void lane.channel.send({ type: 'broadcast', event: 'match', payload: { data } }).catch(() => {});
  }

  private dropLanes() {
    for (const lane of this.lanes.values()) void supabase!.removeChannel(lane.channel);
    this.lanes.clear();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.guestLink?.close();
    for (const peer of this.peers.values()) peer.link?.close();
    this.dropLanes();
  }
}
