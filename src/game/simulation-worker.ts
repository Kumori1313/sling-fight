import { loadPhysics, Simulation } from './simulation.ts';
import { STEP, type Command, type Mode, type Player } from './types.ts';

type Message =
  | { type: 'start'; mode: Mode; players: Player[] }
  | { type: 'input'; seat: number; command: Command }
  | { type: 'action'; seat: number; seq: number; actions: number }
  | { type: 'remove' | 'reconnect'; seat: number }
  | { type: 'pause'; paused: boolean };

let sim: Simulation | undefined;
let paused = false;

self.onmessage = async (event: MessageEvent<Message>) => {
  const message = event.data;
  if (message.type === 'start') {
    try {
      await loadPhysics();
      sim = new Simulation(message.mode, message.players);
      let next = performance.now();
      setInterval(() => {
        if (!sim) return;
        const now = performance.now();
        if (paused) { next = now; return; }
        if (now < next) return;
        next = Math.max(next, now - 5 * STEP * 1000);
        do { sim.step(); next += STEP * 1000; } while (next <= now);
        self.postMessage(sim.frame());
      }, 6);
    } catch (error) {
      self.postMessage({ error: error instanceof Error ? error.message : 'Could not load physics.' });
    }
    return;
  }
  if (message.type === 'pause') {
    paused = message.paused;
    return;
  }
  if (!sim) return;
  if (message.type === 'input') sim.submit(message.seat, message.command);
  if (message.type === 'action') sim.ability(message.seat, message.seq, message.actions);
  if (message.type === 'remove') sim.remove(message.seat);
  if (message.type === 'reconnect') sim.reconnect(message.seat);
};
