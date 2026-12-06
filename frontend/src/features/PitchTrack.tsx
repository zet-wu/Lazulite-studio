import { useContext, useMemo, useRef, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { isBrowserRuntime } from '../adapters/runtime';
import { errorMessage } from '../domain/messages';
import { midiToNoteName, pitchRange } from '../domain/pitch';
import { formatMessage } from '../i18n';
import {Tooltip} from '../shared/Tooltip';
import { TimelineContent } from './TimelineContent';
import { TimelineIndicatorContext, TimelineIndicators } from './TimelineIndicators';
import type { usePitchTrack } from './usePitchTrack';
import styles from './pitch-track.module.css';

type Props = {
  assetId: string | null;
  vocalResultId: string | null;
  vocalLabel?: string;
  startMs: number;
  endMs: number;
  view?: 'collapsed' | 'expanded';
  track: ReturnType<typeof usePitchTrack>;
};

export function PitchTrack({ assetId, vocalResultId, vocalLabel, startMs, endMs, view = 'collapsed', track }: Props) {
  const { t } = useTranslation();
  const { paddingMs = 0 } = useContext(TimelineIndicatorContext);
  const notes = track.notes;
  const lane = useRef<HTMLDivElement>(null);
  const [width,setWidth] = useState(640);
  useEffect(()=>{
    const node=lane.current!;
    const observer=new ResizeObserver(()=>setWidth(node.getBoundingClientRect().width));
    observer.observe(node);setWidth(node.getBoundingClientRect().width);
    return ()=>observer.disconnect();
  }, []);
  const visibleNotes = useMemo(
    () => notes.flatMap((note, index) => (note.offset_ms >= startMs - paddingMs && note.onset_ms <= endMs + paddingMs ? [{ note, index }] : [])),
    [notes, startMs, endMs, paddingMs],
  );
  const { minMidi, maxMidi } = useMemo(() => pitchRange(visibleNotes.length ? visibleNotes.map(item => item.note) : notes), [notes, visibleNotes]);
  const timeSpan = Math.max(1, endMs - startMs);
  const expanded = view === 'expanded';
  const status = isBrowserRuntime ? t('demo.desktopOnly') : !assetId ? t('pitch.noAudio') : !vocalResultId ? t('pitch.noVocal') : track.error ? formatMessage(errorMessage(track.error)) : track.isLoading ? t('pitch.loadingCache') : track.data ? t('pitch.emptyNotes') : t('pitch.noCache');
  return <div className={styles.row} aria-label={t('media.pitchTrack')}>
    <div className={styles.label}><strong data-timeline-text>{t('media.pitchTrack')}</strong>{vocalLabel && <span className={styles.trackHint} title={vocalLabel}>{vocalLabel}</span>}</div>
    <div ref={lane} data-wheel-zoom data-timeline-pan="seek" tabIndex={-1} className={`${styles.lane} ${expanded ? styles.expanded : ''}`}>
      {expanded && notes.length > 0 && <>
        <span className={`${styles.rangeLabel} ${styles.rangeTop}`} aria-hidden="true">{midiToNoteName(Math.round(maxMidi))}</span>
        <span className={`${styles.rangeLabel} ${styles.rangeBottom}`} aria-hidden="true">{midiToNoteName(Math.round(minMidi))}</span>
        {[25, 50, 75].map(top => <span key={top} className={styles.gridLine} style={{top: `${top}%`}} aria-hidden="true" />)}
      </>}
      <TimelineContent>{visibleNotes.map(({ note, index }) => {
        const noteWidth=(note.offset_ms-note.onset_ms)/timeSpan*width;
        const narrow=!expanded && noteWidth<16;
        const label = `${midiToNoteName(Math.round(note.pitch))} (${note.pitch.toFixed(2)}) · ${note.onset_ms}–${note.offset_ms} ms`;
        return <Tooltip key={`${note.onset_ms}:${index}`} content={label} className={`${styles.noteBar} ${expanded ? styles.pitchBar : styles.collapsedBar} ${narrow?styles.narrowHit:''}`} data-alt={index % 2 === 1 || undefined} style={{left: `${(note.onset_ms - startMs) / timeSpan * 100}%`, width: `${(note.offset_ms - note.onset_ms) / timeSpan * 100}%`, ...(expanded ? {top: `${Math.max(8, Math.min(92, (maxMidi - note.pitch) / Math.max(1, maxMidi - minMidi) * 100))}%`} : {})}}>
          <span tabIndex={0} aria-label={label} className={styles.noteFocus} onPointerDown={event=>event.stopPropagation()}>
          {narrow && <><span className={styles.narrowColor} style={{width:noteWidth}}/><span className={styles.narrowMarker}/></>}
          {!expanded && !narrow && <span className={styles.noteName}>{midiToNoteName(Math.round(note.pitch))}</span>}
          </span>
        </Tooltip>;
      })}</TimelineContent>
      <TimelineIndicators playback beats />
      {!notes.length && <div className={styles.overlay}><span role={track.error ? 'alert' : 'status'}>{status}</span></div>}
    </div>
  </div>;
}
