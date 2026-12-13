import { apiJson } from './client';
import type { AlignmentResult, SmartExtendMode } from '../../domain/alignment';
import type { Job } from './jobs';
export type AlignmentOptions = {line_role?:'all'|'main'|'background';vocal_result_id?:string|null;audio_source:'vocals'|'original'; crop_vocals:boolean; scope_ids:string[]|null;scope_envelope_ids:string[]|null;convert_particles:boolean; normalize_input:boolean; strip_tone_digits:boolean; model_preview:string; use_hints:boolean; line_blank:boolean; rest_blank:boolean; rest_token:boolean; clear_unmatched:boolean; smart_extend:SmartExtendMode; merge_short_gaps:boolean; gap_threshold_ms:number};
export const defaultAlignmentOptions = (): AlignmentOptions => ({audio_source:'vocals',crop_vocals:true,scope_ids:null,scope_envelope_ids:null,convert_particles:true, normalize_input:true, strip_tone_digits:false, model_preview:'', use_hints:false, line_blank:false, rest_blank:false, rest_token:false, clear_unmatched:false, smart_extend:'auto', merge_short_gaps:false, gap_threshold_ms:500});
export type AlignmentCatalog = {directory:string;source:string;editable:boolean;error:string|null;default_fusion_model_ids:string[];items:{id:string|null;name:string;label?:string;directory_name?:string;package_id?:string|null;version?:string|null;type:string|null;status:string;reason?:string;input_unit?:'char'|'mora_token'|'kana_phoneme';supports_tone_digits?:boolean;supports_smart_extend?:boolean;recommended_smart_extend?:boolean}[]};
export type AlignmentSummary = {model_preview:string; line_count:number; skipped_count:number; unknown_count:number; hint_count:number; emitting_count:number; input_unit?: 'char'|'mora_token'|'kana_phoneme'; smart_extend_applied?:boolean};

const postJson = <T>(path: string, body: unknown, key?: string) =>
  apiJson<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(body) });

export const alignmentApi = {
  models: (refresh=false) => apiJson<AlignmentCatalog>(`/alignment-models?refresh=${refresh}`),
  directory: (path:string|null) => postJson<AlignmentCatalog>('/alignment-models/directory',{path}),
  preview: (pid:string, revision:string, model:string, options:AlignmentOptions, members?:string[]) => {
    const query = new URLSearchParams({revision,model,convert_particles:String(options.convert_particles),normalize_input:String(options.normalize_input),strip_tone_digits:String(options.strip_tone_digits),smart_extend:options.smart_extend});
    for (const key of ['audio_source','crop_vocals','use_hints','line_blank','rest_blank','rest_token'] as const) {
      if (options[key] !== undefined) query.set(key, String(options[key]));
    }
    for (const id of members ?? []) query.append('fusion_model_ids',id);
    if (options.line_role) query.set('line_role',options.line_role);
    if (options.vocal_result_id) query.set('vocal_result_id',options.vocal_result_id);
    for (const id of options.scope_ids ?? []) query.append('scope_ids',id);
    for (const id of options.scope_envelope_ids ?? []) query.append('scope_envelope_ids',id);
    return apiJson<AlignmentSummary>(`/projects/${pid}/alignment-preview?${query}`);
  },
  start: (pid:string, revision:string, options:AlignmentOptions, key:string) => postJson<Job>(`/projects/${pid}/jobs/alignment`,{params:{revision,...options}},key),
  state: (id:string) => apiJson<Job>(`/jobs/${id}`),
  result: (id:string) => apiJson<AlignmentResult>(`/jobs/${id}/result`),
};
