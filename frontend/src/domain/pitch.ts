export type PitchNote = {
  onset_ms: number;
  offset_ms: number;
  pitch: number;
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export function midiToNoteName(midi: number): string {
  if (!Number.isFinite(midi)) return '--';
  const nearest = Math.round(midi);
  const cents = Math.round((midi - nearest) * 100);
  const noteIndex = ((nearest % 12) + 12) % 12;
  const octave = Math.floor(nearest / 12) - 1;
  const base = `${NOTE_NAMES[noteIndex]}${octave}`;
  if (cents === 0) return base;
  return `${base} ${cents > 0 ? '+' : ''}${cents}¢`;
}

export function pitchRange(notes: readonly { pitch: number }[]): { minMidi: number; maxMidi: number } {
  const valid = notes.map((note) => note.pitch).filter(Number.isFinite);
  if (valid.length === 0) return { minMidi: 48, maxMidi: 76 };
  let min = Math.min(...valid);
  let max = Math.max(...valid);
  const pad = 2;
  min -= pad;
  max += pad;
  const minSpan = 12;
  if (max - min < minSpan) {
    const center = (min + max) / 2;
    min = center - minSpan / 2;
    max = center + minSpan / 2;
  }
  return { minMidi: min, maxMidi: max };
}

export function pitchNoteSnapAnchors(
  notes: readonly PitchNote[],
  startMs: number,
  endMs: number,
  enabled = true,
): number[] {
  if (!enabled || notes.length === 0) return [];
  const anchors: number[] = [];
  for (const note of notes) {
    if (note.offset_ms < startMs || note.onset_ms > endMs) continue;
    if (note.onset_ms >= startMs && note.onset_ms <= endMs) anchors.push(Math.round(note.onset_ms));
    if (note.offset_ms >= startMs && note.offset_ms <= endMs) anchors.push(Math.round(note.offset_ms));
  }
  return anchors;
}

export function formatModelBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
