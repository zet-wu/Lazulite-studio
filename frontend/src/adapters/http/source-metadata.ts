import { message, MessageError } from '../../domain/messages';
import { ApiError, apiJson } from './client';
export const SOURCE_METADATA_KEYS = ['title', 'artist', 'album', 'composer', 'lyricist', 'arranger', 'mixer', 'producer'] as const;
export type SourceMetadataKey = (typeof SOURCE_METADATA_KEYS)[number];
export type SongMetadata = { title: string; artist: string; album: string };
export type SongMetadataValues = Record<SourceMetadataKey, string[]>;
export type SourceMetadata = { conditions: SongMetadata; metadata: SongMetadataValues };
export async function readSourceMetadata(projectId: string, assetId: string, signal: AbortSignal, tagsOnly = true): Promise<SourceMetadata> {
  let result: { asset_id?: string; conditions?: Record<string, unknown>; metadata?: Record<string, unknown> };
  try {
    result = await apiJson(`/projects/${encodeURIComponent(projectId)}/source-metadata${tagsOnly ? '?tags_only=true' : ''}`, { signal });
  } catch (error) {
    if (error instanceof ApiError) throw new MessageError(message('search.tagsReadFailed'));
    throw error;
  }
  if (result.asset_id !== assetId) throw new MessageError(message('search.tagsSourceChanged'));
  if (!result.conditions || ['title','artist','album'].some(key => typeof result.conditions![key] !== 'string')) throw new MessageError(message('search.tagsInvalid'));
  if (!result.metadata || SOURCE_METADATA_KEYS.some(key => {
    const value = result.metadata![key];
    return !Array.isArray(value) || value.some(item => typeof item !== 'string');
  })) throw new MessageError(message('search.tagsInvalid'));
  return { conditions: result.conditions as SongMetadata, metadata: result.metadata as SongMetadataValues };
}
