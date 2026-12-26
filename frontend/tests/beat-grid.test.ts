import {visibleBeatLines} from '../src/domain/beat-grid';
import { expect, it } from 'vitest';
import {
  beatDeviationMs,
  beatLinesInRange,
  beatSnapAnchors,
  beatSubdivision,
  formatBpm,
  formatOffsetMs,
} from '../src/domain/beat-grid';
import { snapTimelineInterval, snapTimelineTime } from '../src/domain/timeline-editing';

it('computes major and minor beat lines for fractional BPM and positive/negative offsets', () => {
  const grid = { bpm: 120, gridOffsetMs: 125, subdivision: '1/8' as const };
  expect(beatSubdivision(grid)).toEqual({ division: 2, stepMs: 250, originMs: 125 });
  const lines = beatLinesInRange(grid, 0, 1000);
  expect(lines).toEqual([
    { timeMs: 125, major: true },
    { timeMs: 375, major: false },
    { timeMs: 625, major: true },
    { timeMs: 875, major: false },
  ]);

  const negative = { bpm: 120, gridOffsetMs: -125, subdivision: '1/8' as const };
  const negLines = beatLinesInRange(negative, 0, 1000);
  expect(negLines).toEqual([
    { timeMs: 125, major: false },
    { timeMs: 375, major: true },
    { timeMs: 625, major: false },
    { timeMs: 875, major: true },
  ]);
});

it('supports 0.01 BPM precision and 1/16 subdivisions', () => {
  const grid = { bpm: 142.01, gridOffsetMs: 197.5, subdivision: '1/16' as const };
  const lines = beatLinesInRange(grid, 190, 630);
  expect(lines[0]).toEqual({ timeMs: 197.5, major: true });
  expect(lines[1].major).toBe(false);
  expect(lines[2].major).toBe(false);
  expect(lines[3].major).toBe(false);
  expect(lines[4].major).toBe(true);
  expect(lines[4].timeMs).toBeCloseTo(197.5 + 60_000 / 142.01, 6);
  expect(beatDeviationMs(197.5, grid)).toBe(0);
  expect(beatSnapAnchors(grid, 190, 630, false)).toEqual([]);
  expect(beatSnapAnchors(grid, 190, 630, true).length).toBe(lines.length);
});

it('formats BPM and signed millisecond offsets cleanly', () => {
  expect(formatBpm(120)).toBe('120');
  expect(formatBpm(142.01)).toBe('142.01');
  expect(formatBpm(142.5)).toBe('142.5');
  expect(formatOffsetMs(0)).toBe('0ms');
  expect(formatOffsetMs(-0)).toBe('0ms');
  expect(formatOffsetMs(197.5)).toBe('+197.5ms');
  expect(formatOffsetMs(-24.26)).toBe('-24.3ms');
});

it('scales pixel snap tolerance with timeline zoom on points and intervals', () => {
  expect(snapTimelineTime(1030, [1000], 10_000, 1000, true, 4)).toBe(1000);
  expect(snapTimelineTime(1045, [1000], 10_000, 1000, true, 4)).toBe(1045);
  expect(snapTimelineTime(1030, [1000], 1000, 1000, true, 8)).toBe(1030);
  expect(snapTimelineTime(1008, [1000], 1000, 1000, true, 8)).toBe(1000);
  expect(snapTimelineTime(1100, [1000], 20_000, 1000, true, 8)).toBe(1000);
  expect(snapTimelineTime(1030, [1000], 10_000, 1000, true, 0)).toBe(1030);
  expect(snapTimelineTime(1000, [1000], 10_000, 1000, true, 0)).toBe(1000);
  expect(snapTimelineTime(1000, [1000], 10_000, 1000, true, -4)).toBe(1000);
  expect(snapTimelineTime(1001, [1000], 10_000, 0, true, 8)).toBe(1001);
  expect(snapTimelineInterval(970, 1200, [1000], 10_000, 1000, true, () => true, 4)).toBe(30);
  expect(snapTimelineInterval(950, 1200, [1000], 10_000, 1000, true, () => true, 4)).toBe(0);
  expect(snapTimelineInterval(970, 1200, [1000], 10_000, 1000, true, () => true, 8)).toBe(30);
  expect(snapTimelineInterval(970, 1200, [1000], 1000, 1000, true, () => true, 8)).toBe(0);
  expect(snapTimelineInterval(992, 1200, [1000], 1000, 1000, true, () => true, 8)).toBe(8);
  expect(snapTimelineInterval(1000, 1200, [1000, 1005], 1000, 1000, true, delta => delta !== 0, 0)).toBe(0);
  expect(snapTimelineInterval(1000, 1200, [1000, 1005], 1000, 1000, true, delta => delta !== 0, 8)).toBe(5);
});

it('retains the full major grid after suppressing sub-beats at wide zoom',()=>{
 const lines=visibleBeatLines({bpm:120,gridOffsetMs:0,subdivision:'1/16'},0,120000,1600/120000);
 expect(lines).toHaveLength(241);expect(lines.every(line=>line.major)).toBe(true);
 expect(lines.at(-1)?.timeMs).toBe(120000);
});
