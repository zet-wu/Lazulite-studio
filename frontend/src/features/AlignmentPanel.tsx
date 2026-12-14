import { isBrowserRuntime } from '../adapters/runtime';
import { BrowserAudioEntry } from './BrowserAudioEntry';
import type { AlignmentScope } from './AudioReviewContext';
import { preferences } from '../adapters/preferences';
import { alignmentDefaults, resolveDefaultModel } from '../adapters/studio-preferences';
import { Select } from '../shared/Select';
import { capabilityReason, taskError } from './task-messages';
import { message as describeMessage, messageList, MessageError, errorMessage, type Message } from '../domain/messages';
import { useMessageText } from '../shared/useMessageText';
import { i18n } from '../i18n';
import { useTranslation } from 'react-i18next';
import { useProjectJobs } from './useProjectJobs';
import { BooleanField, IconButton } from '../shared/Controls';
import { useNotice, type Notice } from '../shared/MessageBar';
import { useTrayEntry } from './FloatingTray';
import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createPortal } from 'react-dom';
import { alignmentApi, defaultAlignmentOptions, type AlignmentSummary, type AlignmentCatalog } from '../adapters/http/alignment';
import { jobsApi } from '../adapters/http/jobs';
import { studioApi } from '../adapters/http/client';
import { mergeAlignment } from '../domain/alignment';
import type { ProjectDocument } from '../domain/project-document';
import { SettingField, SettingToggle } from '../shared/SettingsFields';
import { Tooltip } from '../shared/Tooltip';
import { SmartExtendField } from './SmartExtendField';
import fields from '../shared/settings-fields.module.css';
import styles from './alignment.module.css';
import { SettingsDialog } from './editor/SettingsDialog';
import { useAudioReview } from './AudioReviewContext';

export type AlignmentControl = {
  locked: boolean;
  lock: () => { source: ProjectDocument; release: () => void; apply: (project: ProjectDocument) => void };
  save: () => Promise<{ revision: string } | undefined>;
};

type AlignmentRunOptions = ReturnType<typeof defaultAlignmentOptions> & {
  model_preview?: string;
  gap_threshold_ms: number;
};

type PendingRun = {
  id: string;
  revision: string;
  options: AlignmentRunOptions;
  source: string;
};

const ACTIVE_STATUSES = new Set(['queued', 'running', 'cancel_requested']);

function FullAlignmentPanel({
  pid,
  assetId,
  durationMs,
  project,
  dirty = false,
  control,
  visible,
  finishDraft,
}: {
  pid: string;
  assetId?: string;
  durationMs: number | null;
  project: ProjectDocument;
  dirty?: boolean;
  control: AlignmentControl;
  visible: boolean;
  finishDraft: () => boolean;
}) {
  useTranslation();
  const ui = useAudioReview();
  const queryClient = useQueryClient();
  const [catalog, setCatalog] = useState<AlignmentCatalog | null>(null);
  const [model, setModel] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const fusion = model === 'fusion';
  const singleSmartExtend = useRef<AlignmentRunOptions['smart_extend']>('auto');
  const [defaultMissing, setDefaultMissing] = useState(false);
  const [previewRevision, setPreviewRevision] = useState('');
  const [previewError, setPreviewError] = useState('');
  const previewSerial = useRef(0);
  const [previewAttempt, setPreviewAttempt] = useState(0);

  const caps = useQuery({ queryKey: ['capabilities'], queryFn: () => studioApi.getCapabilities() });
  const jobs = useProjectJobs(pid, visible);
  const [dialog, setDialog] = useState(false);
  const catalogQuery=useQuery({queryKey:['alignment-models'],queryFn:()=>alignmentApi.models(),enabled:dialog});
  const memberLabels=useRef<Record<string,string>>({});
  useEffect(()=>{
    if(!dialog||!catalogQuery.data)return;
    for(const item of catalogQuery.data.items)if(item.id)memberLabels.current[item.id]=item.label??item.name;
    setCatalog(catalogQuery.data);
  },[dialog,catalogQuery.data]);
  const [options, setOptions] = useState(defaultAlignmentOptions);
  const [summary, setSummary] = useState<AlignmentSummary | null>(null);
  const [gapDraft, setGapDraft] = useState('500');
  const [gapError, setGapError] = useMessageText('');
  const gapErrorId = useId();
  const toneReasonId = useId();
  const [message, setMessage] = useNotice();
  const [connection, setConnection] = useNotice();
  const recent = useRef<Notice | null>(null);
  const launchButton = useRef<HTMLButtonElement>(null);
  const resultMessage = (text: string | Message, role: Notice['role'] = 'alert', timeout?: number, taskId?: string) => {
    recent.current = setMessage(text, role, timeout, taskId);
    if (recent.current) {
      recent.current.origin = launchButton.current;
      if (taskId) {
        recent.current.onDismiss = () => {
          void jobsApi.acknowledge(taskId, 'dismissed').catch(error => setMessage(errorMessage(error)));
        };
      }
    }
  };
  const [launching, setLaunching] = useState(false);
  const [opening, setOpening] = useState(false);
  const [failedRun, setFailedRun] = useState<PendingRun | null>(null);
  const [pendingRun, setPendingRun] = useState<PendingRun | null>(null);
  const handledRuns = useRef(new Set<string>());
  const handledAlignmentRequest = useRef(ui.alignmentRequest);
  const mounted = useRef(true);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const projectRef = useRef(project);
  projectRef.current = project;
  const durationRef = useRef(durationMs);
  durationRef.current = durationMs;
  const assetIdRef = useRef(assetId);
  assetIdRef.current = assetId;

  useEffect(() => {
    if (pendingRun?.id) ui.claimJobId(pendingRun.id);
  }, [pendingRun?.id, ui.claimJobId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [pid]);

  const capability = caps.data?.items.find((c) => c.id === 'job.alignment');
  const activeJob = jobs.data?.items.find((j) => ['vocal', 'alignment', 'pitch'].includes(j.kind) && ACTIVE_STATUSES.has(j.status));
  const available = catalog?.items.filter(item => item.status === 'ready' && item.id) ?? [];
  const selectedModel = catalog?.items.find(item => item.id === model && item.status === 'ready');
  const effectiveSmartExtend = fusion || selectedModel?.supports_smart_extend === false ? 'auto' : options.smart_extend;
  const toneRestriction = fusion || selectedModel?.supports_tone_digits === false
    ? t('alignment.toneDigitsUnsupported')
    : !options.normalize_input ? t('alignment.toneDigitsNeedConversion') : undefined;
  const active = Boolean(activeJob);
  const runningAlignment = activeJob?.kind === 'alignment' || launching;
  const unavailable = (scope: AlignmentScope | null) => !assetId
    ? t('alignment.uploadRequired')
    : durationMs === null
      ? t('alignment.durationUnknown')
      : scope === null && !project.lyrics.lines.some((l) => !project.editing.skippedAlignmentLineIds.includes(l.id))
        ? t('alignment.noLines')
        : !capability?.enabled
          ? capability
            ? capabilityReason(capability)
            : t('alignment.checkingModels')
          : active
            ? t('alignment.busy')
            : null;
  const reason = unavailable(null);

  useEffect(() => {
    if (!pendingRun) {
      setConnection(null);
      return;
    }
    if (jobs.isError) {
      setConnection(describeMessage('task.reconnecting', { diagnostic: (jobs.error as Error)?.message ?? '' }));
    } else {
      setConnection(null);
    }
  }, [pendingRun, jobs.isError, jobs.error, setConnection]);

  useEffect(() => {
    if (!pendingRun || !jobs.data?.items) return;
    const job = jobs.data.items.find((item) => item.id === pendingRun.id);
    if (!job || ACTIVE_STATUSES.has(job.status) || handledRuns.current.has(job.id)) return;
    handledRuns.current.add(job.id);

    if (job.status === 'succeeded') {
      void (async () => {
        try {
          const result = await alignmentApi.result(job.id);
          const current = await studioApi.getDocumentEnvelope(pid);
          if (!mounted.current) return;
          if (
            dirtyRef.current ||
            current.revision !== pendingRun.revision ||
            result.binding.revision !== pendingRun.revision ||
            result.binding.project_id !== pid ||
            result.binding.asset_id !== assetIdRef.current ||
            JSON.stringify(result.selection ?? null) !== JSON.stringify(pendingRun.options.scope_ids)
          ) {
            throw new MessageError(describeMessage('alignment.sourceChanged'));
          }
          if (durationRef.current === null) {
            throw new MessageError(describeMessage('alignment.resultDurationUnknown'));
          }
          const lock = control.lock();
          try {
            const merged = mergeAlignment(
              lock.source,
              result,
              durationRef.current,
              pendingRun.options.clear_unmatched,
              pendingRun.options.merge_short_gaps ? pendingRun.options.gap_threshold_ms : null,
            );
            lock.apply(merged.project);
            void jobsApi.acknowledge(job.id, 'applied').catch(error => setMessage(errorMessage(error)));
            resultMessage(
              messageList([
                ...(result.normalization && (result.normalization.clipped || result.normalization.dropped)
                  ? [
                      describeMessage('task.normalized', {
                        clipped: result.normalization.clipped,
                        dropped: result.normalization.dropped,
                      }),
                    ]
                  : []),
                describeMessage(merged.project === lock.source ? 'alignment.noChanges' : 'alignment.updated'),
                ...(result.smart_extend?.applied ? [describeMessage(result.smart_extend.source === 'game_chain'
                  ? 'alignment.extendNotes'
                  : result.smart_extend.fallback_reason === 'original_audio' ? 'alignment.extendOriginal'
                    : result.smart_extend.fallback_reason === 'pitch_empty' ? 'alignment.extendEmpty' : 'alignment.extendUnavailable')] : []),
                ...(merged.mergedGaps ? [describeMessage('alignment.mergedGaps', { count: merged.mergedGaps })] : []),
                ...(merged.cleared.length ? [describeMessage('alignment.cleared', { count: merged.cleared.length })] : []),
                ...(merged.retained.length ? [describeMessage('alignment.retained', { count: merged.retained.length })] : []),
              ]),
              'status',
              merged.retained.length || merged.cleared.length ? 8000 : 4000,
            );
          } finally {
            lock.release();
          }
        } catch (error) {
          if (mounted.current) resultMessage(errorMessage(error));
        } finally {
          if (mounted.current) {
            setPendingRun((current) => (current?.id === job.id ? null : current));
            setConnection(null);
          }
        }
      })();
      return;
    }

    setFailedRun(pendingRun);
    resultMessage(
      job.error
        ? taskError(job.error)
        : job.status === 'cancelled'
          ? describeMessage('alignment.cancelled')
          : describeMessage('task.interruptedRetry'),
      job.status === 'cancelled' ? 'status' : 'alert',
      job.status === 'cancelled' ? 4000 : undefined,
      job.id,
    );
    setPendingRun((current) => (current?.id === job.id ? null : current));
    setConnection(null);
  }, [pendingRun, jobs.data?.items, pid, control, setConnection]);

  const open = async (scope: AlignmentScope | null = null) => {
    if (!finishDraft()) return;
    setOpening(true);
    setMessage('');
    const defaults = alignmentDefaults();
    const defaultModel = preferences.getItem('studio:alignment-model');
    setOptions({...defaults,scope_ids:scope?.scopeIds ?? null,scope_envelope_ids:scope?.envelopeIds ?? null});
    setGapDraft(String(defaults.gap_threshold_ms));
    setGapError('');
    try {
      const saved = await control.save();
      if (!saved) throw new MessageError(describeMessage('alignment.saveRequired'));
      const data = await alignmentApi.models();
      if (mounted.current) {
        queryClient.setQueryData(['alignment-models'],data);
        for(const item of data.items)if(item.id)memberLabels.current[item.id]=item.label??item.name;
        setCatalog(data);
        setMembers(data.default_fusion_model_ids);
        singleSmartExtend.current = defaults.smart_extend;
        const selected = resolveDefaultModel(data.items, defaultModel);
        const selectedItem = data.items.find((item) => item.id === selected.id && item.status === 'ready');
        if (selectedItem?.supports_smart_extend === false) {
          setOptions((current) => ({ ...current, smart_extend: 'auto' }));
        }
        setModel(selected.id);
        setDefaultMissing(selected.missing);
        setSummary(null);
        setPreviewRevision(saved.revision);
        setDialog(true);
      }
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      if (mounted.current) setOpening(false);
    }
  };

  useEffect(() => {
    if (ui.alignmentRequest === handledAlignmentRequest.current) return;
    handledAlignmentRequest.current = ui.alignmentRequest;
    const scopeIds = ui.alignmentScope;
    ui.setAlignmentScope(null);
    if (!dialog && !active && !launching && !opening && !unavailable(scopeIds)) {
      void open(scopeIds);
    }
  }, [ui.alignmentRequest, dialog, active, launching, opening, reason]);

  useEffect(() => {
    const serial = ++previewSerial.current;
    setSummary(null);
    setPreviewError('');
    if (!dialog || (fusion ? members.length < 2 : !selectedModel)) return;
    if(fusion&&members.some(id=>!available.some(item=>item.id===id))){setPreviewError(t('alignment.modelMissing'));return;}
    let alive = true;
    const previewOptions = effectiveSmartExtend === options.smart_extend ? options : { ...options, smart_extend: effectiveSmartExtend };
    void alignmentApi
      .preview(pid, previewRevision, model, previewOptions, fusion ? members : undefined)
      .then((data) => {
        if (alive && serial === previewSerial.current) {
          setSummary(data);
          if (!data.hint_count) setOptions((current) => ({ ...current, use_hints: false }));
        }
      })
      .catch((e) => {
        if (alive && serial === previewSerial.current) setPreviewError((e as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [
    dialog,
    pid,
    previewRevision,
    model,
    members,
    options.normalize_input,
    options.smart_extend,
    options.audio_source,
    options.crop_vocals,
    options.use_hints,
    options.line_blank,
    options.rest_blank,
    options.rest_token,
    options.strip_tone_digits,
    options.convert_particles,
    options.vocal_result_id,
    options.scope_ids,
    options.scope_envelope_ids,
    catalog,
    previewAttempt,
  ]);

  const start = async () => {
    if (launching || active) return;
    const threshold = options.merge_short_gaps ? Number(gapDraft) : 500;
    if (options.merge_short_gaps && (!gapDraft.trim() || !Number.isSafeInteger(threshold) || threshold <= 0)) {
      setGapError(describeMessage('alignment.gapRange'));
      return;
    }
    if (!summary?.emitting_count) return;
    const selected: AlignmentRunOptions = {
      ...options,
      smart_extend: effectiveSmartExtend,
      model_preview: summary!.model_preview,
      gap_threshold_ms: threshold,
    };
    const capturedSource = JSON.stringify(projectRef.current);
    setDialog(false);
    setLaunching(true);
    setMessage('');
    setConnection('');
    recent.current = null;
    try {
      const saved = await control.save();
      if (!saved) throw new MessageError(describeMessage('alignment.revisionUnknown'));
      const key = crypto.randomUUID();
      let job;
      try {
        job = await alignmentApi.start(pid, saved.revision, selected, key);
      } catch (e) {
        if (e instanceof TypeError) {
          job = await alignmentApi.start(pid, saved.revision, selected, key);
        } else {
          throw e;
        }
      }
      setPendingRun({
        id: job.id,
        revision: saved.revision,
        options: selected,
        source: capturedSource,
      });
      await queryClient.invalidateQueries({ queryKey: ['vocal-jobs', pid] });
    } catch (e) {
      if (mounted.current) resultMessage(errorMessage(e));
    } finally {
      if (mounted.current) setLaunching(false);
    }
  };

  useTrayEntry(
    'alignment-message',
    message
      ? {
          kind: 'notice',
          version: `${message.taskId ?? ''}:${message.role}:${active}:${control.locked}:${Boolean(reason)}`,
          notice: message,
          actions:
            message.taskId && message.role === 'alert' ? (
              <IconButton
                icon="refresh"
                label={t('alignment.retry')}
                data-role="secondary"
                disabled={runningAlignment || control.locked || !!unavailable(failedRun?.options.scope_ids ? {scopeIds:failedRun.options.scope_ids,envelopeIds:failedRun.options.scope_envelope_ids ?? []} : null)}
                onClick={() => void open(failedRun?.options.scope_ids ? {scopeIds:failedRun.options.scope_ids,envelopeIds:failedRun.options.scope_envelope_ids ?? []} : null)}
              />
            ) : undefined,
        }
      : null,
  );
  useTrayEntry('alignment-connection', connection ? { kind: 'notice', notice: connection } : null);

  const button = (
    <span className={styles.entry}>
      <button
        ref={launchButton}
        data-role="primary"
        disabled={!!reason || opening || runningAlignment || control.locked}
        onClick={() => void open()}
      >
        {runningAlignment ? t('task.aligning') : t('settings.alignment')}
      </button>
      {reason && !runningAlignment && <small>{reason}</small>}
      {!runningAlignment && recent.current && (
        <button
          data-role="inline"
          onClick={() => {
            const notice = recent.current!;
            setMessage(notice.text, notice.role, notice.timeout, notice.taskId);
          }}
        >
          {t('alignment.recent')}
        </button>
      )}
    </span>
  );

  const toneToggle = (
    <SettingToggle
      label={t('alignment.stripTones')}
      checked={!toneRestriction && options.strip_tone_digits}
      disabled={Boolean(toneRestriction)}
      onChange={(value) => {
        setSummary(null);
        setOptions({ ...options, strip_tone_digits: value });
      }}
    />
  );

  return (
    <>
      {visible && ui.alignmentHost && createPortal(button, ui.alignmentHost)}
      {dialog && (
        <SettingsDialog
          title={t(options.scope_ids ? 'alignment.local' : 'settings.alignment')}
          close={() => setDialog(false)}
          feedback={[
            defaultMissing && !model && { id: 'default-missing', text: t('settings.defaultModelMissing'), dismissible: false },
            catalog?.error && { id: 'catalog-error', text: catalog.error, dismissible: false },
            previewError && {
              id: 'preview-error',
              text: previewError,
              dismissible: false,
              actions: (
                <IconButton
                  icon="refresh"
                  data-role="secondary"
                  label={t('common.retry')}
                  onClick={() => setPreviewAttempt((value) => value + 1)}
                />
              ),
            },
          ]}
          actions={
            <>
              <button data-role="secondary" data-initial-focus onClick={() => setDialog(false)}>
                {t('common.cancel')}
              </button>
              <button data-role="primary" disabled={!summary?.emitting_count} onClick={() => void start()}>
                {t('alignment.start')}
              </button>
            </>
          }
        >
          <SettingField label={t('alignment.model')}>
            <Select
              value={model}
              onChange={(e) => {
                const next = e.target.value;
                if (next !== model) {
                  setSummary(null);
                  const nextModel = catalog?.items.find((item) => item.id === next && item.status === 'ready');
                  if (!fusion && selectedModel?.supports_smart_extend !== false) {
                    singleSmartExtend.current = options.smart_extend;
                  }
                  if (next === 'fusion') {
                    setOptions(current => ({ ...current, audio_source: 'vocals', smart_extend: 'auto', strip_tone_digits: false }));
                  } else {
                    const nextSmartExtend = nextModel?.supports_smart_extend === false ? 'auto' : singleSmartExtend.current;
                    if (options.smart_extend !== nextSmartExtend) {
                      setOptions(current => ({ ...current, smart_extend: nextSmartExtend }));
                    }
                  }
                  setModel(next);
                }
              }}
            >
              <option value="">{t('alignment.selectModel')}</option>
              {(available.length >= 2 || fusion) && (
                <option value="fusion" disabled={available.length < 2}>
                  {t('alignment.fusion')}
                </option>
              )}
              {model && !fusion && !catalog?.items.some((item) => item.id === model && item.status === 'ready') && (
                <option value={model} disabled>
                  {t('alignment.modelMissing')}
                </option>
              )}
              {catalog?.items
                .filter((item) => item.status === 'ready')
                .map((item) => (
                  <option key={item.id} value={item.id!}>
                    {item.label ?? item.name}{item.version ? ` · ${item.version}` : ''}
                  </option>
                ))}
            </Select>
          </SettingField>

          {fusion && (
            <fieldset className={fields.group}>
              <legend>{t('alignment.fusionMembers')}</legend>
              {available.map(item => (
                <BooleanField key={item.id} label={item.label ?? item.name} checked={members.includes(item.id!)}
                  onChange={checked => {
                    setSummary(null);
                    setMembers(ids => checked ? [...ids, item.id!] : ids.filter(id => id !== item.id));
                  }} />
              ))}
              {members.filter(id=>!available.some(item=>item.id===id)).map(id=><BooleanField key={id} label={`${memberLabels.current[id]??''} (${t('alignment.modelMissing')})`} checked onChange={()=>setMembers(ids=>ids.filter(value=>value!==id))}/>)}
              {members.length < 2 && <small className={styles.description} role="status">{t('alignment.fusionMinimum')}</small>}
            </fieldset>
          )}
          <SettingField label={t('alignment.audioSource')}><Select aria-label={t('alignment.audioSource')} value={options.vocal_result_id ? 'backing' : options.audio_source} onChange={event=>setOptions({...options,audio_source:event.target.value === 'original' ? 'original' : 'vocals',vocal_result_id:event.target.value === 'backing' ? project.acoustics.backingAnalysisId : null})}><option value="vocals">{t('alignment.vocals')}</option><option value="backing" disabled={!project.acoustics.backingAnalysisId}>{t('media.backing')}</option>{!fusion && <option value="original">{t('media.original')}</option>}</Select></SettingField>
          <SettingToggle label={t('alignment.cropVocals')} checked={options.crop_vocals} onChange={value=>setOptions({...options,crop_vocals:value})}/>
          <fieldset className={fields.group}>
            <legend>{t('alignment.preprocessing')}</legend>
            <SettingToggle
              label={t('alignment.normalizeInput')}
              checked={options.normalize_input}
              onChange={(value) => {
                setSummary(null);
                setOptions({ ...options, normalize_input: value });
              }}
            />
            {toneRestriction ? (
              <Tooltip as="div" content={toneRestriction} id={toneReasonId}>
                <div className={styles.toneRestriction} role="group" tabIndex={0}
                  aria-label={t('alignment.stripTones')} aria-describedby={toneReasonId}>
                  {toneToggle}
                </div>
              </Tooltip>
            ) : toneToggle}
          </fieldset>
          <fieldset className={fields.group}>
            <legend>{t('alignment.postprocessing')}</legend>
            <SettingToggle
              label={t('alignment.clearUnmatched')}
              description={t('alignment.clearHelp')}
              checked={options.clear_unmatched}
              onChange={(value) => setOptions({ ...options, clear_unmatched: value })}
            />
            {!fusion && selectedModel?.supports_smart_extend !== false && <SmartExtendField
              value={options.smart_extend}
              recommended={selectedModel?.recommended_smart_extend}
              onChange={(value) => {
                setSummary(null);
                singleSmartExtend.current = value;
                setOptions({ ...options, smart_extend: value });
              }}
            />}
            <SettingToggle
              label={t('alignment.mergeGapsLabel')}
              checked={options.merge_short_gaps}
              onChange={(value) => {
                setOptions({ ...options, merge_short_gaps: value });
                setGapError('');
              }}
            />
            <SettingField label={t('alignment.gapThreshold')}>
              <input
                type="number"
                min="1"
                step="1"
                aria-label={t('alignment.gapThreshold')}
                aria-invalid={!!gapError}
                aria-describedby={gapError ? gapErrorId : undefined}
                disabled={!options.merge_short_gaps}
                value={gapDraft}
                onChange={(e) => {
                  setGapDraft(e.target.value);
                  setGapError('');
                }}
              />{' '}
              ms
            </SettingField>
            {gapError && (
              <p id={gapErrorId} className={fields.error} role="alert">
                {gapError}
              </p>
            )}
          </fieldset>
          <fieldset className={fields.group}>
            <legend>{t('alignment.experimental')}</legend>
            <SettingToggle
              label={t('alignment.useStarts')}
              description={
                summary ? (summary.hint_count ? t('alignment.startsHelp') : t('alignment.noStarts')) : t('alignment.startsHelp')
              }
              checked={options.use_hints}
              disabled={!summary?.hint_count}
              onChange={(value) => setOptions({ ...options, use_hints: value })}
            />
            {(
              [
                ['line_blank', t('alignment.blankCost'), t('alignment.blankHelp')],
                ['rest_blank', t('alignment.restBlankCost'), t('alignment.restBlankHelp')],
                ['rest_token', t('alignment.restTokenCost'), t('alignment.restTokenHelp')],
              ] as const
            ).map(([key, label, description]) => (
              <SettingToggle
                key={key}
                label={label}
                description={description}
                checked={options[key]}
                onChange={(value) => setOptions({ ...options, [key]: value })}
              />
            ))}
          </fieldset>
          {!!summary?.unknown_count && <p>{t('alignment.unknownReadings', { count: summary.unknown_count })}</p>}
          {summary && !summary.emitting_count && <p>{t('alignment.noReadings')}</p>}
          <p role="status">
            {summary
              ? t('alignment.scope', { included: summary.line_count, skipped: summary.skipped_count })
              : previewError
                ? ''
                : fusion && members.length < 2 ? '' : fusion || selectedModel
                  ? t('alignment.preparingInput')
                  : t('alignment.selectModel')}
          </p>
        </SettingsDialog>
      )}
    </>
  );
}

const t = i18n.t.bind(i18n);

export function AlignmentPanel(props: Parameters<typeof FullAlignmentPanel>[0]) {
  return isBrowserRuntime ? <BrowserAudioEntry kind="alignment" visible={props.visible} /> : <FullAlignmentPanel {...props} />;
}
