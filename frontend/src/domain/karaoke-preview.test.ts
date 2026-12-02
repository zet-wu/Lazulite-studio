import { expect, it } from 'vitest';
import { resolveSequenceIntervals, wipePercent } from './karaoke-preview';

it.each([
  [100, 500, [0, 0, 50, 100, 100]],
  [500, 100, [100, 100, 50, 0, 0]],
  [300, 300, [0, 0, 100, 100, 100]],
])('evaluates %i..%i at both boundaries and outside the interval', (beginMs, endMs, expected) => {
  expect([0, 100, 300, 500, 600].map(t => wipePercent({ beginMs, endMs }, t))).toEqual(expected);
});

it('skips wholly untimed sequences including half-missing intervals', () => {
  const intervals = resolveSequenceIntervals([
    { id: 'a', beginMs: null, endMs: 200 }, { id: 'b', beginMs: 100, endMs: null },
  ]);
  expect([...intervals.values()].map(i => wipePercent(i, 10000))).toEqual([0, 0]);
});

it('attaches leading gaps to the earlier right endpoint and middle/trailing gaps to the later left endpoint', () => {
  const gap = (id: string) => ({ id, beginMs: null, endMs: null });
  const intervals = resolveSequenceIntervals([
    gap('a'), gap('b'), { id: 'reverse', beginMs: 500, endMs: 100 },
    { id: 'half', beginMs: 999, endMs: null }, gap('c'),
    { id: 'forward', beginMs: 800, endMs: 1000 }, gap('d'), gap('e'),
  ]);
  for (const id of ['a', 'b']) expect(intervals.get(id)).toEqual({ beginMs: 100, endMs: 100 });
  for (const id of ['half', 'c']) expect(intervals.get(id)).toEqual({ beginMs: 500, endMs: 500 });
  for (const id of ['d', 'e']) expect(intervals.get(id)).toEqual({ beginMs: 1000, endMs: 1000 });
  expect(intervals.get('reverse')).toEqual({ beginMs: 500, endMs: 100 });
});

it('evaluates body, flattened readings and cues on their independent clocks', () => {
  const body = resolveSequenceIntervals([{ id: 'word', beginMs: 100, endMs: 500 }]);
  const rubies = resolveSequenceIntervals([
    { id: 'r1', beginMs: 100, endMs: 200 },
    { id: 'r2', beginMs: null, endMs: null },
    { id: 'r3', beginMs: 400, endMs: 500 },
  ]);
  expect(wipePercent(body.get('word')!, 200)).toBe(25);
  expect([...rubies.values()].map(i => wipePercent(i, 200))).toEqual([100, 100, 0]);
  expect(wipePercent({ beginMs: 0, endMs: 100 }, 50)).toBe(50);
  expect(resolveSequenceIntervals([]).size).toBe(0);
});
