import type {VocalJobResult, VocalResult} from '../adapters/http/client';
import type {Acoustics} from '../domain/project-document';

/** Task details distinguish a missing response from an intentionally absent track. */
export function resolveVocalTaskResults(details:VocalJobResult|undefined, items:VocalResult[]|undefined, sourceAssetId:string|null) {
  if (!details || !items || !sourceAssetId) return null;
  const vocal = details.analysis_id ? items.find(item=>item.id===details.analysis_id) ?? null : null;
  const backing = details.backing_analysis_id ? items.find(item=>item.id===details.backing_analysis_id) ?? null : null;
  if (!details.analysis_id && !details.backing_analysis_id || details.analysis_id && !vocal || details.backing_analysis_id && !backing) return null;
  if ([vocal,backing].some(item=>item && (item.status!=='ready' || item.source_asset_id!==sourceAssetId))) return null;
  return {vocal,backing};
}
export function vocalTaskAdopted(acoustics:Acoustics, results:NonNullable<ReturnType<typeof resolveVocalTaskResults>>) {
  return (!results.vocal || acoustics.analysisId===results.vocal.id) && (!results.backing || acoustics.backingAnalysisId===results.backing.id);
}
