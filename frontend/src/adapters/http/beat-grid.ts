import { apiJson } from './client';
import type { components } from './generated';

export type BeatEstimate = components['schemas']['BeatEstimate'];
export type BeatFit = components['schemas']['BeatFit'];

export const beatGridApi = {
  estimate: (projectId: string, assetId: string, signal?: AbortSignal) =>
    apiJson<BeatEstimate>(
      `/projects/${encodeURIComponent(projectId)}/beat-grid/estimate?asset_id=${encodeURIComponent(assetId)}`,
      { cache: 'no-store', signal },
    ),
  fit: (projectId: string, revision: string, bpm: number, signal?: AbortSignal) =>
    apiJson<BeatFit>(
      `/projects/${encodeURIComponent(projectId)}/beat-grid/fit?revision=${encodeURIComponent(revision)}&bpm=${encodeURIComponent(String(bpm))}`,
      { cache: 'no-store', signal },
    ),
};
