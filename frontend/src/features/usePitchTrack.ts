import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../adapters/http/client';
import { pitchApi, type PitchNote } from '../adapters/http/pitch';
import { isBrowserRuntime } from '../adapters/runtime';

export const EMPTY_NOTES: PitchNote[] = [];

export function usePitchTrack(projectId: string, assetId: string | null, vocalResultId: string | null, enabled = true) {
  const query = useQuery({
    queryKey: ['pitch-track', projectId, assetId, vocalResultId],
    queryFn: async ({ signal }) => {
      try {
        return await pitchApi.getTrack(projectId, assetId!, vocalResultId!, undefined, signal);
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 404 && cause.body.code === 'pitch_not_available') return null;
        throw cause;
      }
    },
    enabled: enabled && !isBrowserRuntime && !!assetId && !!vocalResultId,
    staleTime: 60_000,
    retry: false,
  });
  return { ...query, notes: query.data?.notes ?? EMPTY_NOTES };
}
