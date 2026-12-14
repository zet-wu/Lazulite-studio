import {apiJson} from './client';
import type {components} from './generated';
export type ModelDownloadCatalog = components['schemas']['ModelDownloadCatalog'];
export type ModelDownloadGroup = components['schemas']['ModelDownloadGroup'];
export type ModelDownloadTask = components['schemas']['ModelDownloadTask'];
export type ModelDownloadPackage = components['schemas']['ModelDownloadPackage'];
export const activeDownload = (task: ModelDownloadTask) => ['queued','downloading','verifying','extracting','installing'].includes(task.status);
export const modelDownloadsApi = {
  catalog: () => apiJson<ModelDownloadCatalog>('/model-downloads'),
  enqueue: (package_ids: string[]) => apiJson<{items:components['schemas']['ModelDownloadEnqueueItem'][]}>('/model-downloads',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({package_ids}),
  }),
  cancel: (identity:string) => apiJson<ModelDownloadTask>(`/model-downloads/${encodeURIComponent(identity)}/cancel`,{method:'POST'}),
};
