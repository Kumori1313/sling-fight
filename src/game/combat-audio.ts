import type { Attack } from './types.ts';

export class CombatAudio {
  private context?: AudioContext;

  enable() {
    if (!window.AudioContext) return;
    this.context ??= new AudioContext();
    if (this.context.state === 'suspended') void this.context.resume().catch(() => {});
  }

  hit(kind: Attack, received: boolean) {
    const audio = this.context;
    if (audio?.state !== 'running') return;
    const note = audio.createOscillator();
    const volume = audio.createGain();
    const now = audio.currentTime;
    const pitch = kind === 'launch' ? 135 : kind === 'slam' ? 82 : kind === 'pull' || kind === 'web' ? 185 : 113;
    note.type = 'triangle';
    note.frequency.setValueAtTime(received ? pitch * 0.8 : pitch, now);
    note.frequency.exponentialRampToValueAtTime(pitch * 0.45, now + 0.09);
    volume.gain.setValueAtTime(0.001, now);
    volume.gain.exponentialRampToValueAtTime(received ? 0.12 : 0.08, now + 0.005);
    volume.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    note.connect(volume).connect(audio.destination);
    note.start(now);
    note.stop(now + 0.13);
    note.onended = () => { note.disconnect(); volume.disconnect(); };
  }
}
