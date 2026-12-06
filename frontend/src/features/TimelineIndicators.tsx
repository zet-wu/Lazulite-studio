import type { BeatLine } from '../domain/beat-grid';
import { TimelineContent } from './TimelineContent';
import { createContext, useContext } from 'react';
import styles from './media.module.css';

export type TimelinePreview = { timeMs: number; valid: boolean } | null;
export const TimelineIndicatorContext = createContext<{
  paddingMs?: number; startMs: number; endMs: number; preview: TimelinePreview; publish: (preview: TimelinePreview) => void; beatLines?: readonly BeatLine[];
}>({ startMs: 0, endMs: 1, preview: null, publish: () => {} });

/** Playback position is projected by the transport clock through inherited CSS variables. */
export function TimelineIndicators({ playback = false, beats = false }: { playback?: boolean; beats?: boolean | 'spectrum' }) {
  const { startMs, endMs, preview, beatLines } = useContext(TimelineIndicatorContext);
  const spanMs = Math.max(1, endMs - startMs);
  const visible = preview && preview.timeMs >= startMs && preview.timeMs <= endMs;
  return <>
    {beats && beatLines && beatLines.length > 0 && <TimelineContent>{beatLines.map((line, index) => (
      <span
        key={index}
        aria-hidden="true"
        data-beat-line={line.major ? 'major' : 'minor'}
        className={line.major ? (beats === 'spectrum' ? styles.spectrumBeatLine : styles.beatLine) : (beats === 'spectrum' ? styles.spectrumBeatSubLine : styles.beatSubLine)}
        style={{ left: `${(line.timeMs - startMs) / spanMs * 100}%` }}
      />
    ))}</TimelineContent>}
    {playback && <span aria-hidden="true" data-playhead className={styles.playhead} />}
    {visible && <TimelineContent><span aria-hidden="true" data-drag-guide data-preview-ms={preview.timeMs} data-valid={preview.valid}
      className={styles.dragGuide} style={{ left: `${(preview.timeMs - startMs) / spanMs * 100}%` }} /></TimelineContent>}
  </>;
}
