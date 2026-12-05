import {usePreference} from './studio-preferences';
import type { BeatSubdivision } from '../domain/beat-grid';
export const timelineLayers = {
  expanded:'settings.expandedTrack', line:'selection.line', word:'selection.word', ruby:'selection.ruby', romanization:'media.romanization', gap:'media.gaps',
  karaoke:'media.countIn', wave:'media.waveform', beat:'media.beatGrid', pitch:'media.pitchTrack', spectrum:'media.spectrogram', energy:'media.energy', segments:'media.segments', staging:'timeline.staging',
} as const;
export type TimelineLayer = keyof typeof timelineLayers;
export const defaultTimelineVisibility: Record<TimelineLayer,boolean> = {expanded:true,line:true,word:true,ruby:true,romanization:true,gap:true,karaoke:true,wave:true,beat:true,pitch:false,spectrum:false,energy:true,segments:true,staging:true};
export function useTimelineVisibility() {
  const [raw,save]=usePreference('studio:timeline-layers',JSON.stringify(defaultTimelineVisibility));
  const visible:Record<TimelineLayer,boolean>={...defaultTimelineVisibility,...JSON.parse(raw)};
  return [visible,(layer:TimelineLayer,value:boolean)=>save(JSON.stringify({...visible,[layer]:value}))] as const;
}
export const useStagingIgnoredCharacters = () => usePreference('studio:staging-ignored-characters',' ');

export type AutoExpandMode = 'always' | 'follow' | 'off';
export const useTimelineAutoExpand = () => usePreference('studio:timeline-auto-expand', 'follow') as [AutoExpandMode, (mode: AutoExpandMode) => void];
export const useSpectrumHeight = () => usePreference('studio:spectrum-height', 72);

export const useTimelineSwapWheel = () => usePreference('studio:timeline-swap-wheel', false);
export const useTimelineSwapBoundaryDrag = () => usePreference('studio:timeline-swap-boundary-drag', false);

export const useDefaultBeatSubdivision = () =>
  usePreference('studio:timeline-default-beat-subdivision', '1/8') as [BeatSubdivision, (value: BeatSubdivision) => void];

export const DEFAULT_SNAP_TOLERANCE_MS = 40;
export const useTimelineSnapTolerance = () => usePreference('studio:timeline-snap-tolerance-ms', DEFAULT_SNAP_TOLERANCE_MS);

export type TimelineSnapAnchors = { beat: boolean; note: boolean };
export const defaultSnapAnchors: TimelineSnapAnchors = { beat: true, note: false };
export function useTimelineSnapAnchors() {
  const [raw, save] = usePreference('studio:timeline-snap-anchors', JSON.stringify(defaultSnapAnchors));
  const anchors: TimelineSnapAnchors = { ...defaultSnapAnchors, ...JSON.parse(raw) };
  return [anchors, (key: keyof TimelineSnapAnchors, value: boolean) => save(JSON.stringify({ ...anchors, [key]: value }))] as const;
}

export const DEFAULT_TRACK_ORDER = ['wave','energy','segments','karaoke','line','expanded','gap','staging','pitch','spectrum'] as const;
export type TimelineTrack = typeof DEFAULT_TRACK_ORDER[number];
export function useTimelineTrackOrder() {
  const [raw,save]=usePreference('studio:timeline-track-order',JSON.stringify(DEFAULT_TRACK_ORDER));
  const stored = JSON.parse(raw) as TimelineTrack[];
  const order = [...stored.filter(id=>DEFAULT_TRACK_ORDER.includes(id)), ...DEFAULT_TRACK_ORDER.filter(id=>!stored.includes(id))];
  return [order,(value: readonly TimelineTrack[])=>save(JSON.stringify(value))] as const;
}
export const useTimelinePitchView = () => usePreference('studio:timeline-pitch-view','collapsed') as ['collapsed'|'expanded',(value:'collapsed'|'expanded')=>void];
