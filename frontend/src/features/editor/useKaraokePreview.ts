import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { createActiveLineTracker } from '../../domain/active-lines';
import { resolveSequenceIntervals, wipePercent, type PreviewInterval } from '../../domain/karaoke-preview';
import type { LyricDocument } from '../../domain/lyric-document';
import type { KaraokeCue } from '../../domain/karaoke';
import type { TransportHandle } from '../MediaTransport';
import styles from './semantic-editor.module.css';
import cueStyles from '../karaoke.module.css';

const NO_CUES: readonly KaraokeCue[] = [];

type Options = {
  enabled: boolean;
  autoScroll: boolean;
  document: LyricDocument;
  cues?: readonly KaraokeCue[];
  mainRef: RefObject<HTMLElement | null>;
  transport?: RefObject<TransportHandle | null>;
  interactionActive: () => boolean;
  locate: (lineId: string) => void;
};

/** Drive only mounted text nodes; playback never enters row render state. */
export function useKaraokePreview(options: Options) {
  const { enabled, autoScroll, document, cues = NO_CUES, mainRef, transport } = options;
  const latest = useRef(options); latest.current = options;
  const resolved = useMemo(() => {
    const lines = new Map(document.lines.map(line => [line.id, {
      words: resolveSequenceIntervals(line.words),
      rubies: resolveSequenceIntervals(line.words.flatMap(word => word.rubyUnits)),
      cues: new Map<string, KaraokeCue>(),
    }]));
    for (const cue of cues) lines.get(cue.anchor.lineId)?.cues.set(cue.id, cue);
    return lines;
  }, [document, cues]);
  const tracker = useMemo(() => createActiveLineTracker(document.lines), [document]);

  useLayoutEffect(() => {
    if (!enabled) return;
    const root = mainRef.current!;
    let frame = 0, located: string | null = null;
    const write = (node: HTMLElement | null, interval: PreviewInterval) => {
      if (!node) return;
      const value = `${wipePercent(interval, positionMs)}%`;
      if (node.style.getPropertyValue('--karaoke-wipe') !== value) node.style.setProperty('--karaoke-wipe', value);
    };
    let positionMs = 0;
    const sync = () => {
      positionMs = transport?.current?.getPositionMs() ?? 0;
      for (const line of root.querySelectorAll<HTMLElement>('[data-line-id]')) {
        const intervals = resolved.get(line.dataset.lineId!);
        if (!intervals) continue;
        for (const word of line.querySelectorAll<HTMLElement>('[data-word-id]')) {
          const interval = intervals.words.get(word.dataset.wordId!);
          if (interval) write(word.querySelector(`.${styles.syncBody} .${styles.syncText} > span`), interval);
        }
        for (const ruby of line.querySelectorAll<HTMLElement>('[data-ruby-id]')) {
          const interval = intervals.rubies.get(ruby.dataset.rubyId!);
          if (interval) write(ruby.querySelector(`.${styles.syncText} > span`), interval);
        }
        for (const cue of line.querySelectorAll<HTMLElement>('[data-cue-id]')) {
          const interval = intervals.cues.get(cue.dataset.cueId!);
          if (interval) write(cue.querySelector(`.${cueStyles.cueText}`), interval);
        }
      }
      if (autoScroll && transport?.current?.isPlaying()) {
        const active = tracker.firstId(positionMs);
        if (active !== located && !latest.current.interactionActive()) {
          located = active;
          if (active) latest.current.locate(active);
        }
      } else located = null;
      frame = requestAnimationFrame(sync);
    };
    sync();
    return () => {
      cancelAnimationFrame(frame);
      for (const node of root.querySelectorAll<HTMLElement>('[style]')) node.style.removeProperty('--karaoke-wipe');
    };
  }, [enabled, autoScroll, resolved, tracker, mainRef, transport]);
}
