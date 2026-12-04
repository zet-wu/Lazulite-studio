import { expect, it } from 'vitest';
import { formatModelBytes, midiToNoteName, pitchNoteSnapAnchors, pitchRange } from '../src/domain/pitch';

it('formats floating MIDI values into note names and cent offsets', () => {
  expect(midiToNoteName(60)).toBe('C4');
  expect(midiToNoteName(69)).toBe('A4');
  expect(midiToNoteName(69.25)).toBe('A4 +25¢');
  expect(midiToNoteName(68.7)).toBe('A4 -30¢');
  expect(midiToNoteName(Number.NaN)).toBe('--');
});

it('computes adaptive vocal pitch range with padding and minimum span', () => {
  expect(pitchRange([])).toEqual({ minMidi: 48, maxMidi: 76 });
  expect(pitchRange([{ pitch: 60 }])).toEqual({ minMidi: 54, maxMidi: 66 });
  expect(pitchRange([{ pitch: 52 }, { pitch: 70 }])).toEqual({ minMidi: 50, maxMidi: 72 });
});

it('extracts snap anchors from pitch note boundaries within the viewport', () => {
  const notes = [
    { onset_ms: 500, offset_ms: 900, pitch: 60 },
    { onset_ms: 1100, offset_ms: 1500, pitch: 62 },
    { onset_ms: 3000, offset_ms: 3400, pitch: 64 },
  ];
  expect(pitchNoteSnapAnchors(notes, 800, 2000, false)).toEqual([]);
  expect(pitchNoteSnapAnchors(notes, 800, 2000, true)).toEqual([900, 1100, 1500]);
  expect(formatModelBytes(46886125)).toBe('44.7 MB');
});
