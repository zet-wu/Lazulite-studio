import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { beatGridApi, type BeatEstimate } from '../adapters/http/beat-grid';
import { isBrowserRuntime } from '../adapters/runtime';
import { useDefaultBeatSubdivision } from '../adapters/timeline-preferences';
import {
  formatBpm,
  formatOffsetMs,
  isValidBpm,
  MAX_BPM,
  MIN_BPM,
  roundBpm,
  roundOffsetMs,
  type BeatSubdivision,
} from '../domain/beat-grid';
import { errorMessage } from '../domain/messages';
import type { BeatGrid } from '../domain/project-document';
import { formatMessage } from '../i18n';
import styles from './beat-grid.module.css';

type Props = {
  projectId: string;
  assetId: string | null;
  beatGrid?: BeatGrid;
  locked?: boolean;
  getPlayheadMs: () => number;
  onApply: (beatGrid: BeatGrid | null) => void;
  onPrepareFit?: () => Promise<string | null>;
};

const SUBDIVISIONS: BeatSubdivision[] = ['1/4', '1/8', '1/16'];

export function BeatGridPopover({
  projectId,
  assetId,
  beatGrid,
  locked = false,
  getPlayheadMs,
  onApply,
  onPrepareFit,
}: Props) {
  const { t } = useTranslation();
  const [defaultSubdivision] = useDefaultBeatSubdivision();
  const [open, setOpen] = useState(false);
  const [bpmDraft, setBpmDraft] = useState('120');
  const [offsetDraft, setOffsetDraft] = useState('0');
  const [subdivision, setSubdivision] = useState<BeatSubdivision>(defaultSubdivision);
  const [estimate, setEstimate] = useState<BeatEstimate | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [fitting, setFitting] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [tapCount, setTapCount] = useState(0);

  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const bpmInputRef = useRef<HTMLInputElement>(null);
  const tapTimes = useRef<number[]>([]);
  const requestSeq = useRef(0);
  const requestAbort = useRef<AbortController | null>(null);
  const dialogId = useId();
  const bpmId = useId();
  const offsetId = useId();

  const abortInFlight = () => {
    requestSeq.current++;
    requestAbort.current?.abort();
    requestAbort.current = null;
    setEstimating(false);
    setFitting(false);
  };

  useEffect(() => {
    abortInFlight();
    setEstimate(null);
    setStatus('');
    setError('');
    setTapCount(0);
    tapTimes.current = [];
    setOpen(false);
  }, [projectId, assetId]);

  useEffect(() => () => abortInFlight(), []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        abortInFlight();
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        abortInFlight();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const openPopover = () => {
    setBpmDraft(beatGrid ? formatBpm(beatGrid.bpm) : '120');
    setOffsetDraft(beatGrid ? String(roundOffsetMs(beatGrid.gridOffsetMs)) : '0');
    setSubdivision(beatGrid?.subdivision ?? defaultSubdivision);
    setError('');
    setStatus('');
    setTapCount(0);
    tapTimes.current = [];
    setOpen(true);
    requestAnimationFrame(() => bpmInputRef.current?.focus());
  };

  const closePopover = (restoreFocus = false) => {
    abortInFlight();
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const parsedBpm = Number(bpmDraft);
  const bpmValid = bpmDraft.trim() !== '' && isValidBpm(parsedBpm);
  const parsedOffset = Number(offsetDraft);
  const offsetValid = offsetDraft.trim() !== '' && Number.isFinite(parsedOffset);

  const scaleBpm = (factor: number) => {
    if (!bpmValid) return;
    const next = roundBpm(parsedBpm * factor);
    if (!isValidBpm(next)) return;
    abortInFlight();
    setBpmDraft(formatBpm(next));
    setError('');
  };

  const handleTap = () => {
    const now = performance.now();
    tapTimes.current = [...tapTimes.current.filter((value) => now - value < 3000), now].slice(-8);
    setTapCount(tapTimes.current.length);
    const intervals = tapTimes.current.slice(1).map((value, index) => value - tapTimes.current[index]);
    if (intervals.length >= 2) {
      const sorted = intervals.slice().sort((left, right) => left - right);
      const raw = roundBpm(60_000 / sorted[Math.floor(sorted.length / 2)]);
      if (isValidBpm(raw)) {
        abortInFlight();
        setBpmDraft(formatBpm(raw));
        setError('');
      }
    }
  };

  const handleEstimate = async () => {
    if (!assetId || isBrowserRuntime || estimating || fitting) return;
    abortInFlight();
    const seq = requestSeq.current;
    const controller = new AbortController();
    requestAbort.current = controller;
    setEstimating(true);
    setError('');
    setStatus(t('media.analyzing'));
    const requestedAsset = assetId;
    try {
      const result = await beatGridApi.estimate(projectId, requestedAsset, controller.signal);
      if (seq !== requestSeq.current || controller.signal.aborted || result.asset_id !== assetId) return;
      setEstimate(result);
      if (result.candidates.length === 0) {
        setStatus(t('beatGrid.insufficientSignal'));
        return;
      }
      const best = result.candidates[0];
      setBpmDraft(formatBpm(best.bpm));
      if (best.grid_offset_ms !== null) setOffsetDraft(String(roundOffsetMs(best.grid_offset_ms)));
      setStatus(t('media.bpmDetected', { bpm: formatBpm(best.bpm) }));
    } catch (cause) {
      if (seq !== requestSeq.current || (cause as { name?: string })?.name === 'AbortError') return;
      setStatus('');
      setError(formatMessage(errorMessage(cause)));
    } finally {
      if (requestAbort.current === controller) { requestAbort.current = null; setEstimating(false); }
    }
  };

  const handleSetPlayhead = () => {
    const ms = roundOffsetMs(getPlayheadMs());
    abortInFlight();
    setOffsetDraft(String(ms));
    setStatus(t('beatGrid.offsetFromPlayhead', { offset: formatOffsetMs(ms) }));
    setError('');
  };

  const handleFit = async () => {
    if (!assetId || isBrowserRuntime || estimating || fitting) return;
    if (!bpmValid) {
      setError(t('beatGrid.bpmInvalid'));
      return;
    }
    abortInFlight();
    const seq = requestSeq.current;
    const controller = new AbortController();
    requestAbort.current = controller;
    setFitting(true);
    setError('');
    setStatus(t('beatGrid.fitting'));
    try {
      const revision = await onPrepareFit?.();
      if (seq !== requestSeq.current || controller.signal.aborted) return;
      if (!revision) {
        setStatus('');
        setError(t('beatGrid.saveRequired'));
        return;
      }
      const result = await beatGridApi.fit(projectId, revision, roundBpm(parsedBpm), controller.signal);
      if (seq !== requestSeq.current || controller.signal.aborted) return;
      if (!result.phase) {
        setStatus(t('beatGrid.fitInsufficient', { count: result.onset_count }));
        return;
      }
      const fitted = roundOffsetMs(result.phase.grid_offset_ms);
      setOffsetDraft(String(fitted));
      setStatus(
        t('beatGrid.fitApplied', {
          offset: formatOffsetMs(fitted),
          count: result.onset_count,
          strength: Math.round(result.phase.strength * 100),
        }),
      );
    } catch (cause) {
      if (seq !== requestSeq.current || (cause as { name?: string })?.name === 'AbortError') return;
      setStatus('');
      setError(formatMessage(errorMessage(cause)));
    } finally {
      if (requestAbort.current === controller) { requestAbort.current = null; setFitting(false); }
    }
  };

  const handleApply = () => {
    if (locked) return;
    if (!bpmValid) {
      setError(t('beatGrid.bpmInvalid'));
      return;
    }
    if (!offsetValid) {
      setError(t('beatGrid.offsetInvalid'));
      return;
    }
    try {
      onApply({
        bpm: roundBpm(parsedBpm),
        gridOffsetMs: roundOffsetMs(parsedOffset),
        subdivision,
      });
      closePopover(true);
    } catch (cause) {
      setError(formatMessage(errorMessage(cause)));
    }
  };

  const handleClear = () => {
    if (locked) return;
    try {
      onApply(null);
      closePopover(true);
    } catch (cause) {
      setError(formatMessage(errorMessage(cause)));
    }
  };

  const capsuleText = beatGrid
    ? `${formatBpm(beatGrid.bpm)} BPM · ${beatGrid.subdivision} · ${formatOffsetMs(beatGrid.gridOffsetMs)}`
    : t('beatGrid.unset');

  return (
    <div ref={wrapRef} className={styles.wrap}>
      <button
        ref={triggerRef}
        type="button"
        data-role="secondary"
        className={`${styles.capsule} ${beatGrid ? styles.capsuleActive : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => (open ? closePopover(false) : openPopover())}
      >
        <span>{capsuleText}</span>
        <span className={styles.caret} aria-hidden="true">▾</span>
      </button>

      {open && (
        <div
          id={dialogId}
          role="dialog"
          aria-label={t('beatGrid.title')}
          className={styles.popover}
        >
          <div className={styles.header}>
            <h3>{t('beatGrid.title')}</h3>
          </div>

          <div className={styles.section}>
            <label htmlFor={bpmId} className={styles.label}>BPM</label>
            <div className={styles.row}>
              <input
                ref={bpmInputRef}
                id={bpmId}
                type="number"
                className={styles.numberInput}
                min={MIN_BPM}
                max={MAX_BPM}
                step={0.01}
                disabled={locked}
                value={bpmDraft}
                onChange={(event) => {
                  abortInFlight();
                  setBpmDraft(event.target.value);
                  setError('');
                }}
              />
              <button
                type="button"
                data-role="secondary"
                disabled={locked || !bpmValid || !isValidBpm(roundBpm(parsedBpm * 0.5))}
                onClick={() => scaleBpm(0.5)}
              >
                ×0.5
              </button>
              <button
                type="button"
                data-role="secondary"
                disabled={locked || !bpmValid || !isValidBpm(roundBpm(parsedBpm * 2))}
                onClick={() => scaleBpm(2)}
              >
                ×2
              </button>
              <button
                type="button"
                data-role="secondary"
                disabled={locked}
                onClick={handleTap}
              >
                {tapCount > 0 ? `Tap (${tapCount})` : 'Tap'}
              </button>
              <button
                type="button"
                data-role="secondary"
                disabled={locked || !assetId || isBrowserRuntime || estimating || fitting}
                onClick={() => void handleEstimate()}
              >
                {estimating ? t('media.analyzing') : t('media.autoBpm')}
              </button>
            </div>
          </div>

          {estimate?.stability.status === 'drifting' && (
            <p role="status" className={`${styles.notice} ${styles.warning}`}>
              {t('beatGrid.driftingWarning')}
            </p>
          )}

          {estimate && estimate.candidates.length > 0 && (
            <div className={styles.candidates} aria-label={t('beatGrid.candidates')}>
              {estimate.candidates.slice(0, 4).map((candidate) => (
                <button
                  key={`${candidate.bpm}:${candidate.grid_offset_ms ?? 'none'}`}
                  type="button"
                  data-role="secondary"
                  disabled={locked}
                  className={styles.candidate}
                  onClick={() => {
                    abortInFlight();
                    setBpmDraft(formatBpm(candidate.bpm));
                    if (candidate.grid_offset_ms !== null) {
                      setOffsetDraft(String(roundOffsetMs(candidate.grid_offset_ms)));
                    }
                    setError('');
                  }}
                >
                  <span>{formatBpm(candidate.bpm)} BPM</span>
                  <span className={styles.candidateMeta}>
                    {candidate.grid_offset_ms !== null ? `${formatOffsetMs(candidate.grid_offset_ms)} · ` : ''}
                    {Math.round(candidate.strength * 100)}%
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className={styles.section}>
            <label htmlFor={offsetId} className={styles.label}>{t('beatGrid.offset')}</label>
            <div className={styles.row}>
              <input
                id={offsetId}
                type="number"
                className={styles.numberInput}
                step={0.1}
                disabled={locked}
                value={offsetDraft}
                onChange={(event) => {
                  abortInFlight();
                  setOffsetDraft(event.target.value);
                  setError('');
                }}
              />
              <span className={styles.unit}>ms</span>
              <button
                type="button"
                data-role="secondary"
                disabled={locked || !assetId}
                onClick={handleSetPlayhead}
              >
                {t('beatGrid.usePlayhead')}
              </button>
              <button
                type="button"
                data-role="secondary"
                disabled={locked || !assetId || isBrowserRuntime || !onPrepareFit || estimating || fitting}
                onClick={() => void handleFit()}
              >
                {fitting ? t('beatGrid.fitting') : t('beatGrid.fitOnsets')}
              </button>
            </div>
          </div>

          <div className={styles.section}>
            <span className={styles.label}>{t('beatGrid.subdivision')}</span>
            <div className={styles.segmented} role="radiogroup" aria-label={t('beatGrid.subdivision')}>
              {SUBDIVISIONS.map((item) => (
                <button
                  key={item}
                  type="button"
                  role="radio"
                  aria-checked={subdivision === item}
                  tabIndex={subdivision === item ? 0 : -1}
                  onKeyDown={(event) => {
                    const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
                    if (!direction) return;
                    event.preventDefault();
                    const index = (SUBDIVISIONS.indexOf(item) + direction + SUBDIVISIONS.length) % SUBDIVISIONS.length;
                    setSubdivision(SUBDIVISIONS[index]);
                    (event.currentTarget.parentElement!.children[index] as HTMLElement).focus();
                  }}
                  data-role="secondary"
                  disabled={locked}
                  className={subdivision === item ? styles.segmentActive : ''}
                  onClick={() => setSubdivision(item)}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>

          {status && !error && (
            <p role="status" className={styles.notice}>{status}</p>
          )}
          {error && (
            <p role="alert" className={`${styles.notice} ${styles.error}`}>{error}</p>
          )}

          <div className={styles.footer}>
            {beatGrid && (
              <button
                type="button"
                data-role="secondary"
                className={styles.clearButton}
                disabled={locked}
                onClick={handleClear}
              >
                {t('beatGrid.clear')}
              </button>
            )}
            <button type="button" data-role="secondary" onClick={() => closePopover(true)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-role="primary"
              disabled={locked || !bpmValid || !offsetValid}
              onClick={handleApply}
            >
              {t('beatGrid.apply')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
