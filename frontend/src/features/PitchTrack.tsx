import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../adapters/http/client';
import { subscribeProjectEvents } from '../adapters/http/events';
import type { Job } from '../adapters/http/jobs';
import { pitchApi, type PitchLanguage, type PitchModelId, type PitchNote, type PitchTrack as PitchTrackData } from '../adapters/http/pitch';
import { isBrowserRuntime } from '../adapters/runtime';
import { errorMessage } from '../domain/messages';
import { midiToNoteName, pitchRange } from '../domain/pitch';
import { formatMessage } from '../i18n';
import { Select } from '../shared/Select';
import { TimelineContent } from './TimelineContent';
import { TimelineIndicatorContext, TimelineIndicators } from './TimelineIndicators';
import styles from './pitch-track.module.css';

type Props = {
  projectId: string;
  assetId: string | null;
  vocalResultId: string | null;
  vocalLabel?: string;
  startMs: number;
  endMs: number;
  locked?: boolean;
  onNotesChange?: (notes: PitchNote[]) => void;
};

const ACTIVE_STATUSES = new Set(['queued', 'running', 'cancel_requested']);

function isNotAvailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.body.code === 'pitch_not_available';
}

function isSourceConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.body.code === 'source_conflict';
}

function stageLabel(t: (key: string) => string, job: Job): string {
  if (job.status === 'cancel_requested') return t('task.cancelling');
  if (job.stage === 'pitch_loading_model') return t('pitch.stageLoading');
  if (job.stage === 'pitch_transcribing') return t('pitch.stageTranscribing');
  return t('pitch.stagePreparing');
}

export function PitchTrack({
  projectId,
  assetId,
  vocalResultId,
  vocalLabel,
  startMs,
  endMs,
  locked = false,
  onNotesChange,
}: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { paddingMs = 0 } = useContext(TimelineIndicatorContext);
  const drawStartMs = startMs - paddingMs;
  const drawEndMs = endMs + paddingMs;

  const [selectedModel, setSelectedModel] = useState<PitchModelId | ''>('');
  const [selectedLanguage, setSelectedLanguage] = useState<PitchLanguage | ''>('');
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const [terminalJob, setTerminalJob] = useState<Job | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [actionError, setActionError] = useState('');
  const [hoveredNote, setHoveredNote] = useState<PitchNote | null>(null);
  const pendingKeyRef = useRef<string | null>(null);

  // Reset transient UI state when project, source asset, or vocal track changes.
  useEffect(() => {
    setActiveJob(null);
    setTerminalJob(null);
    setActionError('');
    setSubmitting(false);
    setCancelling(false);
    setHoveredNote(null);
    pendingKeyRef.current = null;
  }, [projectId, assetId, vocalResultId]);

  const modelsQuery = useQuery({
    queryKey: ['pitch-models'],
    queryFn: () => pitchApi.models(false),
    enabled: !isBrowserRuntime && !!assetId,
    staleTime: 30_000,
    retry: false,
  });

  const trackQuery = useQuery<PitchTrackData | null>({
    queryKey: ['pitch-track', projectId, assetId, vocalResultId],
    queryFn: async ({ signal }) => {
      if (!assetId || !vocalResultId) return null;
      try {
        return await pitchApi.getTrack(projectId, assetId, vocalResultId, undefined, signal);
      } catch (cause) {
        if (isNotAvailable(cause)) return null;
        throw cause;
      }
    },
    enabled: !isBrowserRuntime && !!assetId && !!vocalResultId,
    staleTime: 60_000,
    retry: false,
  });

  const notes = trackQuery.data?.notes ?? [];
  useEffect(() => {
    onNotesChange?.(notes);
  }, [notes, onNotesChange]);

  useEffect(() => () => onNotesChange?.([]), [onNotesChange]);

  // Poll and listen to SSE while a pitch job is active.
  useEffect(() => {
    if (!activeJob || !ACTIVE_STATUSES.has(activeJob.status)) return;
    let alive = true;
    const jobId = activeJob.id;

    const syncJob = async () => {
      try {
        const fresh = await pitchApi.getJob(jobId);
        if (!alive) return;
        if (ACTIVE_STATUSES.has(fresh.status)) {
          setActiveJob(fresh);
          return;
        }
        setActiveJob(null);
        setCancelling(false);
        setTerminalJob(fresh);
        pendingKeyRef.current = null;
        if (fresh.status === 'succeeded') {
          void queryClient.invalidateQueries({ queryKey: ['pitch-track', projectId, assetId, vocalResultId] });
        }
      } catch {
        // Keep polling on transient read errors.
      }
    };

    const unsubscribe = subscribeProjectEvents(projectId, {
      onJobUpdated: (event) => {
        if (event.job_id === jobId) void syncJob();
      },
      onResync: () => {
        void syncJob();
      },
    });
    const timer = window.setInterval(() => void syncJob(), 1000);
    return () => {
      alive = false;
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [activeJob?.id, activeJob?.status, assetId, projectId, queryClient, vocalResultId]);

  const readyModels = useMemo(
    () => modelsQuery.data?.items.filter((item) => item.status === 'ready') ?? [],
    [modelsQuery.data],
  );
  const hasReadyModel = readyModels.length > 0;

  const effectiveModel = useMemo(() => {
    if (selectedModel && readyModels.some((item) => item.id === selectedModel)) return selectedModel;
    const recommended = modelsQuery.data?.recommended_model_id;
    if (recommended && readyModels.some((item) => item.id === recommended)) return recommended;
    return readyModels[0]?.id ?? '';
  }, [modelsQuery.data?.recommended_model_id, readyModels, selectedModel]);

  const availableLanguages = useMemo(() => {
    const model = readyModels.find((item) => item.id === effectiveModel);
    return model?.languages ?? [];
  }, [effectiveModel, readyModels]);

  const startAnalysis = async (reuseKey = false) => {
    if (locked || isBrowserRuntime || !assetId || !vocalResultId || submitting || activeJob) return;
    const key = reuseKey && pendingKeyRef.current ? pendingKeyRef.current : crypto.randomUUID();
    pendingKeyRef.current = key;
    setSubmitting(true);
    setActionError('');
    setTerminalJob(null);
    try {
      const job = await pitchApi.createJob(
        projectId,
        {
          asset_id: assetId,
          vocal_result_id: vocalResultId,
          model_id: selectedModel || null,
          language: selectedLanguage || null,
          device: 'auto',
        },
        key,
      );
      setActiveJob(job);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409 && cause.body.code === 'project_busy') {
        setActionError(t('pitch.projectBusy'));
      } else {
        setActionError(formatMessage(errorMessage(cause)));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const retryOnCpu = async () => {
    if (locked || !terminalJob || submitting || activeJob) return;
    setSubmitting(true);
    setActionError('');
    try {
      const job = await pitchApi.retryCpu(terminalJob.id);
      setTerminalJob(null);
      setActiveJob(job);
    } catch (cause) {
      setActionError(formatMessage(errorMessage(cause)));
    } finally {
      setSubmitting(false);
    }
  };

  const cancelJob = async () => {
    if (!activeJob || cancelling) return;
    setCancelling(true);
    setActionError('');
    try {
      const next = await pitchApi.cancel(activeJob.id);
      if (ACTIVE_STATUSES.has(next.status)) {
        setActiveJob(next);
      } else {
        setActiveJob(null);
        setCancelling(false);
        setTerminalJob(next);
      }
    } catch (cause) {
      setCancelling(false);
      setActionError(formatMessage(errorMessage(cause)));
    }
  };

  const visibleNotes = useMemo(() => {
    if (endMs <= startMs || notes.length === 0) return [];
    return notes.filter((note) => note.offset_ms >= drawStartMs && note.onset_ms <= drawEndMs);
  }, [drawEndMs, drawStartMs, endMs, notes, startMs]);

  const { minMidi, maxMidi } = useMemo(
    () => pitchRange(visibleNotes.length > 0 ? visibleNotes : notes),
    [notes, visibleNotes],
  );
  const midiSpan = Math.max(1, maxMidi - minMidi);
  const timeSpan = Math.max(1, endMs - startMs);

  const sourceConflict = isSourceConflict(trackQuery.error);
  const readError = trackQuery.isError && !sourceConflict ? formatMessage(errorMessage(trackQuery.error)) : '';

  let statusText = '';
  let statusIsError = false;
  if (isBrowserRuntime) {
    statusText = t('demo.desktopOnly');
  } else if (!assetId) {
    statusText = t('pitch.noAudio');
  } else if (!vocalResultId) {
    statusText = t('pitch.noVocal');
  } else if (sourceConflict) {
    statusText = t('pitch.sourceConflict');
    statusIsError = true;
  } else if (actionError) {
    statusText = actionError;
    statusIsError = true;
  } else if (readError) {
    statusText = readError;
    statusIsError = true;
  } else if (activeJob) {
    statusText = stageLabel(t, activeJob);
  } else if (terminalJob && terminalJob.status === 'cancelled') {
    statusText = t('pitch.cancelled');
  } else if (terminalJob && ['failed', 'interrupted'].includes(terminalJob.status)) {
    statusText = terminalJob.error?.message || t('pitch.failed');
    statusIsError = true;
  } else if (modelsQuery.isSuccess && !hasReadyModel) {
    statusText = t('pitch.modelUnavailable');
  } else if (trackQuery.isLoading) {
    statusText = t('pitch.loadingCache');
  } else if (trackQuery.data && notes.length === 0) {
    statusText = t('pitch.emptyNotes');
  } else if (!trackQuery.data) {
    statusText = t('pitch.noCache');
  }

  const canAnalyze = !locked && !isBrowserRuntime && !!assetId && !!vocalResultId && hasReadyModel && !submitting && !activeJob && !sourceConflict;

  return (
    <div className={styles.container}>
      <div className={styles.row} aria-label={t('media.pitchTrack')}>
        <div className={styles.label}>
          <strong data-timeline-text>{t('media.pitchTrack')}</strong>
          {vocalLabel && <span className={styles.trackHint} title={vocalLabel}>{vocalLabel}</span>}
        </div>
        <div data-wheel-zoom data-timeline-pan="seek" tabIndex={-1} className={styles.lane}>
          {notes.length > 0 && (
            <>
              <span className={`${styles.rangeLabel} ${styles.rangeTop}`} aria-hidden="true">
                {midiToNoteName(Math.round(maxMidi))}
              </span>
              <span className={`${styles.rangeLabel} ${styles.rangeBottom}`} aria-hidden="true">
                {midiToNoteName(Math.round(minMidi))}
              </span>
              <span className={styles.gridLine} style={{ top: '25%' }} aria-hidden="true" />
              <span className={styles.gridLine} style={{ top: '50%' }} aria-hidden="true" />
              <span className={styles.gridLine} style={{ top: '75%' }} aria-hidden="true" />
            </>
          )}
          <TimelineContent>
            {visibleNotes.map((note, index) => {
              const leftPct = ((note.onset_ms - startMs) / timeSpan) * 100;
              const widthPct = (Math.max(10, note.offset_ms - note.onset_ms) / timeSpan) * 100;
              const topPct = Math.max(8, Math.min(92, ((maxMidi - note.pitch) / midiSpan) * 100));
              const noteLabel = `${midiToNoteName(note.pitch)} (${note.pitch.toFixed(2)}) · ${note.onset_ms}–${note.offset_ms} ms`;
              return (
                <button
                  key={`${note.onset_ms}:${note.offset_ms}:${index}`}
                  type="button"
                  className={styles.noteBar}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%`, top: `${topPct}%` }}
                  aria-label={noteLabel}
                  title={noteLabel}
                  onMouseEnter={() => setHoveredNote(note)}
                  onMouseLeave={() => setHoveredNote((current) => (current === note ? null : current))}
                  onFocus={() => setHoveredNote(note)}
                  onBlur={() => setHoveredNote((current) => (current === note ? null : current))}
                />
              );
            })}
          </TimelineContent>
          <TimelineIndicators playback />
          {notes.length === 0 && statusText && (
            <div className={styles.overlay}>
              <span role={statusIsError ? 'alert' : 'status'} className={statusIsError ? styles.errorText : undefined}>
                {statusText}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className={styles.statusBar}>
        <div className={styles.meta}>
          {hoveredNote ? (
            <span>
              {midiToNoteName(hoveredNote.pitch)} ({hoveredNote.pitch.toFixed(2)}) · {hoveredNote.onset_ms}–{hoveredNote.offset_ms} ms
            </span>
          ) : statusText && notes.length > 0 ? (
            <span role={statusIsError ? 'alert' : 'status'} className={statusIsError ? styles.errorText : undefined}>
              {statusText}
            </span>
          ) : trackQuery.data ? (
            <span>
              {trackQuery.data.model_id} · {t('pitch.noteCount', { count: notes.length })}
            </span>
          ) : null}
        </div>

        {!isBrowserRuntime && assetId && vocalResultId && !sourceConflict && (
          <div className={styles.actions}>
            {hasReadyModel && !activeJob && (
              <>
                <Select
                  aria-label={t('pitch.modelSelect')}
                  disabled={locked || submitting}
                  value={selectedModel}
                  onChange={(event) => {
                    setSelectedModel(event.target.value as PitchModelId | '');
                    setSelectedLanguage('');
                  }}
                >
                  <option value="">{t('pitch.autoModel')}</option>
                  {readyModels.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </Select>
                {availableLanguages.length > 0 && (
                  <Select
                    aria-label={t('pitch.languageSelect')}
                    disabled={locked || submitting}
                    value={selectedLanguage}
                    onChange={(event) => setSelectedLanguage(event.target.value as PitchLanguage | '')}
                  >
                    <option value="">{t('pitch.autoLanguage')}</option>
                    {availableLanguages.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}
                      </option>
                    ))}
                  </Select>
                )}
              </>
            )}

            {activeJob ? (
              <button type="button" data-role="secondary" disabled={cancelling} onClick={() => void cancelJob()}>
                {t('task.cancel')}
              </button>
            ) : (
              <>
                {terminalJob?.error?.cpu_retry && (
                  <button type="button" data-role="secondary" disabled={locked || submitting} onClick={() => void retryOnCpu()}>
                    {t('task.retryCpu')}
                  </button>
                )}
                {actionError && pendingKeyRef.current ? (
                  <button type="button" data-role="secondary" disabled={!canAnalyze} onClick={() => void startAnalysis(true)}>
                    {t('vocal.retry')}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-role={trackQuery.data ? 'secondary' : 'primary'}
                    disabled={!canAnalyze}
                    onClick={() => void startAnalysis(false)}
                  >
                    {trackQuery.data ? t('pitch.reanalyze') : t('pitch.analyze')}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
