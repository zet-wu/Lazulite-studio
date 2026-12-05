import type { BeatGrid } from './project-document';

export type BeatSubdivision = BeatGrid['subdivision'];
export type BeatLine = { timeMs: number; major: boolean };

export const MIN_BPM = 30;
export const MAX_BPM = 300;
const divisions: Record<BeatSubdivision, number> = { '1/4': 1, '1/8': 2, '1/16': 4 };

export function roundBpm(bpm: number): number {
  return Math.round(bpm * 100) / 100;
}

export function roundOffsetMs(offsetMs: number): number {
  return Math.round(offsetMs * 10) / 10;
}

export function isValidBpm(bpm: number): boolean {
  return Number.isFinite(bpm) && bpm >= MIN_BPM && bpm <= MAX_BPM;
}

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

export function beatLinesInRange(grid: BeatGrid, startMs: number, endMs: number, maxLines = 600): BeatLine[] {
  if (!isValidBpm(grid.bpm) || !Number.isFinite(grid.gridOffsetMs) || endMs < startMs) return [];
  const { division, stepMs } = beatSubdivision(grid);
  const firstIndex = Math.ceil((startMs - grid.gridOffsetMs) / stepMs);
  const lines: BeatLine[] = [];
  for (let index = firstIndex; lines.length < maxLines; index++) {
    const timeMs = grid.gridOffsetMs + index * stepMs;
    if (timeMs > endMs + 1e-6) break;
    if (timeMs >= startMs - 1e-6) {
      lines.push({ timeMs, major: ((index % division) + division) % division === 0 });
    }
  }
  return lines;
}

export function visibleBeatLines(grid: BeatGrid, startMs:number, endMs:number, pxPerMs:number): BeatLine[] {
  const {stepMs,division}=beatSubdivision(grid);
  if (stepMs*division*pxPerMs < 4) return [];
  const showMinor=stepMs*pxPerMs >= 6;
  return beatLinesInRange(showMinor?grid:{...grid,subdivision:'1/4'},startMs,endMs,600);
}

export function beatSnapAnchors(grid: BeatGrid | undefined, startMs: number, endMs: number, enabled = true): number[] {
  if (!enabled || !grid) return [];
  return beatLinesInRange(grid, startMs, endMs, 4000).map((line) => Math.round(line.timeMs));
}

export function formatOffsetMs(offsetMs: number): string {
  const rounded = roundOffsetMs(offsetMs);
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const text = Number.isInteger(normalized) ? String(normalized) : normalized.toFixed(1);
  return `${normalized > 0 ? '+' : ''}${text}ms`;
}

export function formatBpm(bpm: number): string {
  const rounded = roundBpm(bpm);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, '');
}
