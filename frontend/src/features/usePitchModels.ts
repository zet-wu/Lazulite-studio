import { useQuery } from '@tanstack/react-query';
import { pitchApi, type PitchModels } from '../adapters/http/pitch';
import { usePreference } from '../adapters/studio-preferences';
import { isBrowserRuntime } from '../adapters/runtime';

export function resolvePitchModel(catalog: PitchModels | undefined, preference: string) {
  const ready = catalog?.items.filter(item => item.status === 'ready') ?? [];
  const requested = ['small','medium','large'].includes(preference) ? `GAME-1.0-${preference}` : preference;
  return ready.find(item => item.id === requested) ?? ready.find(item => item.id === catalog?.recommended_model_id) ?? ready[0];
}
export function usePitchModels(enabled = true) {
  const [preference] = usePreference('studio:pitch-model', 'auto');
  const catalog = useQuery({queryKey:['pitch-models'], queryFn:() => pitchApi.models(false), enabled:enabled && !isBrowserRuntime, staleTime:30_000, retry:false});
  return {catalog, preference, model:resolvePitchModel(catalog.data, preference)};
}
