import {resolveVocalTaskResults,vocalTaskAdopted} from './vocal-task-results';
import type {MenuState} from './editor/TopMenu';
import {adoptVocalResults} from '../domain/vocal-editing';
import { isBrowserRuntime } from '../adapters/runtime';
import { BrowserAudioEntry } from './BrowserAudioEntry';
import {VocalSeparationDialog} from './VocalSeparationDialog';
import type {VocalOptions} from '../adapters/http/jobs';
import {VocalUpload} from './VocalUpload';
import { message as describeMessage, MessageError, errorMessage, type Message } from '../domain/messages';
import { taskError } from './task-messages';
import { i18n, formatMessage } from '../i18n';
import { useTranslation } from 'react-i18next';
import { intersectSegments } from '../domain/time-boundaries';
import { useProjectJobs } from './useProjectJobs';
import { IconButton } from '../shared/Controls';
import { useNotice } from '../shared/MessageBar';
import { useTrayEntry } from './FloatingTray';
import { scopedSessionKey } from '../adapters/preferences';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { vocalApi, vocalDownloadUrl } from '../adapters/http/client';
import { jobsApi } from '../adapters/http/jobs';
import type { ProjectDocument, ProjectCommand } from '../domain/project-document';
import { useAudioReview } from './AudioReviewContext';
import { TopMenu } from './editor/TopMenu';
import editorStyles from './editor/semantic-editor.module.css';
import styles from './vocal.module.css';
function FullVocalPanel({ locked, projectId, project, sourceAssetId, apply, save, durationMs, visible, activeMenuId, onMenuChange }: { locked?: boolean; projectId: string; project: ProjectDocument; sourceAssetId: string; apply: (command: ProjectCommand) => void; save?: () => Promise<unknown>; durationMs: number | null; visible: boolean } & MenuState) {
  useTranslation();
  const ui = useAudioReview();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string|Message>('');
  const [busy, setBusy] = useState(false);
  const [separationOpen,setSeparationOpen] = useState(false);
  const [notice, publish] = useNotice(), [issue, publishIssue] = useNotice(), [readError, publishReadError] = useNotice();
  const [cancelling, setCancelling] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const submitting = useRef(false), cancelRequested = useRef(false), adoptingRef = useRef(false);
  const [dismissed, setDismissed] = useState<string|null>(null);
  const intentKey=scopedSessionKey(`studio-vocal-intent-v1:${projectId}`);
  const [pending, setPending] = useState<{id:string; baseline:string}|null>(()=>{
    const saved=sessionStorage.getItem(intentKey);
    return saved?JSON.parse(saved):null;
  });
  useEffect(()=>{if(pending)sessionStorage.setItem(intentKey,JSON.stringify(pending));else sessionStorage.removeItem(intentKey);},[intentKey,pending]);
  useEffect(()=>{
    if(pending?.id) ui.claimJobId(pending.id);
  },[pending?.id,ui.claimJobId]);
  const handled = useRef(new Set<string>());
  const observedTasks = useRef(new Map<string, string>());
  const jobs = useProjectJobs(projectId,visible);
  const hasActive=jobs.data?.items.some(job=>['queued','running','cancel_requested'].includes(job.status));
  const results = useQuery({ queryKey: ['vocals', projectId], queryFn: () => vocalApi.list(projectId), refetchInterval: hasActive ? 1000 : 15000, refetchOnWindowFocus: 'always' });
  useEffect(()=>{if(visible)void results.refetch();},[projectId,visible]);
  const tasks = jobs.data?.items.filter(j => j.kind === 'vocal') ?? [];
  const active = tasks.find(j => ['queued','running','cancel_requested'].includes(j.status));
  const latest = pending ? tasks.find(j=>j.id===pending.id) : tasks[0];
  const completed = useQuery({queryKey:['vocal-result',latest?.id], queryFn:()=>vocalApi.jobResult(latest!.id), enabled:latest?.status==='succeeded'});
  useEffect(()=>{if(latest && ['succeeded','failed','cancelled','interrupted'].includes(latest.status))void results.refetch();},[latest?.id,latest?.status]);
  const adoption = useMemo(()=>resolveVocalTaskResults(completed.isSuccess ? completed.data : undefined,results.data?.items,sourceAssetId),[completed.isSuccess,completed.data,results.data,sourceAssetId]);
  const alreadyAdopted = !!adoption && vocalTaskAdopted(project.acoustics,adoption);
  const sourceResults = results.data?.items.filter(r=>r.source_asset_id===sourceAssetId) ?? [];
  const vocalResults = sourceResults.filter(r=>r.track_role !== 'backing');
  const currentAudio = vocalResults.find(r=>r.audio_state==='current') ?? vocalResults[0];
  const repair = currentAudio?.audio_state==='missing';
  const failure = latest && ['failed','cancelled','interrupted'].includes(latest.status);
  const conflict = pending && latest?.status==='succeeded' && adoption && !handled.current.has(pending.id) && pending.baseline!==JSON.stringify(project.acoustics) && !alreadyAdopted;
  const adopted = sourceResults.find(r=>r.id===project.acoustics.analysisId);
  const adoptedAvailable = !!adopted && adopted.audio_state !== 'missing';
  const ready = !!project.acoustics.analysisId || project.acoustics.segments.length>0 || !!project.acoustics.backingAnalysisId || project.acoustics.backingSegments.length>0;
  const conflictVisible = !!conflict && dismissed !== latest?.id;
  useEffect(()=>ui.setTimelineReady(ready && !conflictVisible),[ready,conflictVisible,ui.setTimelineReady]);
  useEffect(() => {
    if (!latest) return;
    const previous = observedTasks.current.get(latest.id);
    observedTasks.current.set(latest.id, latest.status);
    if (!previous || previous === latest.status || !['failed','cancelled','interrupted','succeeded'].includes(latest.status)) return;
    const success = latest.status === 'succeeded' || latest.status === 'cancelled';
    const text=describeMessage(latest.status==='failed'?'vocal.failed':latest.status==='interrupted'?'vocal.interrupted':latest.status==='cancelled'?'vocal.cancelled':'vocal.completed');
    publish(latest.error ? taskError(latest.error) : text, success ? 'status' : 'alert', success ? 4000 : undefined, latest.id);
    setDismissed(null);
  }, [latest?.id, latest?.status]);
  useEffect(()=>{publishIssue(separationOpen ? null : error || null);},[error,separationOpen,publishIssue]);
  const readingFailed = jobs.isError || results.isError || completed.isError;
  useEffect(()=>{publishReadError(readingFailed ? describeMessage('vocal.readFailed') : null);},[readingFailed,publishReadError]);
  useEffect(()=>{if(!active)setCancelling(false);},[active?.id]);
  const adopt = async () => { if(locked || adoptingRef.current)return;
    if(!pending || !completed.isSuccess || !adoption) return;
    const jobId = pending.id;
    adoptingRef.current = true;
    setAdopting(true);
    try {
      if (durationMs === null) throw new MessageError(describeMessage('vocal.durationUnknown'));
      const {vocal,backing}=adoption;
      const normalized=[vocal,backing].filter(item=>item!==null).map(item=>intersectSegments(item.segments ?? [],durationMs));
      if (!alreadyAdopted) apply({type:'acoustics', acoustics:adoptVocalResults(project.acoustics,vocal,backing,durationMs)});
      await save?.();
      const clipped=normalized.reduce((n,item)=>n+item.clipped,0), dropped=normalized.reduce((n,item)=>n+item.dropped,0);
      if(clipped || dropped) publish(describeMessage('task.normalized',{clipped,dropped}), 'status');
      await jobsApi.acknowledge(jobId, 'applied');
      handled.current.add(jobId); setPending(null); setError('');
    } catch(e) {setError(errorMessage(e));}
    finally { adoptingRef.current = false; setAdopting(false); }
  };
  useEffect(()=>{
    if(pending && latest?.status==='succeeded' && completed.isSuccess && adoption && !conflict && !handled.current.has(pending.id) && !error) void adopt();
  },[pending,latest?.status,completed.isSuccess,adoption,conflict,error,locked]);
  const run = async (reuse?: string, upload?: {upload_id:string;offset_ms:number;track_role?:'vocal'|'backing'}, force=false, options?:VocalOptions) => {
    if(locked)return false;
    if (!sourceAssetId || submitting.current || active) return false;
    submitting.current=true;cancelRequested.current=false;setCancelling(false);
    const baseline=JSON.stringify(project.acoustics);
    setBusy(true); setError(''); publish(null); setDismissed(null);
    try { const job=await jobsApi.createVocal(projectId, sourceAssetId, reuse, upload, force, options); observedTasks.current.set(job.id, 'queued'); setPending({id:job.id,baseline}); if(cancelRequested.current) await jobsApi.cancel(job.id); await queryClient.invalidateQueries({ queryKey: ['vocal-jobs', projectId] }); return true; }
    catch(e) { if(upload)throw e; setError(errorMessage(e)); return false; }
    finally { submitting.current=false; setBusy(false); }
  };
  const retryCpu = async () => {
    if(locked || submitting.current || active)return;
    if (!latest || !pending || pending.id !== latest.id || pending.baseline !== JSON.stringify(project.acoustics) || latest.request?.asset_id !== sourceAssetId) { setError(describeMessage('vocal.intentChanged')); return; }
    if (!latest.request?.bound_revision) { setError(describeMessage('vocal.noRetryRevision')); return; }
    submitting.current=true; cancelRequested.current=false; setCancelling(false); setBusy(true); setError(''); publish(null);
    try { const job = await jobsApi.retryCpu(latest.id, latest.request.bound_revision); observedTasks.current.set(job.id, 'queued'); setPending({id:job.id, baseline:pending.baseline}); if(cancelRequested.current) await jobsApi.cancel(job.id); await jobs.refetch(); }
    catch(e) { setError(errorMessage(e)); }
    finally { submitting.current=false; setBusy(false); }
  };
  const retry=()=>{const previous=latest?.request;const result=adoption?.vocal ?? adoption?.backing ?? results.data?.items.find(item=>item.id===(previous?.retry_analysis_id ?? latest?.id));if(previous?.extract_backing && previous.model_id){void run(undefined,undefined,false,{model_id:previous.model_id,extract_backing:true,backing_lead_model:previous.backing_lead_model ?? 'bs-karaoke',backing_vocal_model:previous.backing_vocal_model ?? 'demucs',backing_stft_mid:previous.backing_stft_mid ?? true,backing_mid_weight:previous.backing_mid_weight ?? 1,force_separation:false});return;}if(latest?.request?.upload_id&&!result){setError(describeMessage('vocal.uploadAgain'));return;}void run(result?.id ?? latest?.request?.retry_analysis_id);};
  const cancel = async () => {
    if(cancelling)return;
    if(!active){cancelRequested.current=true;setCancelling(true);return;}
    setCancelling(true);setError('');
    try { await jobsApi.cancel(active.id); await jobs.refetch(); }
    catch(e) { setError(describeMessage('task.cancelFailed',{diagnostic:(e as Error).message}));setCancelling(false); }
  };
  const pendingFailure = !!pending && pending.id === latest?.id && failure && latest.status !== 'cancelled';
  const retryActions = latest && failure && latest.status !== 'cancelled' ? <>
    <IconButton icon="refresh" label={t('vocal.retry')} data-role="secondary" disabled={locked||busy||!!active} onClick={retry}/>
    {latest.error?.cpu_retry && <button data-role="secondary" disabled={locked||busy||!!active} onClick={()=>void retryCpu()}>{t('task.retryCpu')}</button>}
  </> : null;
  useTrayEntry('vocal-launching', busy && !active ? {
    kind: 'task',
    order: 10,
    version: `launching:${cancelling}`,
    notice: { text: t('task.vocalProgress', { progress: cancelling ? t('task.cancelling') : t('task.preparing'), device: '' }), role: 'status', origin: null, dismissible: false },
    actions: <button data-role="secondary" disabled={cancelling} onClick={() => void cancel()}>{t('task.cancel')}</button>,
  } : null);
  useTrayEntry('vocal-notice', notice ? {
    kind: 'notice',
    version: `${notice.taskId ?? ''}:${locked}:${busy}:${Boolean(active)}`,
    notice,
    actions: notice.taskId === latest?.id ? retryActions : undefined,
  } : null);
  useTrayEntry('vocal-issue', issue ? {
    kind: 'notice',
    version: `${locked}:${Boolean(active)}:${busy}:${latest?.status ?? ''}`,
    notice: issue,
    actions: !active && !busy ? <IconButton icon="refresh" label={t('vocal.retry')} data-role="secondary" disabled={locked} onClick={()=>{if(pending && adoption && latest?.status==='succeeded')setError('');else retry();}}/> : undefined,
  } : null);
  useTrayEntry('vocal-read-error', readError ? {
    kind: 'notice',
    notice: readError,
    actions: <IconButton icon="refresh" label={t('vocal.retryRead')} data-role="secondary" onClick={()=>{void jobs.refetch();void results.refetch();if(completed.isError)void completed.refetch();}}/>,
  } : null);
  return <>
    {separationOpen && <VocalSeparationDialog projectId={projectId} results={sourceResults} busy={busy} error={typeof error==='string'?error:formatMessage(error)} close={()=>setSeparationOpen(false)} start={options=>run(undefined,undefined,false,options)}/>}
    {visible && ui.uploadHost && createPortal(<VocalUpload key={sourceAssetId} projectId={projectId} sourceAssetId={sourceAssetId} durationMs={durationMs} available={{vocal:vocalResults.some(r=>r.audio_state==='current'),backing:sourceResults.some(r=>r.track_role==='backing'&&r.audio_state==='current')}} disabled={!!locked||busy||!!hasActive} submit={(upload_id,offset_ms,track_role)=>run(undefined,{upload_id,offset_ms,track_role})}/>,ui.uploadHost)}
    {visible && ui.downloadHost && createPortal(<>{(['vocal','backing'] as const).map(role=>{
      const id=role==='vocal'?project.acoustics.analysisId:project.acoustics.backingAnalysisId;
      const available=sourceResults.some(item=>item.id===id&&item.audio_state==='current');
      const label=t(role==='vocal'?'vocal.downloadVocal':'vocal.downloadBacking');
      return available&&id ? <a key={role} data-role="inline" href={vocalDownloadUrl(projectId,id)} download onClick={event=>{onMenuChange(null);event.currentTarget.closest('details')?.querySelector('summary')?.focus();}}>{label}</a> : <button key={role} data-role="inline" disabled>{label}</button>;
    })}</>,ui.downloadHost)}
    {visible && ui.analysisHost && createPortal(<>
      {ready ? <TopMenu id="audio-analysis" title={t('vocal.analysis')} className={editorStyles.ribbonMenu} activeMenuId={activeMenuId} onMenuChange={onMenuChange}>
        {<button data-role="inline" disabled={locked||busy||!!active} title={t('vocal.replaceHelp')} onClick={()=>{setError('');setSeparationOpen(true);}}>{currentAudio?t('vocal.reseparate'):t('vocal.separate')}</button>}
        {repair && <span>{t('vocal.fileUnavailable')}</span>}
        <button data-role="inline" disabled={locked||busy||!!active||!adoptedAvailable} title={t('vocal.reuseHelp')} onClick={()=>void run(project.acoustics.analysisId!)}>{t('vocal.reanalyze')}</button>
      </TopMenu> : <button data-role="primary" disabled={locked||busy||!!active} onClick={()=>{setError('');setSeparationOpen(true);}}>{repair?t('vocal.regenerate'):currentAudio?t('vocal.useExisting'):t('vocal.separate')}</button>}
    </>, ui.analysisHost)}
    {ui.statusHost && (conflictVisible || !ready || pendingFailure && !notice) && createPortal(<section className={styles.panel} aria-label={t('vocal.results')}>
      {conflictVisible ? <><p>{t('vocal.changed')}</p><button data-role="primary" disabled={locked||adopting} onClick={()=>void adopt()}>{t('vocal.replaceSegments')}</button>{ready && <button data-role="secondary" onClick={()=>setDismissed(latest!.id)}>{t('vocal.previous')}</button>}</> : pendingFailure && !notice ? <><p>{latest.error ? formatMessage(taskError(latest.error)) : t(latest.status==='failed'?'vocal.failed':'vocal.interrupted')}</p>{retryActions}</> : <p>{active||busy?t('vocal.runningHelp'):t('vocal.empty')}</p>}
    </section>,ui.statusHost)}
  </>;
}

const t=i18n.t.bind(i18n);

export function VocalPanel(props: Parameters<typeof FullVocalPanel>[0]) {
  return isBrowserRuntime ? <BrowserAudioEntry kind="vocal" visible={props.visible} /> : <FullVocalPanel {...props} />;
}
