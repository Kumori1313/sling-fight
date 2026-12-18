import { vec, type Vec } from './types.ts';

export const LIMIT = 275;
export const BLOCK = 74;
export type Building = { id: number; x: number; z: number; w: number; d: number; h: number; style: number };
export const TRAINING_WALL = { x: 0, z: -13, w: 14, h: 8, d: 1.6 };
export const TRAINING_SEATS = { player: 1, dummy: 2, bot: 3 } as const;
export const trainingSpawns: readonly Vec[] = [vec(0, 1.05, 0), vec(0, 1.05, -6.8), vec(14, 1.05, -3)];
export type Anchor = Vec & { id: number; building: number };
export const buildings: Building[] = [];
export const anchors: Anchor[] = [];

for (let row = -3; row <= 3; row++) {
  for (let column = -3; column <= 3; column++) {
    if (row === 0 && column === 0) continue;
    const seed = (row + 4) * 43 + (column + 4) * 127;
    const x = column * BLOCK + (seed % 9 - 4);
    const z = row * BLOCK + (seed % 11 - 5);
    const w = 32 + seed % 15;
    const d = 32 + seed % 19;
    const h = 18 + seed % 70;
    const id = buildings.length;
    buildings.push({ id, x, z, w, d, h, style: seed % 4 });
    for (const [u, v] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      anchors.push({ id: anchors.length, building: id, x: x + u * (w / 2 + 1), y: h + 1.8, z: z + v * (d / 2 + 1) });
    }
  }
}

const roofs = [[0, -1], [1, -1], [1, 1], [-1, 1], [-1, -1], [0, 2], [2, 0]];
export const spawns = roofs.map(([column, row]) => {
  const b = buildings.find(item => Math.round(item.x / BLOCK) === column && Math.round(item.z / BLOCK) === row)!;
  return vec(b.x, b.h + 1.25, b.z);
});
