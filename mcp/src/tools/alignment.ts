import { displayLines } from '../../../frontend/src/domain/amll-compatibility';
import { parseProject } from '../../../frontend/src/adapters/project-codec';
import { toRomaji } from 'wanakana';
import { lineText } from '../../../frontend/src/domain/lyric-document';
import { timeEnvelope } from '../../../frontend/src/domain/lyric-commands';
import { beatDeviationMs } from '../../../frontend/src/domain/beat-grid';
import { id, invalid, requireLine } from './editing';
import { z } from 'zod';
import { localAlignmentTargets, mergeAlignment, smartExtendModes, type AlignmentResult } from '../../../frontend/src/domain/alignment';
import { assertAmll } from '../../../frontend/src/domain/amll-compatibility';
import { validateProjectEditing } from '../../../frontend/src/domain/project-editing';
import { StudioHttpError, smartExtendSummary, type SmartExtendMetadata, type AlignmentOptions } from '../client';
import { mutateProjectDocument, type MutationResult } from './cas';
import type { ToolRegistry } from './registry';

const ACTIVE_JOB_STATUSES = new Set(['queued', 'running', 'cancel_requested']);

function toolError(status: number, code: string, message: string, extra: Partial<{ retryable: boolean; params: Record<string, unknown> }> = {}) {
  return new StudioHttpError(status, {
    code,
    message,
    retryable: extra.retryable ?? false,
    ...(extra.params ? { params: extra.params } : {}),
  });
}

const fusionModels = z.array(id()).min(2).optional().describe(
  'For model_id="fusion", supply distinct ready model IDs. Use vocals and smart_extend=auto. Omit when reusing a preview token.',
);
const continuousWindow = 'A local alignment uses one continuous [min, max] audio window. Split discontiguous targets into independent tasks; preview, submit and apply each in turn.';
const scopeSchema = () => ({
  line_role: z.enum(['all','main','background']).default('all').describe('Whole-song role filter; respects skip_alignment, keeps the full audio range and preserves document flags. Non-all roles cannot combine with local scopes.'),
  scope_ids: z.array(id()).min(1).optional().describe(`Reading leaf IDs; mutually exclusive with scope_line_ids and scope_word_ids. ${continuousWindow}`),
  scope_line_ids: z.array(id()).min(1).optional().describe(`Single or consecutive adjacent rows, using row/word/ruby union envelope without padding. ${continuousWindow}`),
  scope_word_ids: z.array(id()).min(1).optional().describe(`Adjacent words, using word/ruby union envelope without padding. ${continuousWindow}`),
});
async function resolveScope(client: import('../client').StudioClient, projectId: string, revision: string, args: {scope_ids?:string[];scope_line_ids?:string[];scope_word_ids?:string[];line_role?:'all'|'main'|'background'}) {
  if ([args.scope_ids,args.scope_line_ids,args.scope_word_ids].filter(value => value !== undefined).length > 1) invalid('scope_ids, scope_line_ids and scope_word_ids are mutually exclusive.');
  const ids = args.scope_line_ids ?? args.scope_word_ids ?? args.scope_ids;
  if (ids && args.line_role && args.line_role !== 'all') invalid('line_role filtering is only available for whole-song alignment.');
  if (!ids) return { options: {scope_ids:null,scope_envelope_ids:null}, envelope_ms: null, warnings: [] as string[] };
  const envelope = await client.getDocumentEnvelope(projectId);
  if (envelope.revision !== revision) throw toolError(412,'revision_conflict','Selection revision changed; read and preview again.');
  const doc = parseProject(envelope.document);
  const ordered = displayLines(doc.lyrics, doc.lineOrder);
  const words = ordered.flatMap((line, index) => line.words.map(word => ({word, lineNumber:index + 1})));
  const leaves = words.flatMap<{id:string;beginMs:number|null;endMs:number|null}>(({word}) => word.rubyUnits.length ? word.rubyUnits : [word]);
  const kind = args.scope_line_ids ? 'lines' : 'words';
  const known = args.scope_ids ? leaves : kind === 'lines' ? ordered : words.map(item => item.word);
  if (new Set(ids).size !== ids.length || ids.some(id => !known.some(item => item.id === id))) invalid('Selection contains duplicate or unknown IDs.');
  const scope = args.scope_ids
    ? { ids, envelopeIds: null, ...timeEnvelope(leaves.filter(unit => ids.includes(unit.id))) }
    : localAlignmentTargets(doc.lyrics, kind, ids);
  if (scope.ids.length < 1) invalid('Local alignment requires at least one reading leaf.');
  if (scope.beginMs === null || scope.endMs === null || scope.beginMs >= scope.endMs) invalid('Selected units have no valid time envelope; set row/word timing first.');
  const warnings: string[] = [];
  const pronounceable = (word: typeof words[number]['word']) => /[\p{L}\p{N}]/u.test(word.rubyUnits.length ? word.rubyUnits.map(unit => unit.reading).join('') : word.text);
  if (!args.scope_ids) {
    const items = kind === 'lines' ? ordered.map((line,index) => ({id:line.id,lineNumber:index+1,speaks:line.words.some(pronounceable)}))
      : words.map(({word,lineNumber}) => ({id:word.id,lineNumber,speaks:pronounceable(word)}));
    const indices = items.flatMap((item,index) => ids.includes(item.id) ? [index] : []);
    const skipped = items.slice(Math.min(...indices), Math.max(...indices)+1).filter(item => !ids.includes(item.id) && item.speaks);
    if (skipped.length) warnings.push(`Discontiguous range covers ${skipped.length} unselected pronounceable ${kind} in display lines ${skipped[0].lineNumber}–${skipped.at(-1)!.lineNumber}. The continuous audio envelope includes unrelated audio; split into independent local alignment tasks.`);
  }
  return {options:{scope_ids:scope.ids,scope_envelope_ids:scope.envelopeIds},envelope_ms:[scope.beginMs,scope.endMs],warnings};
}

export function registerAlignmentTools(registry: ToolRegistry): void {
  registry.register({
    name: 'inspect_alignment_phonetics',
    description: 'Read-only acoustic pronunciation evidence from a succeeded alignment job, applied or unapplied. Compare expected_romaji, decoded_romaji and low_chars before timing refinement. Prefer Karatimer RomajiASR or NextFire for Japanese and MMS_FA for non-Japanese. Karatimer NEST exposes kana/English phoneme evidence and window queries; candidate pronunciation scoring is currently unavailable for that adapter. RomajiASR uses space-delimited mora tokens, including cl and N. Confirm uncertain evidence against the recording or local candidate scores. Correct confirmed readings via apply_readings or edit_lyrics, save, then rerun alignment.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      project_id: id(), job_id: id(),
      detail: z.enum(['summary', 'anomalies', 'full']).default('summary')
        .describe('summary includes every selected line. anomalies keeps lines with pmax below threshold and nonblank top1_p >= 0.40. full requires up to five lines or a time window.'),
      line_ids: z.array(id()).min(1).optional()
        .describe('Distinct line IDs from this alignment job. Mutually exclusive with start_ms/end_ms.'),
      start_ms: z.number().int().nonnegative().optional()
        .describe('Source-audio start in ms. Supply with end_ms to request full window detail.'),
      end_ms: z.number().int().nonnegative().optional()
        .describe('Source-audio end in ms. The span from start_ms must be positive and at most 15000 ms.'),
      padding_ms: z.number().int().min(0).max(2000).default(200)
        .describe('Context to add on each side of the free-decode range, in ms. Full query windows are capped at 15000 ms.'),
      low_confidence_threshold: z.number().min(0).max(1).default(0.05),
      candidates: z.array(z.object({ label: z.string().min(1).optional(), reading: z.string().min(1).max(2000) })).min(1).max(5).optional()
        .describe('Explicit kana or Latin pronunciations of the entire selection. Requires exactly one line ID or a time window and returns full detail.'),
    },
    execute: async ({project_id, job_id, ...body}, {client}) => {
      const { start_ms, end_ms, line_ids, detail, candidates } = body;
      const window = start_ms !== undefined || end_ms !== undefined;
      if (window && (start_ms === undefined || end_ms === undefined || end_ms <= start_ms || end_ms - start_ms > 15000)) {
        invalid('Provide start_ms/end_ms together with a positive span <= 15000 ms.');
      }
      if (line_ids && (window || new Set(line_ids).size !== line_ids.length)) {
        invalid('line_ids must be distinct and mutually exclusive with a time window.');
      }
      if (detail === 'full' && !window && (!line_ids || line_ids.length > 5)) {
        invalid('full requires up to 5 line_ids or a time window.');
      }
      if (candidates && !window && line_ids?.length !== 1) {
        invalid('candidates require exactly one line_id or a time window.');
      }
      const job = await client.getJob(job_id);
      if (job.project_id !== project_id) throw toolError(422, 'project_mismatch', 'Alignment job belongs to another project.');
      if (job.kind !== 'alignment') throw toolError(422, 'invalid_job_kind', 'Expected an alignment job.');
      if (job.status !== 'succeeded') throw toolError(409, 'result_not_ready', 'Expected a succeeded alignment job.');
      return client.getAlignmentPhonetics(job_id, body);
    },
  });
  registry.register({
    name: 'inspect_alignment_fusion',
    description: 'Read pending review boundaries from a completed fusion job at its input revision. Times are milliseconds. Includes disagreement, fallback, interpolation and unresolved gaps.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      project_id: id(), job_id: id(), line_ids: z.array(id()).min(1).optional(),
      start_ms: z.number().int().nonnegative().optional(), end_ms: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(200).default(50),
    },
    execute: async ({project_id, job_id, line_ids, start_ms, end_ms, offset, limit}, {client}) => {
      if ((start_ms === undefined) !== (end_ms === undefined) ||
          (start_ms !== undefined && end_ms !== undefined && start_ms >= end_ms)) invalid('Provide a positive time window.');
      const job = await client.getJob(job_id);
      if (job.project_id !== project_id || job.kind !== 'alignment') invalid('Expected an alignment job for this project.');
      if (job.status !== 'succeeded') throw toolError(409, 'result_not_ready', 'Expected a succeeded job.');
      const result = await client.getFusionReview(job_id);
      if (!result.fusion_review) throw toolError(422, 'not_fusion', 'Expected a fusion job.');
      const rows = result.fusion_review.filter(row =>
        (!line_ids || line_ids.includes(row.line_id)) &&
        (start_ms === undefined || end_ms === undefined || (row.final_ms && row.final_ms[0] < end_ms && row.final_ms[1] > start_ms)));
      return { project_id, job_id, revision: result.binding.revision, models: result.fusion_models, members: result.fusion_members,
        total: rows.length, offset, pending_review: rows.slice(offset,offset + limit) };
    },
  });

  registry.register({
    name:'inspect_alignment_anomalies',
    description:'Read-only M8 anomaly scan after Japanese first-pass alignment. balanced flags short units OR adjacent same-vowel/reading imbalance; conservative only flags imbalance. Missing/invalid timings are also reported for repair. Use get_acoustics before choosing a safe row envelope and a different alignment model.',
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true},
    inputSchema:{project_id:id(),line_ids:z.array(id()).min(1).optional(),short_threshold_ms:z.number().int().positive().default(40),mode:z.enum(['balanced','conservative']).default('balanced')},
    execute:async(args,{client})=>{
      const envelope=await client.getDocumentEnvelope(args.project_id),doc=parseProject(envelope.document);
      args.line_ids?.forEach(id=>requireLine(doc,id));
      const ordered=displayLines(doc.lyrics,doc.lineOrder);
      const lines=ordered.filter(line=>args.line_ids ? args.line_ids.includes(line.id) : !doc.editing.skippedAlignmentLineIds.includes(line.id));
      const anomalies=lines.flatMap(line=>{
        const leaves=line.words.flatMap<{id:string;text:string;beginMs:number|null;endMs:number|null}>(word=>word.rubyUnits.length ? word.rubyUnits.filter(u=>u.reading.trim()).map(u=>({...u,text:u.reading})) : word.text.trim() && !(/^[\s\p{P}]+$/u.test(word.text) && !/[ー〜～~]/u.test(word.text)) ? [word] : []);
        const reasons=new Set<string>(),flags=new Map<string, {unit_id:string;text:string;begin_ms:number|null;end_ms:number|null;duration_ms:number|null;reasons:string[]}>();
        const flag=(unit:typeof leaves[number],reason:string)=>{
          reasons.add(reason);
          let item=flags.get(unit.id);
          if(!item){item={unit_id:unit.id,text:unit.text,begin_ms:unit.beginMs,end_ms:unit.endMs,duration_ms:unit.beginMs===null||unit.endMs===null?null:unit.endMs-unit.beginMs,reasons:[]};flags.set(unit.id,item);}
          if(!item.reasons.includes(reason))item.reasons.push(reason);
        };
        const valid=(unit:typeof leaves[number])=>unit.beginMs!==null&&unit.endMs!==null&&unit.endMs>unit.beginMs;
        for(const unit of leaves){
          if(unit.beginMs===null||unit.endMs===null)flag(unit,'missing_timing');
          else if(!valid(unit))flag(unit,'invalid_timing');
          else if(args.mode==='balanced'&&unit.endMs!-unit.beginMs!<args.short_threshold_ms)flag(unit,'short_unit');
        }
        for(let index=1;index<leaves.length;index++){
          const left=leaves[index-1],right=leaves[index];if(!valid(left)||!valid(right))continue;
          const a=toRomaji(left.text).toLowerCase(),b=toRomaji(right.text).toLowerCase();
          // M8 compares identical readings or vowels touching at the unit boundary.
          const same=!!a&&(a===b||/[aeiou]$/.test(a)&&b[0]===a.at(-1));
          const small=Math.min(left.endMs!-left.beginMs!,right.endMs!-right.beginMs!),large=Math.max(left.endMs!-left.beginMs!,right.endMs!-right.beginMs!);
          if(same&&(small<40||small<80&&large>=4*small)){flag(left,'same_vowel_imbalance');flag(right,'same_vowel_imbalance');}
        }
        const scope=localAlignmentTargets(doc.lyrics,'lines',[line.id]);
        if(!reasons.size)return [];
        const grid = doc.beatGrid;
        const flagged = [...flags.values()].map(unit => grid && unit.begin_ms !== null
          ? { ...unit, begin_beat_deviation_ms: beatDeviationMs(unit.begin_ms, grid) } : unit);
        return [{line_id:line.id,line_number:ordered.indexOf(line)+1,text:lineText(line),reasons:[...reasons],line_envelope_ms:[scope.beginMs,scope.endMs],flagged_units:flagged}];
      });
      return {revision:envelope.revision,scanned_lines:lines.length,anomaly_count:anomalies.length,anomalies,
        ...(doc.beatGrid ? { beat_grid: doc.beatGrid } : {})};
    },
  });

  registry.register({
    name: 'list_alignment_models',
    description:
      'List installed forced-alignment models, package identity, native input and extension capabilities, and default_fusion_model_ids. Select at least two distinct ready IDs for fusion; display names can repeat.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      refresh: z
        .boolean()
        .default(false)
        .describe('When true, rescans the alignment models directory and hardware devices.'),
    },
    execute: async ({ refresh }, { client }) => {
      const catalog = await client.listAlignmentModels(refresh);
      return {
        source: catalog.source,
        default_fusion_model_ids: catalog.default_fusion_model_ids,
        error: catalog.error,
        items: catalog.items.map((item) => ({
          id: item.id,
          name: item.name,
          label: item.label,
          version: item.version,
          package_id: item.package_id,
          supports_smart_extend: item.supports_smart_extend,
          type: item.type,
          status: item.status,
          input_unit: item.input_unit,
          supports_tone_digits: item.supports_tone_digits,
          recommended_smart_extend: item.recommended_smart_extend,
          ...(item.reason ? { reason: item.reason } : {}),
        })),
      };
    },
  });

  registry.register({
    name: 'preview_alignment',
    description:
      'Preview forced-alignment input for the current saved document revision (or specified revision), returning alignable lines, unknown token warnings, and a model_preview token for start_alignment. Local preview returns envelope_ms and optional discontiguous warnings. A local task uses one continuous [min, max] window; split discontiguous targets into independent tasks, preview/submit/apply each. scope_line_ids/scope_word_ids resolve local reading leaves and parent union envelopes without padding; mutually exclusive with scope_ids. After NextFire use anomaly diagnosis + acoustics, then a different MMS_FA model with smart_extend=on, never same-model local retry.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      project_id: z.string().min(1).describe('Target project ID.'),
      model_id: z.string().min(1).describe('Ready model ID or "fusion" for Japanese multi-model alignment.'),
      fusion_model_ids: fusionModels,
      vocal_result_id: id().optional().describe('Explicit ready vocal or backing result for this source; preserves saved acoustic slots.'),
      ...scopeSchema(),
      revision: z
        .string()
        .min(1)
        .optional()
        .describe('Saved document revision to preview. Defaults to the latest saved revision.'),
      detail: z.enum(['summary', 'issues', 'full']).default('summary'),
      line_ids: z.array(z.string().min(1)).min(1).optional(),
      convert_particles: z.boolean().default(true).describe('Normalize Japanese particles (は→わ / へ→え / を→お).'),
      normalize_input: z.boolean().default(true).describe('Convert readings to the model vocabulary. Disable for native characters or space-separated native mora tokens.'),
      strip_tone_digits: z.boolean().default(false).describe('Strip tone digits from pinyin/romanized tokens.'),
      audio_source: z.enum(['vocals','original']).default('vocals'),
      crop_vocals: z.boolean().default(true),
      use_hints: z.boolean().default(false),
      line_blank: z.boolean().default(false),
      rest_blank: z.boolean().default(false),
      rest_token: z.boolean().default(false),
      smart_extend: z.enum(smartExtendModes).default('auto').describe('Use the model recommendation, or explicitly turn end extension on or off.'),
    },
    execute: async (
      { project_id, model_id, fusion_model_ids, revision, convert_particles, normalize_input, strip_tone_digits, smart_extend, detail, line_ids, vocal_result_id, line_role, audio_source, crop_vocals, use_hints, line_blank, rest_blank, rest_token, ...selection },
      { client },
    ) => {
      const targetRevision = revision ?? (await client.getDocumentEnvelope(project_id)).revision;
      const { options: scope, envelope_ms, warnings } = await resolveScope(client,project_id,targetRevision,{...selection,line_role});
      const summary = await client.previewAlignment(project_id, targetRevision, model_id, {
        fusion_model_ids,
        audio_source, crop_vocals, use_hints, line_blank, rest_blank, rest_token,
        convert_particles,
        normalize_input,
        strip_tone_digits,
        smart_extend,
        line_role,
        ...scope,
        ...(vocal_result_id ? {vocal_result_id} : {}),
      });
      const { inputs = [], ...counts } = summary;
      let allowed: Set<string> | undefined;
      if (line_ids && detail !== 'summary') {
        const { parseProject } = await import('../../../frontend/src/adapters/project-codec');
        const envelope = await client.getDocumentEnvelope(project_id);
        if (envelope.revision !== targetRevision) throw toolError(412, 'revision_conflict', 'Preview revision changed; read and preview again.');
        const doc = parseProject(envelope.document);
        allowed = new Set(doc.lyrics.lines.filter(line => line_ids.includes(line.id)).flatMap(line => line.words.flatMap(word => [word.id, ...word.rubyUnits.map(unit => unit.id)])));
      }
      const issues = inputs.filter(input => input.problem || input.unknown_characters?.length);
      return { project_id, revision: targetRevision, model_id, line_role, ...scope, ...counts, ...(vocal_result_id ? {vocal_result_id} : {}),
        ...(scope.scope_ids ? {envelope_ms, ...(warnings.length ? {warnings} : {})} : {}),
        ...(detail === 'summary' ? { issues: issues.map(({ object_id, problem, unknown_characters }) => ({ object_id, problem, unknown_characters })) }
          : { inputs: (detail === 'full' ? inputs : issues).filter(input => !allowed || allowed.has(input.object_id)) }),
      };
    },
  });

  registry.register({
    name: 'start_alignment',
    description:
      'Submit an asynchronous forced-alignment job on the saved project revision and return job_id immediately (auto-chains vocal separation if missing). Returns retryable busy guidance when the project queue slot is occupied. Use matching preview scope/options/revision. A local task uses one continuous [min, max] audio window; split discontiguous targets into independent tasks, preview/submit/apply each. scope_line_ids/scope_word_ids are local shortcuts; scope_ids is the direct leaf path. Keep vocals/crop enabled and blank/rest heuristics off. Recommend explicit merge_short_gaps=true,gap_threshold_ms=100 for whole-song/local NextFire and MMS_FA jobs (schema defaults unchanged). For Japanese NextFire anomalies switch to MMS_FA+smart_extend=on after acoustic review; never retry locally with the same model.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      project_id: z.string().min(1).describe('Target project ID.'),
      revision: z
        .string()
        .min(1)
        .optional()
        .describe('Saved revision to align against. Defaults to latest saved revision.'),
      model_preview: z
        .string()
        .min(1)
        .optional()
        .describe('model_preview token from preview_alignment. If omitted, provide model_id to auto-preview first.'),
      fusion_model_ids: fusionModels,
      model_id: z
        .string()
        .min(1)
        .optional()
        .describe('Alignment model ID used to run preview automatically when model_preview is omitted.'),
      idempotency_key: z.string().min(1).optional().describe('Optional Idempotency-Key for safe retry.'),
      convert_particles: z.boolean().default(true),
      normalize_input: z.boolean().default(true),
      strip_tone_digits: z.boolean().default(false),
      audio_source: z.enum(['vocals','original']).default('vocals').describe('Audio waveform source; original with crop_vocals=false skips separation.'),
      crop_vocals: z.boolean().default(true).describe('Intersect the selected envelope with vocal analysis segments.'),
      vocal_result_id: id().optional().describe('Explicit ready vocal or backing result for this source; preserves saved acoustic slots.'),
      ...scopeSchema(),
      use_hints: z.boolean().default(false),
      line_blank: z.boolean().default(false),
      rest_blank: z.boolean().default(false),
      rest_token: z.boolean().default(false),
      clear_unmatched: z.boolean().default(false),
      smart_extend: z.enum(smartExtendModes).default('auto'),
      merge_short_gaps: z.boolean().default(false),
      gap_threshold_ms: z.number().int().min(1).default(500),
    },
    execute: async (args, { client }) => {
      if (args.vocal_result_id && args.audio_source !== 'vocals') invalid('vocal_result_id requires audio_source=vocals.');
      const targetRevision = args.revision ?? (await client.getDocumentEnvelope(args.project_id)).revision;
      const { options: scope } = await resolveScope(client,args.project_id,targetRevision,args);
      if (args.model_preview && args.fusion_model_ids) invalid('A preview token already binds its models.');
      let modelPreview = args.model_preview;
      if (!modelPreview) {
        if (!args.model_id) {
          throw toolError(
            422,
            'model_required',
            'Provide either model_preview (from preview_alignment) or model_id.',
          );
        }
        const summary = await client.previewAlignment(args.project_id, targetRevision, args.model_id, {
          fusion_model_ids: args.fusion_model_ids,
          audio_source: args.audio_source, crop_vocals: args.crop_vocals, use_hints: args.use_hints,
          line_blank: args.line_blank, rest_blank: args.rest_blank, rest_token: args.rest_token,
          convert_particles: args.convert_particles,
          normalize_input: args.normalize_input,
          strip_tone_digits: args.strip_tone_digits,
          line_role: args.line_role,
          smart_extend: args.smart_extend,
          ...scope,
          ...(args.vocal_result_id ? {vocal_result_id:args.vocal_result_id} : {}),
        });
        if (!summary.emitting_count) {
          throw toolError(
            422,
            'alignment_no_emitting_units',
            `Model "${args.model_id}" produced 0 emitting alignment units for project "${args.project_id}".`,
          );
        }
        modelPreview = summary.model_preview;
      }

      const activeCheck = await client.listJobs(args.project_id, 10);
      const blocking = activeCheck.items.find(
        (job) => ['vocal', 'alignment', 'pitch'].includes(job.kind) && ACTIVE_JOB_STATUSES.has(job.status),
      );
      if (blocking) {
        throw toolError(
          409,
          'job_slot_busy',
          `Project already has an active ${blocking.kind} job (${blocking.id}, status=${blocking.status}). Wait for completion or cancel it before starting alignment.`,
          {
            retryable: true,
            params: {
              active_job_id: blocking.id,
              active_job_kind: blocking.kind,
              active_job_status: blocking.status,
              active_job_stage: blocking.stage,
            },
          },
        );
      }

      const options: AlignmentOptions = {
        line_role:args.line_role, audio_source:args.audio_source, crop_vocals:args.crop_vocals,...scope,
        ...(args.vocal_result_id ? {vocal_result_id:args.vocal_result_id} : {}),
        convert_particles: args.convert_particles,
        normalize_input: args.normalize_input,
        strip_tone_digits: args.strip_tone_digits,
        model_preview: modelPreview,
        use_hints: args.use_hints,
        line_blank: args.line_blank,
        rest_blank: args.rest_blank,
        rest_token: args.rest_token,
        clear_unmatched: args.clear_unmatched,
        smart_extend: args.smart_extend,
        merge_short_gaps: args.merge_short_gaps,
        gap_threshold_ms: args.gap_threshold_ms,
      };

      try {
        const job = await client.startAlignment(
          args.project_id,
          targetRevision,
          options,
          args.idempotency_key,
        );
        return {
          job_id: job.id,
          project_id: job.project_id,
          kind: job.kind,
          status: job.status,
          stage: job.stage,
          revision: targetRevision,
          created_at: job.created_at,
        };
      } catch (err) {
        if (err instanceof StudioHttpError && err.status === 409) {
          const jobs = await client.listJobs(args.project_id, 10);
          const busyJob = jobs.items.find(
            (job) => ['vocal', 'alignment', 'pitch'].includes(job.kind) && ACTIVE_JOB_STATUSES.has(job.status),
          );
          if (busyJob) {
            throw toolError(
              409,
              'job_slot_busy',
              `Project already has an active ${busyJob.kind} job (${busyJob.id}, status=${busyJob.status}). Wait for completion or cancel it before retrying.`,
              {
                retryable: true,
                params: {
                  active_job_id: busyJob.id,
                  active_job_kind: busyJob.kind,
                  active_job_status: busyJob.status,
                },
              },
            );
          }
        }
        throw err;
      }
    },
  });

  registry.register({
    name: 'get_job_status',
    description:
      'Query background job status, stage, progress, acknowledgement state, hardware engine info, and error details (including cpu_retry availability). Default summary omits engine configuration; detail=full returns the complete engine.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      job_id: z.string().min(1).describe('Job ID returned by start_alignment or get_project_summary.'),
      detail: z.enum(['summary', 'full']).default('summary'),
    },
    execute: async ({ job_id, detail }, { client }) => {
      const job = await client.getJob(job_id);
      const result = job.kind === 'alignment' && job.status === 'succeeded' && job.result_available
        ? await client.getJobResult<{ smart_extend?: SmartExtendMetadata }>(job_id) : null;
      return {
        ...(result ? smartExtendSummary(result.smart_extend) : {}),
        job_id: job.id,
        project_id: job.project_id,
        kind: job.kind,
        status: job.status,
        stage: job.stage,
        ...(typeof job.progress === 'number' ? { progress: job.progress } : {}),
        model: job.request.model ?? (job.request.model_name ? { name: job.request.model_name } : null),
        devices: job.request.devices ?? null,
        reused_vocal: job.request.reused_vocal ?? null,
        result_available: job.result_available,
        acknowledged_state: job.acknowledged_state ?? null,
        bound_revision:
          typeof job.request.revision === 'string'
            ? job.request.revision
            : typeof job.request.bound_revision === 'string'
              ? job.request.bound_revision
              : null,
        error: job.error
          ? {
              code: job.error.code ?? null,
              message: job.error.message ?? null,
              cpu_retry: Boolean(job.error.cpu_retry),
              stage: job.error.stage ?? null,
            }
          : null,
        engine: detail === 'full' || job.engine === null ? job.engine
          : Object.fromEntries(Object.entries(job.engine).filter(([key]) => !['configuration_yaml', 'config', 'training'].includes(key))),
        created_at: job.created_at,
        updated_at: job.updated_at,
      };
    },
  });

  registry.register({
    name: 'cancel_job',
    description: 'Cancel a queued or running background job.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      job_id: z.string().min(1).describe('Job ID to cancel.'),
    },
    execute: async ({ job_id }, { client }) => {
      const job = await client.cancelJob(job_id);
      return {
        job_id: job.id,
        project_id: job.project_id,
        kind: job.kind,
        status: job.status,
        stage: job.stage,
        updated_at: job.updated_at,
      };
    },
  });

  registry.register({
    name: 'apply_alignment_result',
    description:
      'Fetch the result of a succeeded alignment job, verify binding revision & source asset match, apply mergeAlignment (envelope recomputation, short-gap merging, acoustics update), save via If-Match CAS, and mark the job acknowledged as applied.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      job_id: z.string().min(1).describe('Succeeded alignment job ID.'),
      project_id: z.string().min(1).optional().describe('Optional project ID sanity check.'),
      expected_revision: z.string().min(1).optional().describe('Optional expected document revision.'),
      idempotency_key: z.string().min(1).optional().describe('Optional Idempotency-Key for safe retry.'),
      clear_unmatched: z
        .boolean()
        .optional()
        .describe('Override job clear_unmatched option when merging alignment.'),
      merge_short_gaps: z
        .boolean()
        .optional()
        .describe('Override job merge_short_gaps option when merging alignment.'),
      gap_threshold_ms: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('Override job gap_threshold_ms option when merging short gaps.'),
    },
    execute: async (
      {
        job_id,
        project_id,
        expected_revision,
        idempotency_key,
        clear_unmatched,
        merge_short_gaps,
        gap_threshold_ms,
      },
      { client, idempotency },
    ) => {
      const job = await client.getJob(job_id);
      if (job.kind !== 'alignment') {
        throw toolError(422, 'invalid_job_kind', `Job "${job_id}" has kind "${job.kind}", expected "alignment".`);
      }
      if (project_id && job.project_id !== project_id) {
        throw toolError(
          422,
          'project_mismatch',
          `Job "${job_id}" belongs to project "${job.project_id}", not "${project_id}".`,
        );
      }
      if (job.status !== 'succeeded' || !job.result_available) {
        throw toolError(
          409,
          'result_not_ready',
          `Alignment job "${job_id}" is not ready (status=${job.status}, result_available=${job.result_available}).`,
          { retryable: ACTIVE_JOB_STATUSES.has(job.status) },
        );
      }

      const [result, summary] = await Promise.all([
        client.getJobResult<AlignmentResult>(job_id),
        client.getProject(job.project_id),
      ]);

      const durationMs = summary.asset?.source_duration_ms ?? summary.asset?.duration_ms ?? null;
      if (durationMs === null) {
        throw toolError(422, 'duration_unknown', 'Project source audio duration is unavailable.');
      }
      if (summary.asset?.id !== result.binding.asset_id) {
        throw toolError(
          409,
          'source_asset_changed',
          'Project source audio changed after the alignment job was submitted. Run preview_alignment and start_alignment again.',
        );
      }

      if (expected_revision && expected_revision !== result.binding.revision) {
        throw toolError(
          412,
          'revision_conflict',
          `Alignment result is bound to revision "${result.binding.revision}", which does not match expected_revision "${expected_revision}". Re-preview and re-run alignment.`,
          { params: { bound_revision: result.binding.revision, expected_revision } },
        );
      }

      const clearUnmatched =
        clear_unmatched ??
        job.request.clear_unmatched as boolean;
      const mergeShortGaps =
        merge_short_gaps ??
        job.request.merge_short_gaps as boolean;
      const thresholdMs =
        gap_threshold_ms ??
        job.request.gap_threshold_ms as number;

      type AlignmentMutation = MutationResult<{
        cleared_count: number;
        retained_count: number;
        merged_gaps: number;
      }>;
      let mutation = idempotency?.checkpoint as AlignmentMutation | undefined;
      if (!mutation) {
        mutation = await mutateProjectDocument(
          client,
          job.project_id,
          {
            expectedRevision: result.binding.revision,
            idempotencyKey: idempotency_key,
          },
          (doc) => {
            const merged = mergeAlignment(
              doc,
              result,
              durationMs,
              clearUnmatched,
              mergeShortGaps ? thresholdMs : null,
            );
            if (merged.project !== doc) {
              validateProjectEditing(merged.project.lyrics, merged.project.editing);
              assertAmll(merged.project.lyrics, merged.project.amll);
            }
            return {
              nextDoc: merged.project,
              summary: {
                cleared_count: merged.cleared.length,
                retained_count: merged.retained.length,
                merged_gaps: merged.mergedGaps,
              },
            };
          },
        );
        idempotency?.saveCheckpoint(mutation);
      }

      await client.acknowledgeJob(job_id, 'applied');

      return {
        ...mutation,
        job_id,
        acknowledged_state: 'applied',
        normalization: result.normalization ?? null,
      };
    },
  });
}
