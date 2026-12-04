import type { BeatGrid } from './project-document';

const divisions = { '1/4': 1, '1/8': 2, '1/16': 4 } as const;

export function beatSubdivision(grid: BeatGrid): { division: number; stepMs: number; originMs: number } {
  const quarterMs = 60_000 / grid.bpm;
  const division = divisions[grid.subdivision];
  return { division, stepMs: quarterMs / division, originMs: grid.gridOffsetMs % quarterMs };
}

export function beatDeviationMs(timeMs: number, grid: BeatGrid): number {
  const { stepMs, originMs } = beatSubdivision(grid);
  const time = timeMs - originMs;
  return Math.round((time - Math.round(time / stepMs) * stepMs) * 100) / 100;
}
