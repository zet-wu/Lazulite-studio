import { renderComparisonVisual, renderTimelineVisual, VISUAL_PLOT_WIDTH, type ComparisonCandidateInput } from '../timeline-visual';
import { mergeAlignment, type AlignmentResult } from '../../../frontend/src/domain/alignment';
import type { EnergyWindow } from '../../../frontend/src/domain/energy-window';
import type { ProjectDocument } from '../../../frontend/src/domain/project-document';
import type { StudioClient } from '../client';
import type { components } from '../../../frontend/src/adapters/http/generated';
import { createProjectEditorState, executeProjectCommand, validateSegments } from '../../../frontend/src/domain/project-document';
import { mutateProjectDocument } from './cas';
import { z } from 'zod';
import { parseProject } from '../../../frontend/src/adapters/project-codec';
import { timeEnvelope } from '../../../frontend/src/domain/lyric-commands';
import { StudioHttpError, smartExtendSummary, type StudioJob } from '../client';
import { id, invalid, requireLine, writeSchema, reference, remember } from './editing';
import { contentPayload, withOperationContext, type ToolRegistry } from './registry';
const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
const projectPath = (projectId: string) => `/projects/${encodeURIComponent(projectId)}`;
type VocalResult = {
  id: string; source_asset_id: string; duration_ms: number; status: string; audio_state: string; audio_id: string;
  model_name?: string; model?: string | { name?: string; model_name?: string; model?: string };
  track_role?: 'vocal'|'backing'; backing_config?: {lead_model:string;vocal_model:string;stft_mid:boolean;mid_weight:number};
  segments?: unknown[]; diagnostics?: string[]; created_at?: string;
};
function post(body: unknown, key?: string): RequestInit { return { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(body) }; }
function jobSummary(job: StudioJob) { return { job_id: job.id, project_id: job.project_id, kind: job.kind, status: job.status, stage: job.stage, acknowledged_state: job.acknowledged_state ?? null, result_available: job.result_available, error: job.error, model: job.request.model ?? job.request.model_name ?? null, devices: job.request.devices ?? null, reused_vocal: job.request.reused_vocal ?? false, bound_revision: job.request.revision ?? job.request.bound_revision ?? null, created_at: job.created_at, updated_at: job.updated_at }; }

const channelViews = ['mix', 'mid', 'side', 'left', 'right'] as const;
type ExcerptArgs = {project_id:string;start_ms?:number;end_ms?:number;line_id?:string;padding_ms:number;source:'original'|'vocal';vocal_result_id?:string;channel_view?:typeof channelViews[number]};
async function fetchExcerpt(args:ExcerptArgs,client:StudioClient,maxWindow:number,snapshot?:ProjectDocument,sourceAssetId?:string|null) {
      if (args.line_id && (args.start_ms !== undefined || args.end_ms !== undefined) || !args.line_id && (args.start_ms === undefined || args.end_ms === undefined)) invalid('Provide either line_id or both start_ms and end_ms.');
      if (args.source === 'original' && args.vocal_result_id) invalid('vocal_result_id requires source=vocal.');
      const project = await client.getProject(args.project_id); if (!project.asset) invalid('Project has no source audio.');
      if (sourceAssetId !== undefined && sourceAssetId !== project.asset.id) throw new StudioHttpError(409,{code:'source_asset_changed',message:'Source audio changed; read the document and retry.',retryable:true});
      let duration = project.asset.source_duration_ms ?? project.asset.duration_ms, resultId: string | undefined, resultStatus: string | undefined;
      if (args.source === 'vocal') {
        const { items } = await client.json<{ items: VocalResult[] }>(`${projectPath(args.project_id)}/vocals`);
        const selectedId = args.vocal_result_id ?? snapshot?.acoustics.analysisId;
        const result = items.find(item => (selectedId ? item.id === selectedId : item.track_role !== 'backing') && item.source_asset_id === project.asset!.id && item.audio_state === 'current' && ['ready','separated'].includes(item.status));
        if (!result) invalid('No available vocal result for the current source. Separate vocals first or request source=original.');
        resultId = result.id; resultStatus = result.status; duration = result.duration_ms;
      }
      let start = args.start_ms!, end = args.end_ms!, requested: number[];
      if (args.line_id) {
        const doc = snapshot ?? parseProject((await client.getDocumentEnvelope(args.project_id)).document), line = requireLine(doc, args.line_id);
        const times = timeEnvelope([line, ...line.words, ...line.words.flatMap(word => word.rubyUnits)]);
        if (times.beginMs === null || times.endMs === null) invalid('Line has no complete timing; provide an explicit time window.');
        requested = [times.beginMs-args.padding_ms, times.endMs+args.padding_ms];
        start = Math.max(0,requested[0]); end = Math.min(requested[1],duration ?? requested[1], start+maxWindow);
      } else requested = [start,end];
      if (end <= start || end-start > maxWindow || duration !== null && end > duration) invalid(`Audio window must be within the source and at most ${maxWindow/1000} seconds; request a smaller window.`);
      const params = new URLSearchParams({ start_ms: String(start), end_ms: String(end), source_asset_id: project.asset.id }); if (resultId) params.set('vocal',resultId);
      if (args.channel_view && args.channel_view !== 'mix') params.set('channel_view', args.channel_view);
      const response = await client.request(`${projectPath(args.project_id)}/audio-excerpt?${params}`), bytes = Buffer.from(await response.arrayBuffer());
      const actual: [number, number] = [Number(response.headers.get('X-Actual-Start-Ms')),Number(response.headers.get('X-Actual-End-Ms'))];
      return {bytes,actual,requested,resultId,resultStatus};
}
async function fetchVisualEnergy(
  client: StudioClient,
  projectId: string,
  source: 'original' | 'vocal',
  resultId: string | undefined,
  resultStatus: string | undefined,
  actual: [number, number],
): Promise<{ data: EnergyWindow | null; vocal_result_id: string | null; reason: string | null }> {
  if (source !== 'vocal') return { data: null, vocal_result_id: null, reason: 'source_is_original' };
  if (!resultId || resultStatus !== 'ready') return { data: null, vocal_result_id: resultId ?? null, reason: 'vocal_analysis_not_ready' };
  if (actual[1] <= actual[0]) return { data: null, vocal_result_id: resultId, reason: 'empty_window' };
  const startMs = Math.max(0, Math.floor(actual[0]));
  const endMs = Math.max(startMs + 1, Math.ceil(actual[1]));
  const data = await client.json<EnergyWindow>(
    `${projectPath(projectId)}/vocals/${encodeURIComponent(resultId)}/energy?${new URLSearchParams({ start_ms: String(startMs), end_ms: String(endMs), buckets: String(VISUAL_PLOT_WIDTH) })}`,
  );
  return { data, vocal_result_id: resultId, reason: null };
}

async function fetchVisualPitch(client: StudioClient, pid: string, assetId: string | null, resultId: string | undefined,
  actual: [number, number]): Promise<{ track: components['schemas']['PitchTrack'] | null; reason?: string }> {
  if (!assetId || !resultId) return { track: null, reason: 'source_is_original' };
  try {
    return { track: await client.getPitch(pid, assetId, resultId, actual[0], actual[1]) };
  } catch (error) {
    if (error instanceof StudioHttpError && error.status === 404 && error.body?.code === 'pitch_not_available') {
      return { track: null, reason: 'pitch_not_available' };
    }
    throw error;
  }
}
function alignmentModelName(job: StudioJob, result: AlignmentResult): string | null {
  const model = job.request.model as { alignment?: { name?: string; id?: string } } | null | undefined;
  const backend = (result.alignment as { execution?: { backend?: { model_name?: string } } }).execution?.backend;
  return model?.alignment?.name ?? model?.alignment?.id ?? backend?.model_name ?? null;
}
function visualDocument(doc:ProjectDocument, resultId:string|undefined):ProjectDocument {
  return resultId && resultId===doc.acoustics.backingAnalysisId ? {...doc,acoustics:{...doc.acoustics,analysisId:resultId,segments:doc.acoustics.backingSegments}} : doc;
}
export function registerAudioJobTools(registry: ToolRegistry) {
  registry.register({ name: 'list_vocal_models', description: 'List installed vocal separation models, availability, selected model and usable devices from the desktop backend catalog. Use the returned ID as start_vocal_separation.model_id.', annotations: read,
    inputSchema: { refresh: z.boolean().default(false) }, execute: async ({ refresh }, { client }) => client.json(`/vocal-models?refresh=${refresh}`),
  });
  registry.register({ name: 'list_pitch_models', description: 'List installed GAME note-analysis models, readiness, supported languages and compute device. Use a ready model ID with start_pitch_analysis.', annotations: read,
    inputSchema: { refresh: z.boolean().default(false) }, execute: async ({ refresh }, { client }) => client.json(`/pitch-models?refresh=${refresh}`),
  });
  registry.register({ name: 'start_pitch_analysis', description: 'Queue GAME note analysis for one or two explicit ready vocal/backing results of the current source. Preserves saved acoustic slots. Poll list_jobs(kind=pitch) or get_job_status until all chained tracks finish before smart-extend alignment or include_game_notes views.', annotations: write,
    inputSchema: { project_id: id(), vocal_result_ids: z.array(id()).min(1).max(2), model_id: id().optional(), language: z.enum(['en','ja','yue','zh']).optional(), device: z.enum(['auto','cpu']).default('auto'), idempotency_key: id().optional() },
    execute: async ({ project_id, idempotency_key, ...params }, { client }) => {
      if (new Set(params.vocal_result_ids).size !== params.vocal_result_ids.length) invalid('Select distinct vocal result IDs.');
      const project = await client.getProject(project_id);
      if (!project.asset) invalid('Upload source audio before analyzing notes.');
      try { return jobSummary(await client.json<StudioJob>(`${projectPath(project_id)}/jobs/pitch`, post({ params: { asset_id: project.asset.id, ...params } }, idempotency_key))); }
      catch (error) {
        if (error instanceof StudioHttpError && error.status === 409) {
          const active = (await client.listJobs(project_id)).items.find(job => ['queued','running','cancel_requested'].includes(job.status));
          if (active) throw new StudioHttpError(409, { code: 'job_slot_busy', message: `Wait for or cancel active job ${active.id} before analyzing notes.`, retryable: true, params: { active_job_id: active.id } });
        }
        throw error;
      }
    },
  });
  registry.register({ name: 'list_vocal_results', description: 'List project vocal results. Default summary includes model name, segment count and diagnostics; detail=full includes configuration and segments. audio_state=current means audio is available; is_active_in_project identifies the project selection.', annotations: read,
    inputSchema: { project_id: id(), detail: z.enum(['summary', 'full']).default('summary') },
    execute: async ({ project_id, detail }, { client }) => {
      const [results, envelope] = await Promise.all([
        client.json<{ items: VocalResult[] }>(`${projectPath(project_id)}/vocals`),
        client.getDocumentEnvelope(project_id),
      ]);
      const acoustics = parseProject(envelope.document).acoustics;
      const activeId = acoustics.analysisId;
      return { ...results, items: results.items.map(item => {
        const is_active_in_project = item.id === activeId;
        const role = {track_role:item.track_role ?? 'vocal',backing_config:item.backing_config ?? null,is_active_backing_in_project:item.id===acoustics.backingAnalysisId};
        if (detail === 'full') return { ...item, ...role, is_active_in_project };
        return {
          id: item.id, source_asset_id: item.source_asset_id, status: item.status,
          audio_id: item.audio_id, audio_state: item.audio_state, is_active_in_project, ...role,
          duration_ms: item.duration_ms, diagnostics: item.diagnostics ?? [],
          model_name: item.model_name ?? (typeof item.model === 'string' ? item.model : item.model?.name ?? item.model?.model_name ?? item.model?.model ?? null),
          segment_count: Array.isArray(item.segments) ? item.segments.length : 0,
          ...(item.created_at !== undefined ? { created_at: item.created_at } : {}),
        };
      }) };
    },
  });
  registry.register({ name: 'start_vocal_separation', description: 'Start independent vocal separation using optional model_id (demucs or bs-karaoke), otherwise the desktop preference. Explicit model selection only reuses results from the same model. Reuses existing audio unless force_separation=true. Use demucs for speed or ready bs-karaoke for strong lead/backing overlap. Returns a background job immediately; poll status, then list_vocal_results(detail=full) and edit_acoustics(analysis_id,replace_segments) to select it before alignment. Set extract_backing=true for reverse lead→karaoke→vocal cascade; backing_stft_mid/weight reuse raw backing audio. backing_stft_mid=true suppresses stereo-wide harmonies and emphasizes centered backing doubles. For stereo-wide or panned backing vocals, no_vocal_evidence or unusually low backing energy, recompute with backing_stft_mid=false and force_separation omitted to reuse raw backing audio. Adopt backing with edit_acoustics(track=backing), and pass its vocal_result_id explicitly for local alignment. auto_analyze_pitch defaults to true and queues GAME analysis for ready lead/backing results when a GAME model is available. Wait for pitch jobs before alignment to use game_chain. A busy queue is retryable.', annotations: write,
    inputSchema: { project_id: id(), auto_analyze_pitch: z.boolean().default(true), force_separation: z.boolean().default(false), model_id: z.enum(['demucs','bs-karaoke']).optional(), extract_backing:z.boolean().default(false),backing_lead_model:z.enum(['bs-karaoke','demucs']).default('bs-karaoke'),backing_vocal_model:z.enum(['demucs','bs-karaoke']).default('demucs'),backing_stft_mid:z.boolean().default(true),backing_mid_weight:z.number().finite().min(0).max(3).default(1), idempotency_key: id().optional() },
    execute: async ({ project_id, force_separation, model_id, idempotency_key, ...backing }, { client }) => {
      const project = await client.getProject(project_id); if (!project.asset) invalid('Upload source audio before separating vocals.');
      try { return jobSummary(await client.json<StudioJob>(`${projectPath(project_id)}/jobs/vocal`, post({ params: { asset_id: project.asset.id, force_separation, ...backing, ...(model_id ? { model_id } : {}) } }, idempotency_key))); }
      catch (error) { if (error instanceof StudioHttpError && error.status === 409) { const jobs = await client.listJobs(project_id); const active = jobs.items.find(job => ['queued','running','cancel_requested'].includes(job.status)); if (active) throw new StudioHttpError(409, { code: 'job_slot_busy', message: `Wait for or cancel active job ${active.id} before starting separation.`, retryable: true, params: { active_job_id: active.id } }); } throw error; }
    },
  });
  registry.register({ name: 'list_jobs', description: 'List project background jobs, optionally filtered by kind/status. limit bounds the backend history fetched before filtering.', annotations: read,
    inputSchema: { project_id: id(), limit: z.number().int().positive().max(100).default(50), kind: z.enum(['vocal','alignment','pitch']).optional(), status: z.enum(['queued','running','cancel_requested','succeeded','failed','cancelled','interrupted']).optional() },
    execute: async ({ project_id, limit, kind, status }, { client }) => ({ items: (await client.listJobs(project_id, limit)).items.filter(job => (!kind || job.kind === kind) && (!status || job.status === status)).map(jobSummary) }),
  });
  registry.register({ name: 'retry_job_cpu', description: 'Retry a failed CPU-retryable job against its bound project revision and source. revision is required; the backend validates it atomically before creating the retry.', annotations: write,
    inputSchema: { job_id: id(), revision: id(), idempotency_key: id().optional() },
    execute: async ({ job_id, revision, idempotency_key }, { client }) => jobSummary(await client.json<StudioJob>(`/jobs/${encodeURIComponent(job_id)}/retry-cpu`, post({ revision }, idempotency_key))),
  });
  registry.register({ name: 'acknowledge_job', description: 'Explicitly mark a completed job result as applied or dismissed for desktop recovery/notification state.', annotations: write,
    inputSchema: { job_id: id(), state: z.enum(['applied','dismissed']) }, execute: async ({ job_id, state }, { client }) => jobSummary(await client.acknowledgeJob(job_id, state)),
  });
  registry.register({ name: 'get_acoustics', description: 'Read saved vocal acoustic segments, silent gaps and optional energy. Set include_spatial on an explicit window up to 30 seconds for vocal-band center/side, stereo balance and coherence. Use the original mix or select a vocal/backing result for comparison. Spatial views use the underlying stereo before backing mid extraction; spatial.stft_mid_bypassed reports this explicitly.', annotations: read,
    inputSchema: { project_id: id(), track:z.enum(['vocal','backing']).default('vocal'), start_ms: z.number().int().nonnegative().optional(), end_ms: z.number().int().positive().optional(), include_energy: z.boolean().default(false), vocal_result_id: id().optional(), energy_buckets: z.number().int().positive().max(500).default(100),
      include_spatial: z.boolean().default(false), spatial_source: z.enum(['original', 'vocal']).default('original'),
    },
    execute: async (args, { client }) => {
      const [envelope, project] = await Promise.all([client.getDocumentEnvelope(args.project_id), client.getProject(args.project_id)]), doc = parseProject(envelope.document);
      const selectedSegments = args.track === 'backing' ? doc.acoustics.backingSegments : doc.acoustics.segments;
      const selectedId = args.track === 'backing' ? doc.acoustics.backingAnalysisId : doc.acoustics.analysisId;
      const duration = project.asset?.source_duration_ms ?? project.asset?.duration_ms ?? null;
      const start = args.start_ms ?? 0, end = args.end_ms ?? duration ?? Math.max(0,...selectedSegments.map(s => s.endMs));
      if (end < start || args.end_ms !== undefined && end <= start || duration !== null && end > duration) invalid('Acoustic time window is outside the source audio.');
      const segments = selectedSegments.filter(s => s.endMs > start && s.beginMs < end).map(s => ({ segment_id: s.id, begin_ms: s.beginMs, end_ms: s.endMs }));
      const gaps: { begin_ms: number; end_ms: number; duration_ms: number }[] = []; let cursor = start;
      for (const s of [...segments].sort((a,b) => a.begin_ms - b.begin_ms)) { const begin = Math.max(start, s.begin_ms); if (begin > cursor) gaps.push({ begin_ms: cursor, end_ms: begin, duration_ms: begin-cursor }); cursor = Math.max(cursor, Math.min(end,s.end_ms)); }
      if (end > cursor) gaps.push({ begin_ms: cursor, end_ms: end, duration_ms: end-cursor });
      const resultId = args.vocal_result_id ?? selectedId;
      let spatialQuery: URLSearchParams | undefined;
      if (args.include_spatial) {
        if (args.start_ms === undefined || args.end_ms === undefined || end - start > 30000) invalid('Spatial measurements require an explicit window up to 30 seconds.');
        if (!project.asset) invalid('Project has no source audio.');
        if (envelope.source_asset_id !== project.asset.id) throw new StudioHttpError(409,{code:'source_asset_changed',message:'Source audio changed; read the document and retry.',retryable:true});
        spatialQuery = new URLSearchParams({ start_ms: String(start), end_ms: String(end), source_asset_id: project.asset.id });
        if (args.spatial_source === 'vocal') {
          if (!resultId) invalid('Select a vocal result for spatial measurements.');
          spatialQuery.set('vocal', resultId);
        }
      }
      let energy: unknown;
      if (args.include_energy) {
        if (!resultId) invalid('No acoustic analysis; separate/analyze vocals first.');
        if (end <= start) invalid('Energy requires a positive audio window.');
        energy = await client.json(`${projectPath(args.project_id)}/vocals/${encodeURIComponent(resultId)}/energy?${new URLSearchParams({ start_ms: String(start), end_ms: String(end), buckets: String(args.energy_buckets) })}`);
      }
      const spatial = spatialQuery ? await client.json(`${projectPath(args.project_id)}/spatial-acoustics?${spatialQuery}`) : undefined;
      return { revision: envelope.revision, analysis_id: selectedId, track:args.track, backing_analysis_id:doc.acoustics.backingAnalysisId, backing_segments:doc.acoustics.backingSegments.filter(s=>s.endMs>start&&s.beginMs<end).map(s=>({segment_id:s.id,begin_ms:s.beginMs,end_ms:s.endMs})), duration_ms: duration, range_ms: [start,end], segments, gaps, gap_count: gaps.length, total_gap_ms: gaps.reduce((n,gap) => n+gap.duration_ms,0), ...(energy !== undefined ? { energy } : {}), ...(spatial ? { spatial } : {}) };
    },
  });
  registry.register({name:'edit_acoustics',description:'Atomically insert/update/delete/replace saved acoustic segments using shared project commands and If-Match CAS. Times must be within source audio and segments must not overlap. track=backing edits the independent backing slot; backing_analysis_id/backing_segments also target that slot. Optional analysis_id selects or clears the selected track binding; omit to preserve it. Adopt a ready result using list_vocal_results(detail=full) then replace_segments plus analysis_id; the backend verifies its source at CAS save.',annotations:write,
    inputSchema:{...writeSchema(),track:z.enum(['vocal','backing']).default('vocal'),backing_analysis_id:id().nullable().optional(),backing_segments:z.array(z.object({id:id().optional(),begin_ms:z.number().int().nonnegative(),end_ms:z.number().int().positive()})).optional(),analysis_id:id().nullable().optional(),operations:z.array(z.discriminatedUnion('op',[
      z.object({op:z.literal('insert_segment'),begin_ms:z.number().int().nonnegative(),end_ms:z.number().int().positive(),client_ref:id().optional()}),
      z.object({op:z.literal('update_segment'),segment_id:id(),begin_ms:z.number().int().nonnegative().optional(),end_ms:z.number().int().positive().optional()}),
      z.object({op:z.literal('delete_segment'),segment_id:id()}),
      z.object({op:z.literal('replace_segments'),segments:z.array(z.object({id:id().optional(),begin_ms:z.number().int().nonnegative(),end_ms:z.number().int().positive()}))}),
    ])).default([])},
    execute:async(args,{client})=>{
      const backing=args.track==='backing'||args.backing_analysis_id!==undefined||args.backing_segments!==undefined;
      if(!args.operations.length&&args.backing_segments===undefined&&args.analysis_id===undefined&&args.backing_analysis_id===undefined)invalid('Provide operations or an analysis binding.');
      if(args.analysis_id!==undefined&&args.backing_analysis_id!==undefined)invalid('Provide only one analysis binding.');
      const operations=args.backing_segments ? [{op:'replace_segments' as const,segments:args.backing_segments},...args.operations] : args.operations;
      const project=await client.getProject(args.project_id),duration=project.asset?.source_duration_ms??project.asset?.duration_ms;
      if(duration===undefined||duration===null)invalid('Source audio duration is required to edit acoustic segments.');
      return mutateProjectDocument(client,args.project_id,{expectedRevision:args.expected_revision,idempotencyKey:args.idempotency_key},(doc,envelope)=>{
        if(envelope.source_asset_id!==project.asset!.id) throw new StudioHttpError(409,{code:'source_asset_changed',message:'Source audio changed while reading its duration; reload before editing acoustic segments.',retryable:false});
        let segments=(backing?doc.acoustics.backingSegments:doc.acoustics.segments).map(segment=>({...segment}));const refs:Record<string,string>=Object.create(null);
        operations.forEach((op,index)=>withOperationContext(op,index,envelope.revision,()=>{
          if(op.op==='replace_segments')segments=op.segments.map(segment=>({id:segment.id??crypto.randomUUID(),beginMs:segment.begin_ms,endMs:segment.end_ms}));
          else if(op.op==='insert_segment'){const segment={id:crypto.randomUUID(),beginMs:op.begin_ms,endMs:op.end_ms};remember(refs,op.client_ref,segment.id);segments.push(segment);}
          else {
            const target=reference(refs,op.segment_id),segment=segments.find(segment=>segment.id===target)??invalid('Acoustic segment does not exist.');
            if(op.op==='delete_segment')segments=segments.filter(item=>item.id!==target);
            else {if(op.begin_ms!==undefined)segment.beginMs=op.begin_ms;if(op.end_ms!==undefined)segment.endMs=op.end_ms;}
          }
        }));
        validateSegments(segments);
        const sorted=[...segments].sort((a,b)=>a.beginMs-b.beginMs);
        if(sorted.some((segment,index)=>segment.endMs>duration||index>0&&sorted[index-1].endMs>segment.beginMs))invalid('Acoustic segments must stay within source duration and must not overlap.');
        const analysisId=args.backing_analysis_id!==undefined?args.backing_analysis_id:args.analysis_id;
        const acoustics={...doc.acoustics,...(backing?{backingAnalysisId:analysisId===undefined?doc.acoustics.backingAnalysisId:analysisId,backingSegments:segments}:{analysisId:analysisId===undefined?doc.acoustics.analysisId:analysisId,segments})};
        const next=JSON.stringify(acoustics)===JSON.stringify(doc.acoustics)?doc:executeProjectCommand(createProjectEditorState(doc),{type:'acoustics',acoustics}).present;
        return {nextDoc:next,summary:{created_refs:refs,segment_count:segments.length,operations_applied:operations.length,track:backing?'backing':'vocal'}};
      });
    },
  });
  registry.register({ name:'get_timeline_visual', description:'Read-only compact PNG of vocal RMS energy (when ready vocal analysis is available), a local logarithmic spectrogram, vocal activity, line ranges and numbered word/ruby reading leaves. Returns text JSON mapping image numbers to exact IDs/text/times plus an MCP image. Supply line_id OR start_ms/end_ms; maximum 15 seconds, line windows clamp automatically. Default vocal source uses the saved analysis selection when present. For continuous vowels prefer renewed onsets, then pitch/harmonic transitions and local RMS minima; distinguish sokuon pauses, breaths and real vowel tails. Cross-check readings, preserve acoustically correct boundaries, and try Demucs/original when BS Karaoke suppresses backing vocals. Inspect long sustained tails, overlap/reverb, silence boundaries and multilingual alignment errors alongside get_acoustics and get_audio_excerpt.',annotations:read,
    inputSchema:{project_id:id(),line_id:id().optional(),start_ms:z.number().int().nonnegative().optional(),end_ms:z.number().int().positive().optional(),padding_ms:z.number().int().nonnegative().max(10000).default(500),source:z.enum(['vocal','original']).default('vocal'),vocal_result_id:id().optional(),
      include_beat_grid: z.boolean().default(false).describe('Draw the project’s saved reference grid without snapping any timing.'),
      include_game_notes: z.boolean().default(false).describe('Show existing GAME notes and gaps spanned by a note for the selected vocal result. Reads cached analysis.'),
    },
    execute:async(args,{client})=>{
      const envelope=await client.getDocumentEnvelope(args.project_id),doc=parseProject(envelope.document);
      const {bytes,actual,resultId,resultStatus}=await fetchExcerpt(args,client,15000,doc,envelope.source_asset_id);
      const [energyResult, pitch] = await Promise.all([
        fetchVisualEnergy(client,args.project_id,args.source,resultId,resultStatus,actual),
        args.include_game_notes ? fetchVisualPitch(client, args.project_id, envelope.source_asset_id, resultId, actual) : null,
      ]);
      const {png,energy,...metadata}=renderTimelineVisual(bytes,visualDocument(doc,resultId),actual,energyResult.data,
        { notes: pitch?.track?.notes.filter(note => note.onset_ms < actual[1] && note.offset_ms > actual[0]), showBeatGrid: args.include_beat_grid });
      const energyMeta={...energy,vocal_result_id:energyResult.vocal_result_id,...(!energy.included&&energyResult.reason?{reason:energyResult.reason}:{})};
      const pitchMeta = pitch ? { pitch: pitch.track
        ? { included: true, job_id: pitch.track.job_id, model_id: pitch.track.model_id }
        : { included: false, reason: pitch.reason } } : {};
      return contentPayload([{type:'text',text:JSON.stringify({project_id:args.project_id,revision:envelope.revision,source:args.source,vocal_result_id:resultId??null,actual_range_ms:actual,duration_ms:actual[1]-actual[0],energy:energyMeta,...pitchMeta,...metadata})},{type:'image',data:png.toString('base64'),mimeType:'image/png'}]);
    },
  });
  registry.register({
    name:'compare_alignment_results',
    description:'Read-only multi-track comparison PNG + structured unit timing diff between the current saved timeline and 1 or 2 succeeded, unapplied alignment jobs bound to the same current revision. Renders vocal RMS energy, shared spectrogram, current saved track (CUR), candidate tracks (A, optional B), and divergent boundary markers (default threshold 80 ms, configurable). Runs mergeAlignment in memory only without saving or acknowledging jobs; differences indicate model disagreement, not automatic ground truth. Use onset/harmonic and local RMS evidence, distinguish beat-bearing sokuon from short pauses, and fix reading mismatches before re-aligning; avoid over-adjustment based on duration imbalance alone.',
    annotations:read,
    inputSchema:{
      project_id:id(),
      job_ids:z.array(id()).min(1).max(2).describe('1 or 2 distinct succeeded alignment job IDs bound to the current saved revision.'),
      line_id:id().optional(),
      start_ms:z.number().int().nonnegative().optional(),
      end_ms:z.number().int().positive().optional(),
      padding_ms:z.number().int().nonnegative().max(10000).default(500),
      source:z.enum(['vocal','original']).default('vocal'),
      vocal_result_id:id().optional(),
      include_game_notes:z.boolean().default(false).describe('Include cached GAME notes for the selected vocal track.'),
      divergence_threshold_ms:z.number().int().positive().default(80).describe('Endpoint spread threshold in milliseconds to flag divergent units (default 80).'),
    },
    execute:async(args,{client})=>{
      if(new Set(args.job_ids).size!==args.job_ids.length) invalid('job_ids must contain distinct job IDs.');
      const [envelope,project,...jobs]=await Promise.all([
        client.getDocumentEnvelope(args.project_id),
        client.getProject(args.project_id),
        ...args.job_ids.map(jobId=>client.getJob(jobId)),
      ]);
      const durationMs=project.asset?.source_duration_ms??project.asset?.duration_ms??null;
      if(!project.asset||durationMs===null) invalid('Project source audio duration is unavailable.');
      if(envelope.source_asset_id!==project.asset.id) throw new StudioHttpError(409,{code:'source_asset_changed',message:'Source audio changed; read the document and retry.',retryable:true});
      for(const job of jobs){
        if(job.kind!=='alignment') throw new StudioHttpError(422,{code:'invalid_job_kind',message:`Job "${job.id}" has kind "${job.kind}", expected "alignment".`,retryable:false});
        if(job.project_id!==args.project_id) throw new StudioHttpError(422,{code:'project_mismatch',message:`Job "${job.id}" belongs to project "${job.project_id}", not "${args.project_id}".`,retryable:false});
        if(job.status!=='succeeded'||!job.result_available) throw new StudioHttpError(409,{code:'result_not_ready',message:`Alignment job "${job.id}" is not ready (status=${job.status}, result_available=${job.result_available}).`,retryable:['queued','running','cancel_requested'].includes(job.status)});
      }
      const results=await Promise.all(args.job_ids.map(jobId=>client.getJobResult<AlignmentResult>(jobId)));
      const doc=parseProject(envelope.document);
      const labels=['A','B'] as const;
      const candidates:ComparisonCandidateInput[]=[];
      const conditions:Array<Record<string,unknown>>=[];
      for(let idx=0;idx<jobs.length;idx++){
        const job=jobs[idx],result=results[idx],label=labels[idx];
        if(result.binding.asset_id!==project.asset.id) throw new StudioHttpError(409,{code:'source_asset_changed',message:`Alignment job "${job.id}" was computed on a different source audio.`,retryable:false});
        if(result.binding.revision!==envelope.revision){
          throw new StudioHttpError(412,{
            code:'revision_conflict',
            message:`Alignment job "${job.id}" is bound to revision "${result.binding.revision}", which does not match current saved revision "${envelope.revision}". Compare only jobs from the current saved revision.`,
            retryable:false,
            current_revision:envelope.revision,
            params:{job_id:job.id,bound_revision:result.binding.revision,current_revision:envelope.revision},
          });
        }
        const clearUnmatched=Boolean(job.request.clear_unmatched);
        const mergeShortGaps=Boolean(job.request.merge_short_gaps);
        const gapThresholdMs=typeof job.request.gap_threshold_ms==='number'?job.request.gap_threshold_ms:500;
        const merged=mergeAlignment(doc,result,durationMs,clearUnmatched,mergeShortGaps?gapThresholdMs:null);
        const modelName=alignmentModelName(job,result);
        candidates.push({
          label,
          jobId:job.id,
          modelName,
          doc:merged.project,
          scopeIds:new Set(result.scope.map(item=>item.object_id)),
        });
        conditions.push({
          label,
          job_id:job.id,
          model:modelName,
          audio_source:job.request.audio_source??'vocals',
          vocal_result_id:job.request.vocal_result_id??null,
          crop_vocals:job.request.crop_vocals??true,
          smart_extend:job.request.smart_extend_applied ?? job.request.smart_extend === true,
          ...smartExtendSummary(result.smart_extend),
          clear_unmatched:clearUnmatched,
          merge_short_gaps:mergeShortGaps,
          gap_threshold_ms:mergeShortGaps?gapThresholdMs:null,
          use_hints:Boolean(job.request.use_hints),
          convert_particles:Boolean(job.request.convert_particles),
          normalize_input:Boolean(job.request.normalize_input ?? job.request.latin_normalize),
          strip_tone_digits:Boolean(job.request.strip_tone_digits),
          reused_vocal:Boolean(job.request.reused_vocal),
          scope_kind:result.selection?'local':'full',
          scope_unit_count:result.scope.length,
          acoustics_updated:Boolean(result.acoustics),
          acknowledged_state:job.acknowledged_state??null,
          retained_count:merged.retained.length,
          cleared_count:merged.cleared.length,
          merged_gaps:merged.mergedGaps,
        });
      }
      const comparedConditionKeys=['model','audio_source','vocal_result_id','crop_vocals','smart_extend','smart_extend_source','clear_unmatched','merge_short_gaps','gap_threshold_ms','use_hints','convert_particles','normalize_input','strip_tone_digits','scope_kind','scope_unit_count','acoustics_updated'] as const;
      const condition_differences=conditions.length===2
        ? comparedConditionKeys.filter(key=>JSON.stringify(conditions[0][key])!==JSON.stringify(conditions[1][key]))
        : [];
      const {bytes,actual,resultId,resultStatus}=await fetchExcerpt(args,client,15000,doc,envelope.source_asset_id);
      const [energyResult,pitchResult]=await Promise.all([fetchVisualEnergy(client,args.project_id,args.source,resultId,resultStatus,actual), args.include_game_notes ? fetchVisualPitch(client,args.project_id,envelope.source_asset_id,resultId,actual) : null]);
      const {png,energy,...visual}=renderComparisonVisual(bytes,visualDocument(doc,resultId),candidates,actual,{energy:energyResult.data,divergenceThresholdMs:args.divergence_threshold_ms,notes:pitchResult?.track?.notes});
      const energyMeta={...energy,vocal_result_id:energyResult.vocal_result_id,...(!energy.included&&energyResult.reason?{reason:energyResult.reason}:{})};
      return contentPayload([
        {type:'text',text:JSON.stringify({
          project_id:args.project_id,
          revision:envelope.revision,
          source:args.source,
          vocal_result_id:resultId??null,
          actual_range_ms:actual,
          duration_ms:actual[1]-actual[0],
          ...(args.include_game_notes?{pitch:{included:!!pitchResult?.track,reason:pitchResult?.reason??null},game_notes:pitchResult?.track?.notes??[]}:{}),
          energy:energyMeta,
          conditions,
          condition_differences,
          ...visual,
        })},
        {type:'image',data:png.toString('base64'),mimeType:'image/png'},
      ]);
    },
  });
  registry.register({ name: 'get_audio_excerpt', description: 'Return a short listening window as metadata plus 16 kHz mono PCM WAV. Supply start_ms/end_ms or line_id with optional padding; maximum 30 seconds. Default source=vocal and channel_view=mix. Choose mid, side, left or right to check backing phrases or overlap. Spatial views use the underlying stereo before backing mid extraction.', annotations: read,
    inputSchema: { project_id: id(), start_ms: z.number().int().nonnegative().optional(), end_ms: z.number().int().positive().optional(), line_id: id().optional(), padding_ms: z.number().int().nonnegative().max(30000).default(500), source: z.enum(['original','vocal']).default('vocal'), vocal_result_id: id().optional(), channel_view: z.enum(channelViews).default('mix') },
    execute: async (args, { client }) => {
      const {bytes,actual,requested,resultId} = await fetchExcerpt(args,client,30000);
      return contentPayload([{ type: 'text', text: JSON.stringify({ project_id: args.project_id, source: args.source, vocal_result_id: resultId ?? null, channel_view: args.channel_view, requested_range_ms: requested, actual_range_ms: actual, duration_ms: actual[1]-actual[0], sample_rate: 16000, channels: 1, bytes: bytes.length }) }, { type: 'audio', data: bytes.toString('base64'), mimeType: 'audio/wav' }]);
    },
  });
}
