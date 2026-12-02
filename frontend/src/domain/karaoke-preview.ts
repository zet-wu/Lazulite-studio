/** Preview uses raw editable timing, including reversed and zero-length intervals. */
export type PreviewInterval = { beginMs: number; endMs: number } | { skip: true };
type SequenceItem = { id: string; beginMs: number | null; endMs: number | null };

export function resolveSequenceIntervals(items: readonly SequenceItem[]): Map<string, PreviewInterval> {
  const intervals = new Map<string, PreviewInterval>();
  const first = items.find(item => item.beginMs !== null && item.endMs !== null);
  if (!first) {
    for (const item of items) intervals.set(item.id, { skip: true });
    return intervals;
  }
  let at = Math.min(first.beginMs!, first.endMs!);
  for (const item of items) {
    if (item.beginMs !== null && item.endMs !== null) {
      intervals.set(item.id, { beginMs: item.beginMs, endMs: item.endMs });
      at = Math.max(item.beginMs, item.endMs);
    } else intervals.set(item.id, { beginMs: at, endMs: at });
  }
  return intervals;
}

export function wipePercent(interval: PreviewInterval, positionMs: number): number {
  if ('skip' in interval) return 0;
  const { beginMs, endMs } = interval;
  if (beginMs === endMs) return positionMs >= beginMs ? 100 : 0;
  const progress = (positionMs - Math.min(beginMs, endMs)) / Math.abs(endMs - beginMs);
  const clamped = Math.max(0, Math.min(1, progress));
  return (beginMs < endMs ? clamped : 1 - clamped) * 100;
}
