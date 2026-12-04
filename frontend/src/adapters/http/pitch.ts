import { apiJson } from './client';
import type { components } from './generated';
import { jobsApi, type Job } from './jobs';

export type PitchModels = components['schemas']['PitchModels'];
export type PitchModelItem = PitchModels['items'][number];
export type PitchModelId = PitchModelItem['id'];
export type PitchInput = components['schemas']['PitchInput'];
export type PitchLanguage = NonNullable<PitchInput['language']>;
export type PitchTrack = components['schemas']['PitchTrack'];
export type PitchNote = components['schemas']['PitchNote'];
export type PitchJobResult = components['schemas']['JobResult'];

const jsonHeaders = (extra?: Record<string, string>) => ({ 'Content-Type': 'application/json', ...extra });

export const pitchApi = {
  models: (refresh = true) =>
    apiJson<PitchModels>(`/pitch-models${refresh ? '?refresh=true' : ''}`, { cache: 'no-store' }),

  getTrack: (
    projectId: string,
    assetId: string,
    vocalResultId: string,
    window?: { startMs: number; endMs: number },
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams({ asset_id: assetId, vocal_result_id: vocalResultId });
    if (window) {
      query.set('start_ms', String(Math.max(0, Math.floor(window.startMs))));
      query.set('end_ms', String(Math.max(0, Math.ceil(window.endMs))));
    }
    return apiJson<PitchTrack>(
      `/projects/${encodeURIComponent(projectId)}/pitch?${query.toString()}`,
      { cache: 'no-store', signal },
    );
  },

  createJob: (
    projectId: string,
    params: {
      asset_id: string;
      vocal_result_id: string;
      model_id?: PitchModelId | null;
      language?: PitchLanguage | null;
      device?: 'auto' | 'cpu';
    },
    idempotencyKey: string = crypto.randomUUID(),
  ) =>
    apiJson<Job>(`/projects/${encodeURIComponent(projectId)}/jobs/pitch`, {
      method: 'POST',
      headers: jsonHeaders({ 'Idempotency-Key': idempotencyKey }),
      body: JSON.stringify({
        params: {
          asset_id: params.asset_id,
          vocal_result_id: params.vocal_result_id,
          ...(params.model_id ? { model_id: params.model_id } : {}),
          language: params.language ?? null,
          device: params.device ?? 'auto',
        },
      }),
    }),

  getJob: (jobId: string) => apiJson<Job>(`/jobs/${encodeURIComponent(jobId)}`, { cache: 'no-store' }),

  jobResult: (jobId: string) =>
    apiJson<PitchJobResult>(`/jobs/${encodeURIComponent(jobId)}/result`, { cache: 'no-store' }),

  retryCpu: (jobId: string, idempotencyKey: string = crypto.randomUUID()) =>
    apiJson<Job>(`/jobs/${encodeURIComponent(jobId)}/retry-cpu`, {
      method: 'POST',
      headers: jsonHeaders({ 'Idempotency-Key': idempotencyKey }),
      body: JSON.stringify({}),
    }),

  cancel: (jobId: string, keepalive = false) => jobsApi.cancel(jobId, keepalive),
};
