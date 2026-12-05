import {TopMenu} from './editor/TopMenu';
import {usePreference} from '../adapters/studio-preferences';
import {useTimelineTrackOrder, useTimelinePitchView, type TimelineTrack} from '../adapters/timeline-preferences';
import {Fragment, type ReactNode} from 'react';
import { useNotice } from '../shared/MessageBar';
import { useTrayEntry } from './FloatingTray';
import {useTimelineSnapAnchors, useTimelineSnapTolerance, useTimelineSwapWheel, useTimelineVisibility, timelineLayers} from '../adapters/timeline-preferences';
import { retainProjectMedia } from '../adapters/http/media-lifetime';
import { isBrowserRuntime } from '../adapters/runtime';
import { audioSampleRate, getAudioObjectUrl } from '../adapters/browser/media';
import { createActiveLineTracker } from '../domain/active-lines';
import { projectTimeline } from '../domain/timeline-projection';
import { selectionLocation } from './editor/selection-targets';
import { locateViewport } from '../domain/timeline-viewport';
import { errorMessage, message } from '../domain/messages';
import { useMessageText } from '../shared/useMessageText';
import { i18n } from '../i18n';
import { useTranslation } from 'react-i18next';
import { preferences } from '../adapters/preferences';
import { useEditorSelection } from './editor/SelectionContext';
import { selectionEnvelope, documentTargets, targetInterval } from './editor/selection-targets';
import { TimelineIndicators, TimelineIndicatorContext, type TimelinePreview } from './TimelineIndicators';
import { Select } from '../shared/Select';
import { useAudioReview } from './AudioReviewContext';
import { createPortal } from 'react-dom';
import { VocalTracks } from './VocalTracks';
import { vocalApi } from '../adapters/http/client';
import type { Acoustics, BeatGrid, VocalSegment } from '../domain/project-document';
import { IconButton } from '../shared/Controls';
import { matchesBinding, shortcutInput, useShortcuts } from './shortcuts';
import { PlaybackSpeed } from './PlaybackSpeed';
import { normalizePlaybackSpeed } from '../domain/playback-speed';
import { playbackSpeedKey, savedPlaybackSpeed } from '../adapters/playback-speed';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  studioApi,
  type Asset,
} from "../adapters/http/client";
import styles from "./media.module.css";
import type { LyricCommand } from '../domain/lyric-commands';
import type { LyricDocument } from '../domain/lyric-document';
import { TimelineContent } from './TimelineContent';
import type { LyricTrackSlots } from './TimelineTracks';
import { TimelineTracks, type TimelinePlaybackFrame } from './TimelineTracks';
import { useCanvasMetrics } from './useCanvasMetrics';
import { SpectrogramCanvas } from './SpectrogramCanvas';
import { BeatGridPopover } from './BeatGridPopover';
import { PitchTrack } from './PitchTrack';
import { usePitchTrack } from './usePitchTrack';
import { visibleBeatLines } from '../domain/beat-grid';
import { pitchNoteSnapAnchors } from '../domain/pitch';
import { panViewport, waveformRequestWindow, zoomViewport, zoomFollowingViewport } from '../domain/timeline-viewport';
import { captureLoop, emptyLoop, loopRange as activeLoopRange, setLoopA, setLoopB, type LoopState } from '../domain/timeline-loop';

const fmt = (s: number) => {
  if (!Number.isFinite(s)) return "--:--.---";
  const ms = Math.max(0, Math.floor(s * 1000));
  return `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
};
const offset = (asset: Asset | null) => (asset?.proxy_offset_ms ?? 0) / 1e3;
type Props = {
  timelineHost?: HTMLDivElement | null;
  acoustics?: Acoustics;
  beatGrid?: BeatGrid;
  editingLocked?: boolean;
  onAcoustics?: (acoustics: Acoustics) => void;
  onBeatGrid?: (beatGrid: BeatGrid | null) => void;
  onPrepareBeatFit?: () => Promise<string | null>;
  onAssign?: (lineId: string, segment: VocalSegment) => void;
  projectId: string;
  selectedLine?: { begin_ms: number | null; end_ms: number | null };
  asset: Asset | null;
  loopRange?: { begin_ms: number; end_ms: number };
  onPosition?: (positionMs: number) => void;
  document?: LyricDocument;
  selectedLineId?: string | null;
  onTimelineCommand?: (command: LyricCommand) => void;
};

export type TransportHandle = {
  getPositionMs: () => number;
  getPlaybackRate: () => number;
  isPlaying: () => boolean;
  seekMs: (timeMs: number) => void;
  play: () => void;
  pause: () => void;
  audition: (beginMs: number, endMs: number) => void;
};

export const MediaTransport = forwardRef<TransportHandle, Props>(function MediaTransport({
  editingLocked, timelineHost, acoustics, beatGrid, onAcoustics, onBeatGrid, onPrepareBeatFit, onAssign,
  projectId,
  selectedLine,
  asset,
  loopRange: lyricLoopRange,
  onPosition,
  document,
  selectedLineId,
  onTimelineCommand,
}: Props, ref) {
  useTranslation();
  const ui=useAudioReview();
  const sharedSelection = useEditorSelection();
  const hasBackingTrack=!!acoustics && (!!acoustics.backingAnalysisId || acoustics.backingSegments.length>0);
  const acousticSegments = ui?.acousticTrack === 'backing' && hasBackingTrack ? acoustics.backingSegments : acoustics?.segments;
  useEffect(() => {
    if (sharedSelection?.effective?.kind !== 'segments') return;
    const ids = sharedSelection.selectedSegments.filter(id => acousticSegments?.some(segment => segment.id === id));
    if (ids.length !== sharedSelection.selectedSegments.length) sharedSelection.setSelectedSegments(ids);
  }, [acousticSegments, sharedSelection?.effective]);
  const selectedSegments = acousticSegments?.filter(segment => sharedSelection?.selectedSegments.includes(segment.id)) ?? [];
  const lyricEnvelope = document && sharedSelection ? selectionEnvelope(document, sharedSelection.selection, asset?.duration_ms ?? 0) : { range: lyricLoopRange, reason: '' };
  const loopRange = sharedSelection?.effective?.kind === 'segments' ? (selectedSegments.length ? { begin_ms: Math.min(...selectedSegments.map(segment => segment.beginMs)), end_ms: Math.max(...selectedSegments.map(segment => segment.endMs)) } : undefined) : lyricEnvelope.range;
  const plotsRef=useRef<HTMLDivElement>(null);
  const [plotsElement, setPlotsElement] = useState<HTMLDivElement | null>(null);
  const setPlotsRef = useCallback((node: HTMLDivElement | null) => {
    plotsRef.current = node;
    setPlotsElement(node);
  }, []);
  const keys = useShortcuts();
  const queryClient = useQueryClient();
  const audioAvailable = !!asset && (!isBrowserRuntime || !!getAudioObjectUrl(projectId, asset.id));
  const results = useQuery({ queryKey:['vocals',projectId], queryFn:()=>vocalApi.list(projectId), enabled:!!asset && !isBrowserRuntime });
  useEffect(()=>{if(timelineHost&&asset)void queryClient.invalidateQueries({queryKey:['vocals',projectId]});},[timelineHost,asset,projectId,queryClient]);
  const sourceResults = results.data?.items.filter(r=>r.source_asset_id===asset?.id && r.audio_state!=='missing') ?? [];
  const vocalId = (acoustics ? sourceResults.find(r=>r.id===acoustics.analysisId) : sourceResults.find(r=>r.status==='ready' && r.track_role !== 'backing'))?.id ?? null;
  const backingId = sourceResults.find(r=>r.id===acoustics?.backingAnalysisId)?.id ?? null;
  const canSelectBacking = !!backingId || hasBackingTrack;
  const [playbackChoice,setPlaybackChoice] = useState<'original'|'vocal'|'backing'>('original');
  const [graphicChoice,setGraphicChoice] = useState<'original'|'vocal'|'backing'>('vocal');
  const [playbackVocal,setPlaybackVocal] = useState<string|null>(null);
  const graphicVocal = graphicChoice === 'backing' ? backingId : graphicChoice === 'vocal' ? vocalId : null;
  const graphicSelection = graphicChoice === 'backing' && canSelectBacking ? 'backing' : graphicChoice === 'vocal' && vocalId ? 'vocal' : 'original';
  const graphicResult = graphicVocal ? sourceResults.find(result => result.id === graphicVocal) : undefined;
  useEffect(() => {
    if (!ui) return;
    const nextTrack = graphicSelection === 'backing' ? 'backing' : 'vocal';
    if (ui.acousticTrack !== nextTrack) {
      ui.setSelected([]);
      ui.setAdding(false);
      ui.setAcousticTrack(nextTrack);
    }
  }, [graphicSelection, ui]);
  const switching = useRef<{position:number;playing:boolean} | null>(null);
  const [loadingSource,setLoadingSource] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const raf = useRef<number | undefined>(undefined);
  const stopFrameLoop = useCallback(() => {
    if (raf.current !== undefined) {
      cancelAnimationFrame(raf.current);
      raf.current = undefined;
    }
  }, []);
  useEffect(()=>{
    const next = playbackChoice === 'backing' ? backingId : playbackChoice === 'vocal' ? vocalId : null;
    if(next===playbackVocal) return;
    const el=audio.current;
    switching.current={position:el?.currentTime??0,playing:!!el&&!el.paused};
    stopFrameLoop();
    el?.pause();setLoadingSource(true);setPlaybackVocal(next);
  },[playbackChoice,vocalId,backingId,playbackVocal,stopFrameLoop]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [timelineError, setTimelineError] = useNotice();
  useTrayEntry('timeline-error', timelineError ? {kind:'notice',notice:timelineError} : null);
  const [timelinePreview, publishTimelinePreview] = useState<TimelinePreview>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  const moveAnimation = useRef<number | null>(null);
  const panDrag = useRef<{ x: number; startMs: number; left: number; width: number; pointerId: number; started: boolean; seek: boolean; element: HTMLElement } | null>(null);
  const loopDrag = useRef<{ side: 'a' | 'b'; original: LoopState; left: number; width: number; pointerId: number } | null>(null);
  const layoutStart = useRef(0);
  const positionRef = useRef(0);
  const auditionEnd = useRef<number | null>(null);
  const [duration, setDuration] = useState(
    asset?.duration_ms ? asset.duration_ms / 1e3 : 0,
  );
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(savedPlaybackSpeed);
  const changeRate = useCallback((value: number) => {
    const next = normalizePlaybackSpeed(value);
    setRate(next); preferences.setItem(playbackSpeedKey, String(next));
    if (audio.current) { audio.current.preservesPitch = true; audio.current.playbackRate = next; }
  }, []);
  const [start, setStart] = useState(0);
  const [span, setSpan] = useState(0);

  const [loop, setLoop] = useState<LoopState>(emptyLoop);
  const [error, setError] = useMessageText("");
  useEffect(() => isBrowserRuntime ? undefined : retainProjectMedia(projectId, cause => setError(errorMessage(cause))), [projectId, setError]);
  const [snap, setSnap] = useState(true);
  const [snapToleranceMs] = useTimelineSnapTolerance();
  const [snapAnchors] = useTimelineSnapAnchors();
  const [bottomExpanded, setExpanded] = useState(true);
  const expanded = !!timelineHost || bottomExpanded;
  const [swapWheel] = useTimelineSwapWheel();
  const [visible, setVisible] = useTimelineVisibility();
  const [layerMenu,setLayerMenu] = useState<string|null>(null);
  const [trackOrder] = useTimelineTrackOrder();
  const [theme] = usePreference('lazulite-editor-theme','light');
  const [pitchView] = useTimelinePitchView();
  const { width, height, ratio, node: measuredCanvas, observe: observeCanvas } = useCanvasMetrics(canvas, expanded);
  const [follow, setFollowState] = useState(false);
  const viewportRef = useRef({ start, span, duration, follow });
  const setFollow = (value: boolean) => { if (!value) setStart(viewportRef.current.start); setFollowState(value); };
  const committedViewport = useRef({start,span});
  if (committedViewport.current.start !== start || committedViewport.current.span !== span) viewportRef.current.start = start;
  committedViewport.current = {start,span};
  layoutStart.current = start;
  Object.assign(viewportRef.current, {span,duration,follow});
  useEffect(() => () => { if (moveAnimation.current !== null) cancelAnimationFrame(moveAnimation.current); }, []);
  const startMs = Math.round(start * 1e3);
  const end = Math.min(duration, start + span);
  const endMs = Math.round(end * 1e3);
  const durationMs = Math.round(duration * 1e3);
  const paddingMs = follow ? Math.round(span * 250) : 0;
  const drawStartMs = startMs - paddingMs, drawEndMs = endMs + paddingMs;
  const requestWindow = waveformRequestWindow({ startMs: Math.max(0,drawStartMs), spanMs: drawEndMs - Math.max(0,drawStartMs) }, durationMs);
  const level = Math.max(
    0,
    Math.min(
      15,
      Math.ceil(Math.log2((Math.max(1, span) * 100) / Math.max(1, width))),
    ),
  );
  const waveform = useQuery({
    queryKey: ["waveform", projectId, asset?.id, graphicVocal, requestWindow.startMs, requestWindow.endMs, level],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      studioApi.getWaveform(projectId, requestWindow.startMs, requestWindow.endMs, level, signal, graphicVocal),
    enabled: audioAvailable && expanded && span > 0 && end > start,
    staleTime: Infinity, gcTime: 0, retry: false,
    placeholderData: (data, query) => query?.queryKey[1] === projectId && query.queryKey[2] === asset?.id && query.queryKey[3] === graphicVocal && query.queryKey[6] === level ? data : undefined,
  });
  const validLine =
    selectedLine?.begin_ms != null &&
    selectedLine.end_ms != null &&
    selectedLine.begin_ms >= 0 &&
    selectedLine.end_ms > selectedLine.begin_ms &&
    selectedLine.end_ms <= durationMs;
  const validUnit = Boolean(
    loopRange &&
      Number.isSafeInteger(loopRange.begin_ms) &&
      Number.isSafeInteger(loopRange.end_ms) &&
      loopRange.begin_ms >= 0 &&
      loopRange.begin_ms < loopRange.end_ms &&
      loopRange.end_ms <= durationMs,
  );
  const projectedDocument = useMemo(() => document ? projectTimeline(document, durationMs) : undefined, [document, durationMs]);
  const documentAnchors = useMemo(() => document ? documentTargets(document).flatMap(target => { const value = targetInterval(document, target); return value ? [value.beginMs, value.endMs].filter((time): time is number => time !== null) : []; }) : [], [document]);
  const segmentAnchors = useMemo(() => acousticSegments?.flatMap(segment => [segment.beginMs, segment.endMs]) ?? [], [acousticSegments]);
  const pitchVocalId = graphicSelection === 'backing' ? backingId : (vocalId ?? backingId);
  const pitchVocalLabel = pitchVocalId && pitchVocalId === backingId ? t('media.backing') : pitchVocalId ? t('media.vocals') : undefined;
  const pitchTrack = usePitchTrack(projectId, asset?.id ?? null, pitchVocalId, visible.pitch);
  const pitchNotes = pitchTrack.notes;
  const noteAnchors = useMemo(() => visible.pitch ? pitchNoteSnapAnchors(pitchNotes, startMs, endMs, snapAnchors.note) : [], [visible.pitch, pitchNotes, startMs, endMs, snapAnchors.note]);
  const combinedDocumentAnchors = useMemo(() => noteAnchors.length ? [...documentAnchors, ...noteAnchors] : documentAnchors, [documentAnchors, noteAnchors]);
  const combinedSegmentAnchors = useMemo(() => noteAnchors.length ? [...segmentAnchors, ...noteAnchors] : segmentAnchors, [segmentAnchors, noteAnchors]);
  const location = sharedSelection?.effective?.kind === 'segments'
    ? (selectedSegments.length ? {beginMs:Math.min(...selectedSegments.map(s=>s.beginMs)),endMs:Math.max(...selectedSegments.map(s=>s.endMs))} : null)
    : projectedDocument && sharedSelection?.effective ? selectionLocation(projectedDocument,sharedSelection.selection,durationMs) : null;
  const locate = (beginMs:number,endMs:number) => {
    const next=locateViewport({startMs,spanMs:Math.round(span*1000)},durationMs,beginMs,endMs);
    if(moveAnimation.current!==null){cancelAnimationFrame(moveAnimation.current);moveAnimation.current=null;}
    setFollow(false);setStart(next.startMs/1000);setSpan(next.spanMs/1000);
  };
  const activeLoop = useCallback(() => {
    const range = activeLoopRange(loop, durationMs);
    return range ? [range[0] / 1e3, range[1] / 1e3] as const : null;
  }, [durationMs, loop]);
  const readPosition = useCallback(
    () =>
      audio.current
        ? audio.current.currentTime + offset(asset)
        : positionRef.current,
    [asset],
  );
  const projectHead = useCallback((current: number) => {
    const { start, span } = viewportRef.current;
    plotsRef.current?.setAttribute('data-view-start', String(start * 1000));
    plotsRef.current?.style.setProperty('--timeline-shift', `${span ? (layoutStart.current - start) / span * 100 : 0}%`);
    plotsRef.current?.style.setProperty('--playhead-left', `${span ? (current - start) / span * 100 : 0}%`);
    plotsRef.current?.style.setProperty('--playhead-display', current >= start && current <= start + span ? 'block' : 'none');
  }, []);
  useLayoutEffect(() => { projectHead(readPosition()); }, [start, span, expanded, timelineHost, readPosition, projectHead]);
  const onPositionRef = useRef(onPosition);
  onPositionRef.current = onPosition;
  const timelinePlaybackFrame = useRef<TimelinePlaybackFrame>({ positionMs: 0, update: null });
  const updateDom = useCallback(
    (raw: number) => {
      const { duration: mediaDuration } = viewportRef.current;
      const current = Math.max(0, Math.min(mediaDuration || raw, raw));
      positionRef.current = current;
      timelinePlaybackFrame.current.positionMs = Math.round(current * 1_000);
      timelinePlaybackFrame.current.update?.(timelinePlaybackFrame.current.positionMs);
      if (clock.current)
        clock.current.textContent = `${fmt(current)} / ${fmt(mediaDuration)}`;
      slider.current?.setAttribute("aria-valuenow", String(current));
      projectHead(current);
      onPositionRef.current?.(Math.round(current * 1_000));
    },
    [projectHead],
  );
  const seekTo = useCallback(
    (raw: number) => {
      if (!audio.current || !asset || !duration) return;
      auditionEnd.current = null;
      const current = Math.max(0, Math.min(duration, raw));
      audio.current.currentTime = Math.max(0, current - offset(asset));
      updateDom(current);
      setPosition(current);
    },
    [asset, duration, updateDom],
  );
  const play = useCallback(() => {
    if (!audio.current || !asset) return;
    setError("");
    if (audio.current.paused)
      void audio.current.play().catch(() => { setPlaying(false); setError(message('media.playFailed')); });
    else audio.current.pause();
  }, [asset]);
  useImperativeHandle(ref, () => ({
    getPositionMs: () => Math.round(readPosition() * 1_000),
    getPlaybackRate: () => audio.current?.playbackRate ?? rate,
    isPlaying: () => Boolean(audio.current && !audio.current.paused),
    seekMs: (timeMs) => { auditionEnd.current = null; seekTo(timeMs / 1_000); },
    play: () => { if (audio.current?.paused) play(); },
    pause: () => audio.current?.pause(),
    audition: (beginMs, endMs) => {
      if (!asset || endMs <= beginMs) return;
      seekTo(beginMs / 1_000);
      auditionEnd.current = endMs / 1_000;
      if (audio.current?.paused) play();
    },
  }), [asset, play, seekTo, readPosition, rate]);

  const activeLoopRef = useRef(activeLoop);
  activeLoopRef.current = activeLoop;
  const assetRef = useRef(asset);
  assetRef.current = asset;
  const readPositionRef = useRef(readPosition);
  readPositionRef.current = readPosition;
  const activeLineTracker = useMemo(() => createActiveLineTracker(document?.lines ?? []), [document?.lines]);
  const trackerRef = useRef(activeLineTracker);
  trackerRef.current = activeLineTracker;
  const lastActiveLines = useRef('');

  const startFrameLoop = useCallback(() => {
    stopFrameLoop();
    const el = audio.current;
    if (!el || el.paused) return;
    lastActiveLines.current = trackerRef.current.key(Math.round(readPositionRef.current() * 1_000));
    const frame = () => {
      raf.current = undefined;
      const current = readPositionRef.current();
      const view = viewportRef.current;
      if (view.follow && view.span < view.duration) {
        view.start = Math.max(0, Math.min(view.duration - view.span, current - view.span * 0.35));
        if (Math.abs(view.start - layoutStart.current) > view.span * 0.125) setStart(view.start);
      }
      updateDom(current);
      const nextActive = trackerRef.current.key(Math.round(current * 1_000));
      if (nextActive !== lastActiveLines.current) {
        lastActiveLines.current = nextActive;
        setPosition(current);
      }
      if (auditionEnd.current !== null && current >= auditionEnd.current) {
        auditionEnd.current = null;
        el.pause();
        return;
      }
      const range = auditionEnd.current === null ? activeLoopRef.current() : null;
      if (range && current >= range[1]) {
        el.currentTime = Math.max(0, range[0] - offset(assetRef.current));
        updateDom(range[0]);
      }
      if (!el.paused) raf.current = requestAnimationFrame(frame);
    };
    raf.current = requestAnimationFrame(frame);
  }, [stopFrameLoop, updateDom]);

  useEffect(() => {
    stopFrameLoop();
    const d = asset?.duration_ms ? asset.duration_ms / 1e3 : 0;
    setDuration(d);
    setSpan(d);
    setStart(0);
    setPosition(0);
    positionRef.current = 0;
    timelinePlaybackFrame.current.positionMs = 0;
    timelinePlaybackFrame.current.update?.(0);
    setLoop(emptyLoop());
    setPlaying(false);
  }, [asset?.id, asset?.duration_ms, stopFrameLoop]);
  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const sync = () => updateDom(readPosition());
    const metadata = () => {
      setError('');
      if (!asset?.duration_ms && Number.isFinite(el.duration))
        setDuration(el.duration);
      if (!asset?.duration_ms && Number.isFinite(el.duration))
        setSpan(el.duration);
    };
    const ended = () => {
      stopFrameLoop();
      if (auditionEnd.current !== null) { auditionEnd.current = null; setPlaying(false); return; }
      const range = activeLoopRef.current();
      if (!range) { setPlaying(false); return; }
      el.currentTime = Math.max(0, range[0] - offset(asset));
      updateDom(range[0]);
      void el.play().catch(() => { setPlaying(false); setError(message('media.playFailed')); });
    };
    const onError = () => {
      stopFrameLoop();
      switching.current = null;
      setLoadingSource(false);
      setPlaying(false);
      setError(message('media.sourceFailed'));
    };
    const onPlay = () => {
      setPlaying(true);
      sync();
      startFrameLoop();
    };
    const onPlaying = () => {
      setPlaying(true);
      startFrameLoop();
    };
    const syncFinalPosition = () => { const current = readPosition(); updateDom(current); setPosition(current); };
    const onPause = () => {
      stopFrameLoop();
      setPlaying(false);
      syncFinalPosition();
    };
    el.addEventListener("loadedmetadata", metadata);
    el.addEventListener("timeupdate", sync);
    el.addEventListener("play", onPlay);
    el.addEventListener("playing", onPlaying);
    el.addEventListener("pause", onPause);
    el.addEventListener("seeked", syncFinalPosition);
    el.addEventListener("error", onError);
    el.addEventListener("ended", ended);
    sync();
    if (!el.paused) startFrameLoop();
    return () => {
      stopFrameLoop();
      el.removeEventListener("loadedmetadata", metadata);
      el.removeEventListener("timeupdate", sync);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("playing", onPlaying);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("seeked", syncFinalPosition);
      el.removeEventListener("error", onError);
      el.removeEventListener("ended", ended);
    };
  }, [asset, readPosition, startFrameLoop, stopFrameLoop, updateDom]);

  useEffect(() => {
    if (loopDrag.current) return;
    const range = activeLoop();
    if (!range || !audio.current) return;
    const current = readPosition();
    if (current < range[0] || current >= range[1]) seekTo(range[0]);
  }, [activeLoop, readPosition, seekTo]);

  useEffect(() => {
    if (audio.current) { audio.current.preservesPitch = true; audio.current.playbackRate = rate; }
  }, [rate, asset?.id, projectId]);
  // Repaint with the shared content origin in the same commit, before the next paint.
  useLayoutEffect(() => {
    const c = canvas.current;
    if (!c || !expanded || !(visible.wave || ui?.adding) || width <= 0 || height <= 0) return;
    const scale = ratio;
    const pixelWidth = Math.max(1, Math.round(width * scale));
    const pixelHeight = Math.max(1, Math.round(height * scale));
    if (c.width !== pixelWidth) c.width = pixelWidth;
    if (c.height !== pixelHeight) c.height = pixelHeight;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const d = waveform.data;
    if (!d || endMs <= startMs) return;
    ctx.strokeStyle = getComputedStyle(c).getPropertyValue('--acoustic-stroke').trim();
    const view = drawEndMs - drawStartMs;
    ctx.beginPath();
    d.maximum.forEach((max, i) => {
      if (d.start_ms + (i + 1) * d.bucket_ms < drawStartMs || d.start_ms + i * d.bucket_ms > drawEndMs) return;
      const min = d.minimum[i] ?? max;
      const x =
        ((d.start_ms + i * d.bucket_ms - drawStartMs) / view) * width +
        Math.max(1, (d.bucket_ms / view) * width) / 2;
      ctx.moveTo(x, ((1 - max) * height) / 2);
      ctx.lineTo(x, ((1 - min) * height) / 2);
    });
    ctx.stroke();
  }, [drawEndMs, drawStartMs, waveform.data, width, height, ratio, measuredCanvas, expanded, theme, visible.wave, ui?.adding, timelineHost]);
  const zoomAt = (factor: number, fraction: number) => {
    if (moveAnimation.current !== null) { cancelAnimationFrame(moveAnimation.current); moveAnimation.current = null; }
    const view = viewportRef.current;
    const current = {startMs: Math.round(view.start * 1e3), spanMs: Math.round(view.span * 1e3)};
    const next = view.follow
      ? zoomFollowingViewport(current, Math.round(view.duration * 1e3), factor, readPosition() * 1e3)
      : zoomViewport(current, Math.round(view.duration * 1e3), factor, fraction);
    if (next.startMs === current.startMs && next.spanMs === current.spanMs) return false;
    viewportRef.current = {...view, start: next.startMs / 1e3, span: next.spanMs / 1e3};
    setStart(next.startMs / 1e3);
    setSpan(next.spanMs / 1e3);
    return true;
  };
  const move = (direction: number) => {
    if (moveAnimation.current !== null) cancelAnimationFrame(moveAnimation.current);
    setFollow(false);
    const from = startMs;
    const to = panViewport({ startMs, spanMs: Math.round(span * 1e3) }, durationMs, direction * Math.max(20, Math.round(span * 100))).startMs;
    const began = performance.now();
    const frame = (now: number) => {
      const fraction = Math.min(1, (now - began) / 180);
      const eased = 1 - (1 - fraction) ** 3;
      setStart((from + (to - from) * eased) / 1e3);
      moveAnimation.current = fraction < 1 ? requestAnimationFrame(frame) : null;
    };
    moveAnimation.current = requestAnimationFrame(frame);
  };
  const wheelStateRef = useRef({ asset, adding: Boolean(ui?.adding), swapWheel, span, durationMs, setFollow, zoomAt });
  wheelStateRef.current = { asset, adding: Boolean(ui?.adding), swapWheel, span, durationMs, setFollow, zoomAt };
  useEffect(()=>{
    const node=plotsElement;if(!node)return;
    const wheel=(event:globalThis.WheelEvent)=>{
      const state=wheelStateRef.current;
      if(!state.asset||event.ctrlKey||event.metaKey||state.adding)return;
      const target=event.target as Element;
      const plot=target.closest<HTMLElement>('[data-wheel-zoom]');
      if(!plot||target.closest('input,select,textarea,[role="combobox"],[role="menu"],[role="listbox"]'))return;
      const rect=plot.getBoundingClientRect();
      if(rect.width<=0||rect.height<=0)return;
      event.preventDefault();
      const lineHeight=parseFloat(getComputedStyle(plot).lineHeight)||16;
      const delta=(event.deltaY||event.deltaX)*(event.deltaMode===1?lineHeight:event.deltaMode===2?node.clientHeight:1);
      if(event.shiftKey !== state.swapWheel) {
        if(moveAnimation.current !== null) { cancelAnimationFrame(moveAnimation.current); moveAnimation.current=null; }
        state.setFollow(false);
        setStart(current=>panViewport({startMs:current*1e3,spanMs:Math.round(state.span*1e3)},state.durationMs,delta/rect.width*state.span*1e3).startMs/1e3);
      } else state.zoomAt(Math.exp(delta*.001),(event.clientX-rect.left)/rect.width);
    };
    node.addEventListener('wheel',wheel,{passive:false});
    return()=>node.removeEventListener('wheel',wheel);
  },[plotsElement]);
  const beginPan = (event: PointerEvent<HTMLElement>, plot: HTMLElement, seek: boolean) => {
    if (event.defaultPrevented || ui?.adding || !asset || event.button !== 0 || (event.target as Element).closest('[data-timeline-text], [data-loop-handle], button, input, textarea, select, [contenteditable="true"]')) return;
    if (moveAnimation.current !== null) { cancelAnimationFrame(moveAnimation.current); moveAnimation.current = null; }
    const rect = plot.getBoundingClientRect();
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    plot.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    panDrag.current = { x: event.clientX, startMs: viewportRef.current.start * 1000, left: rect.left, width: rect.width, pointerId: event.pointerId, started: false, seek, element: event.currentTarget };
  };
  const movePan = (event: PointerEvent<HTMLElement>) => {
    const current = panDrag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (!current.started) {
      if (Math.abs(event.clientX - current.x) < 4) return;
      current.started = true;
      setFollow(false);
    }
    event.preventDefault();
    const next = panViewport({ startMs: current.startMs, spanMs: Math.round(span * 1e3) }, durationMs, -(event.clientX - current.x) / current.width * span * 1e3);
    setStart(next.startMs / 1e3);
  };
  const endPan = (event: PointerEvent<HTMLElement>) => {
    const current = panDrag.current;
    panDrag.current = null;
    if (!current || current.pointerId !== event.pointerId) return;
    if (!current.started && current.seek) { setFollow(false); seekTo(current.startMs / 1e3 + (event.clientX - current.left) / current.width * span); }
    if (current.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
  };
  const cancelPan = () => {
    const current = panDrag.current;
    if (!current) return;
    panDrag.current = null;
    setStart(current.startMs / 1e3);
    if (current.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
  };
  const beginLoopDrag = (event: PointerEvent<HTMLSpanElement>, side: 'a' | 'b') => {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    const rect = slider.current!.getBoundingClientRect();
    loopDrag.current = { side, original: loop, left: rect.left, width: rect.width, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveLoopDrag = (event: PointerEvent<HTMLSpanElement>) => {
    const current = loopDrag.current;
    if (!current || current.pointerId !== event.pointerId || loop.aMs === null || loop.bMs === null) return;
    event.preventDefault(); event.stopPropagation();
    const value = Math.round(viewportRef.current.start * 1000 + (event.clientX - current.left) / current.width * span * 1e3);
    setLoop((state) => current.side === 'a'
      ? { ...state, aMs: Math.max(0, Math.min(state.bMs! - 1, value)) }
      : { ...state, bMs: Math.min(durationMs, Math.max(state.aMs! + 1, value)) });
  };
  const endLoopDrag = (event: PointerEvent<HTMLSpanElement>, cancel = false) => {
    const current = loopDrag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.preventDefault(); event.stopPropagation();
    if (cancel) setLoop(current.original);
    loopDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const keyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && (panDrag.current || loopDrag.current)) {
      cancelPan();
      if (loopDrag.current) setLoop(loopDrag.current.original);
      panDrag.current = null; loopDrag.current = null;
      e.preventDefault(); return;
    }
    if (
      !asset || e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      e.repeat ||
      shortcutInput(e.target, e.code)
    )
      return;
    const action = (['seekStart', 'seekEnd', 'seekBack', 'seekForward'] as const).find(action => matchesBinding(e.nativeEvent, keys[action]));
    if (action) {
      e.preventDefault();
      seekTo(action === 'seekStart' ? 0 : action === 'seekEnd' ? duration : readPosition() + (action === 'seekForward' ? 1 : -1));
    }
  };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if(asset && !e.defaultPrevented && !e.isComposing && !e.repeat && !shortcutInput(e.target,e.code)) {
        if(matchesBinding(e,keys.slower)||matchesBinding(e,keys.faster)) {
          e.preventDefault();changeRate(rate+(matchesBinding(e,keys.faster)?0.1:-0.1));
        }
      }
      if (e.key === 'Escape' && (panDrag.current || loopDrag.current)) {
        cancelPan();
        if (loopDrag.current) setLoop(loopDrag.current.original);
        panDrag.current = null; loopDrag.current = null;
        e.preventDefault(); return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asset, play, keys, rate, changeRate]);
  const disabled = !audioAvailable;
  const retryMedia = () => {
    audio.current?.load();
    play();
  };
  const bandA = loop.aMs === null ? null : loop.aMs / 1e3;
  const bandB = loop.bMs === null ? null : loop.bMs / 1e3;

  const beatLines = useMemo(() => {
    if (!visible.beat || !beatGrid || endMs <= startMs || width <= 0) return [];
    return visibleBeatLines(beatGrid,Math.max(0,drawStartMs),drawEndMs,width/(endMs-startMs));
  }, [visible.beat, beatGrid, startMs, endMs, drawStartMs, drawEndMs, width]);
  const maxTicks = Math.max(2, Math.floor(width / 82));
  const tickStep = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((value) => span / value <= maxTicks) ?? 600;
  const ticks = span > 0 ? Array.from({ length: Math.min(Math.ceil((maxTicks + 1)*(paddingMs?1.5:1)), Math.max(0, Math.floor(Math.min(duration,drawEndMs/1000) / tickStep) - Math.ceil(Math.max(0,drawStartMs/1000) / tickStep) + 1)) }, (_, index) => (Math.ceil(Math.max(0,drawStartMs/1000) / tickStep) + index) * tickStep) : [];
  const viewportTools = (<>
        <button data-role="secondary"
          disabled={disabled}
          onClick={() => { setFollow(false); setStart(0); setSpan(duration); }}
        >
          {t('media.fullTrack')}</button>
        <IconButton data-role="secondary" disabled={disabled} icon="back" label={t('media.previousWindow')} onClick={() => move(-1)}/>
        <IconButton data-role="secondary" disabled={disabled} icon="chevron" label={t('media.nextWindow')} onClick={() => move(1)}/>
        <IconButton data-role="secondary" disabled={disabled} icon="add" label={t('media.zoomIn')} onClick={() => zoomAt(0.5, viewportRef.current.span ? (readPosition() - viewportRef.current.start) / viewportRef.current.span : 0.5)}/>
        <IconButton data-role="secondary" disabled={disabled} icon="minus" label={t('media.zoomOut')} onClick={() => zoomAt(2, viewportRef.current.span ? (readPosition() - viewportRef.current.start) / viewportRef.current.span : 0.5)}/>
        <span className={styles.viewportRange}>{t('media.viewport')}{fmt(start)} – {fmt(end)}</span>
        <TopMenu id="timeline-layers" title={t('media.layers')} className={styles.layerMenu} activeMenuId={layerMenu} onMenuChange={setLayerMenu}>
          <div className={styles.layerChoices}>
            {[...trackOrder.filter(key=>timelineHost || key!=='energy' && key!=='segments').flatMap(key=>key==='expanded'?[key,'word','ruby','romanization'] as const:[key]), 'beat' as const].map(key=><label key={key}><input type="checkbox" checked={visible[key]} onChange={event=>setVisible(key,event.target.checked)}/>{t(timelineLayers[key])}</label>)}
          </div>
        </TopMenu>
</>);
  const rulerPlot = (<div data-wheel-zoom className={styles.ruler} aria-label={t('media.ruler')} data-timeline-pan="seek" tabIndex={-1}><TimelineIndicators /><TimelineContent>{ticks.map((time) => <span data-timeline-text data-tick-ms={Math.round(time * 1e3)} key={time} style={{ left: `${(time - start) / span * 100}%` }}>{fmt(time)}</span>)}</TimelineContent></div>);
  const wavePlot = (
      <div className={styles.waveRow} data-acoustic-track data-vocal-focus tabIndex={-1}>
        <div className={styles.sourceLabel}><Select aria-label={t('media.graphicSource')} title={t('media.graphicSource')} value={graphicSelection} onChange={e=>setGraphicChoice(e.target.value as 'original'|'vocal'|'backing')}><option value="original">{t('media.original')}</option>{vocalId && <option value="vocal">{t('media.vocals')}</option>}{canSelectBacking && <option value="backing">{t('media.backing')}</option>}</Select></div>
      <div
        data-wheel-zoom ref={slider}
        className={styles.waveWrap}
        style={visible.wave || ui?.adding ? undefined : { height: 0, overflow: 'hidden', border: 0, minHeight: 0 }}
        data-timeline-pan="seek"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={t('media.waveformProgress')}
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={position}
      >
        <TimelineContent><canvas
          style={paddingMs ? {width:"150%", marginLeft:"-25%"} : undefined}
          ref={observeCanvas}
          className={styles.wave}
        />
        </TimelineContent><TimelineIndicators playback />
        <TimelineContent>
        {bandA != null && bandB != null && bandB > bandA && bandB >= start && bandA <= end && (
          <span
            className={styles.band}
            style={{
              left: `${Math.max(0, ((bandA - start) / span) * 100)}%`,
              width: `${Math.max(0, Math.min(100, ((bandB - start) / span) * 100) - Math.max(0, ((bandA - start) / span) * 100))}%`,
            }}
          />
        )}
        {bandA != null && bandB != null && (bandA >= start && bandA <= end || loopDrag.current?.side === 'a') && <span data-loop-handle="a" className={styles.loopHandle} role="slider" tabIndex={0} aria-label={t('media.loopA')} aria-valuemin={0} aria-valuemax={bandB} aria-valuenow={bandA}
          style={{ left: `${Math.max(0, Math.min(100, ((bandA - start) / span) * 100))}%` }} onPointerDown={(event) => beginLoopDrag(event, 'a')} onPointerMove={moveLoopDrag} onPointerUp={endLoopDrag} onPointerCancel={(event) => endLoopDrag(event, true)} />}
        {bandA != null && bandB != null && (bandB >= start && bandB <= end || loopDrag.current?.side === 'b') && <span data-loop-handle="b" className={styles.loopHandle} role="slider" tabIndex={0} aria-label={t('media.loopB')} aria-valuemin={bandA} aria-valuemax={duration} aria-valuenow={bandB}
          style={{ left: `${Math.max(0, Math.min(100, ((bandB - start) / span) * 100))}%` }} onPointerDown={(event) => beginLoopDrag(event, 'b')} onPointerMove={moveLoopDrag} onPointerUp={endLoopDrag} onPointerCancel={(event) => endLoopDrag(event, true)} />}
      </TimelineContent></div></div>
  );
  const renderAll = (lyricTracks: Partial<LyricTrackSlots>, vocalTracks: Partial<Record<'energy'|'segments',ReactNode>>) => {
    const tracks: Record<TimelineTrack,ReactNode> = {wave:wavePlot, energy:vocalTracks.energy, segments:vocalTracks.segments, karaoke:lyricTracks.karaoke, line:lyricTracks.line, expanded:lyricTracks.expanded, gap:lyricTracks.gap, staging:lyricTracks.staging, pitch:(visible.pitch && <PitchTrack assetId={asset?.id ?? null} vocalResultId={pitchVocalId} vocalLabel={pitchVocalLabel} startMs={startMs} endMs={endMs} track={pitchTrack} view={pitchView} />), spectrum:(visible.spectrum && asset && audioAvailable && <SpectrogramCanvas pcmRate={graphicVocal ? (graphicResult?.sample_rate ?? 48000) : isBrowserRuntime ? audioSampleRate(projectId) : 48000} vocal={graphicVocal} assetIdentity={`${asset.id}:${asset.asset_hash}:${graphicVocal}`} projectId={projectId} startMs={startMs} endMs={endMs} durationMs={durationMs} />)};
    return <>
      {rulerPlot}
      {trackOrder.map(id=><Fragment key={id}>{tracks[id]}</Fragment>)}
      <div className={styles.referenceOverlay} aria-hidden="true"><TimelineContent>{beatLines.map((line,index)=><span key={index} className={line.major?styles.beatLine:styles.beatSubLine} style={{left:`${(line.timeMs-startMs)/(endMs-startMs)*100}%`}} />)}</TimelineContent><span data-playhead className={styles.playhead}/></div>
    </>;
  };
  const renderLyrics = (vocalTracks: Partial<Record<'energy'|'segments',ReactNode>> = {}) => document && onTimelineCommand ? (<TimelineTracks playbackFrame={timelinePlaybackFrame} follow={follow} locked={editingLocked} durationMs={asset?.source_duration_ms ?? null} document={document} selectedLineId={selectedLineId ?? null} startMs={startMs} endMs={endMs} positionMs={Math.round(position * 1e3)} beatGrid={beatGrid} snapBeat={snapAnchors.beat} snapToleranceMs={snapToleranceMs} snap={snap}
            visible={visible} externalAnchors={combinedSegmentAnchors}
            apply={onTimelineCommand} onLocate={locate} onPan={(nextStartMs) => { setFollow(false); setStart(panViewport({ startMs: 0, spanMs: Math.round(span * 1e3) }, durationMs, nextStartMs).startMs / 1e3); }} onError={setTimelineError} renderTracks={tracks=>renderAll(tracks, vocalTracks)} />) : <div className={styles.plotArea}>{renderAll({},vocalTracks)}</div>;
  const plots = (
    <TimelineIndicatorContext.Provider value={{ paddingMs, startMs, endMs, preview: timelinePreview, publish: publishTimelinePreview }}>
      <div id="timeline-plots" tabIndex={-1} aria-label={t('media.timeline')} ref={setPlotsRef} className={styles.timelinePlots}
        onPointerDown={event => {
          const plot = (event.target as Element).closest<HTMLElement>('[data-timeline-pan]');
          if (plot) beginPan(event, plot, plot.dataset.timelinePan === 'seek');
        }} onPointerMove={movePan} onPointerUp={endPan} onPointerCancel={cancelPan} onLostPointerCapture={cancelPan}>
        <div className={styles.timelineTools}><strong>{t('media.timeline')}</strong>
          {onBeatGrid && <BeatGridPopover projectId={projectId} assetId={asset?.id ?? null} beatGrid={beatGrid} locked={editingLocked} getPlayheadMs={() => readPosition() * 1e3} onApply={onBeatGrid} onPrepareFit={onPrepareBeatFit} />}
          <label><input type="checkbox" checked={snap} onChange={(event) => setSnap(event.target.checked)} /> {t('media.snap')}</label><label><input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} /> {t('media.follow')}</label></div>

      {timelineHost && <div className={styles.header}>{viewportTools}</div>}

      {timelineHost && acoustics && onAcoustics && onAssign ? <VocalTracks sourceDurationMs={asset?.source_duration_ms ?? null} locked={editingLocked} projectId={projectId} acoustics={acoustics} startMs={startMs} endMs={endMs} durationMs={durationMs} selectedLineId={selectedLineId??null} lineLabel={selectedLineId?`L${(document?.lines.filter(l=>!l.backgroundOf).findIndex(l=>l.id===(document.lines.find(l=>l.id===selectedLineId)?.backgroundOf??selectedLineId))??-1)+1}${document?.lines.find(l=>l.id===selectedLineId)?.backgroundOf?` ${t('outline.background')}`:''}`:''} apply={onAcoustics} assign={onAssign} pause={()=>audio.current?.pause()} beatGrid={beatGrid} snapBeat={snapAnchors.beat} snapToleranceMs={snapToleranceMs} snap={snap} anchors={combinedDocumentAnchors} showEnergy={visible.energy} showSegments={visible.segments} renderTracks={renderLyrics}/> : renderLyrics()}
      </div>
    </TimelineIndicatorContext.Provider>
  );
  return (
    <footer data-transport className={`${styles.footer} ${expanded && !timelineHost ? styles.expanded : styles.collapsed}`} onKeyDown={keyDown}>
      <audio
        ref={audio}
        onLoadedMetadata={() => { if (audio.current) { audio.current.preservesPitch = true; audio.current.playbackRate = rate; const captured=switching.current; if(captured){audio.current.currentTime=captured.position; switching.current=null;setLoadingSource(false);if(captured.playing)void audio.current.play().catch(e=>{if(e.name!=='AbortError'){setPlaying(false);setError(message('media.sourceFailed'));}});} } }}
        preload="metadata"
        src={asset ? studioApi.audioUrl(projectId, playbackVocal, asset.id) : undefined}
      />
      <div className={styles.header}>
        <IconButton data-role="secondary" className={styles.play} disabled={disabled} icon={playing ? 'pause' : 'play'} label={playing ? t('media.pause') : t('media.play')} onClick={play}/>
        <span ref={clock}>{fmt(position)} / {fmt(duration)}</span>
        <label>{t('media.playbackSource')}<Select aria-label={t('media.playbackSource')} value={playbackVocal ? playbackChoice : 'original'} onChange={e=>setPlaybackChoice(e.target.value as 'original'|'vocal'|'backing')}><option value="original">{t('media.original')}</option>{vocalId && <option value="vocal">{t('media.vocals')}</option>}{backingId && <option value="backing">{t('media.backing')}</option>}</Select></label>
        {loadingSource&&<span role="status">{t('media.loadingSource')}</span>}
        {expanded && !timelineHost && viewportTools}
        {!timelineHost && <button data-role="secondary" className={`icon-button ${styles.timelineToggle}`} aria-label={expanded ? t('media.collapseTimeline') : t('media.expandTimeline')} title={expanded ? t('media.collapseTimeline') : t('media.expandTimeline')} aria-expanded={expanded} aria-controls="timeline-plots" onClick={() => setExpanded(value => !value)}>
          <svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true"><path d={expanded ? "M1 1h10L6 7z" : "M1 7h10L6 1z"} fill="currentColor" /></svg>
        </button>}
      </div>
      {expanded && <>
      {timelineHost ? createPortal(plots, timelineHost) : plots}
      <div className={styles.controls}>
        <PlaybackSpeed rate={rate} disabled={disabled} change={changeRate} />
        <button data-role="secondary"
          disabled={disabled}
          onClick={() => {
            const aMs = Math.round(readPosition() * 1e3);
            try { setLoop(setLoopA(loop, aMs, durationMs)); setError(''); }
            catch (cause) { setError(errorMessage(cause)); }
          }}
        >
          A {bandA == null ? "--:--.---" : fmt(bandA)}
        </button>
        <button data-role="secondary"
          disabled={disabled || loop.aMs == null}
          onClick={() => {
            const bMs = Math.round(readPosition() * 1e3);
            try { setLoop(setLoopB(loop, bMs, durationMs)); setError(''); }
            catch (cause) { setError(errorMessage(cause)); }
          }}
        >
          B {bandB == null ? "--:--.---" : fmt(bandB)}
        </button>
        <button data-role="secondary"
          disabled={
            disabled || loop.aMs == null || loop.bMs == null || loop.bMs <= loop.aMs
          }
          className={loop.enabled ? styles.active : ""}
          onClick={() => setLoop((current) => ({ ...current, enabled: !current.enabled }))}
        >
          {t('media.loopAB')}</button>
        <button data-role="secondary" disabled={disabled || loop.aMs === null || loop.bMs === null} onClick={() => { if (loop.aMs !== null && loop.bMs !== null) { setFollow(false); setStart(Math.max(0, Math.min(duration - span, loop.aMs / 1e3))); } }}>{t('media.locateAB')}</button>
        <button data-role="secondary"
          disabled={disabled || !validLine}
          onClick={() => setLoop(captureLoop(selectedLine!.begin_ms!, selectedLine!.end_ms!, durationMs))}
        >
          {t('media.loopLine')}</button>
        <button data-role="secondary"
          title={loopRange || !lyricEnvelope.reason ? undefined : t(lyricEnvelope.reason)} disabled={disabled || !validUnit}
          onClick={() => setLoop(captureLoop(loopRange!.begin_ms, loopRange!.end_ms, durationMs))}
        >
          {t('media.loopSelection')}</button>
        <button data-role="secondary" disabled={disabled||!location} onClick={()=>{if(location)locate(location.beginMs,location.endMs);}}>{t('media.locateSelection')}</button>
        {error ? (
          <span className={styles.error} role="alert">{error}<IconButton icon="refresh" label={t('media.retryAudio')} onClick={retryMedia}/></span>
        ) : !asset ? (
          <span className={styles.note}>{t('media.disconnected')}</span>
        ) : waveform.isError ? (
          <span className={styles.error} role="alert">{t('media.waveformFailed')}<IconButton icon="refresh" label={t('media.retryWaveform')} onClick={() => void waveform.refetch()}/></span>
        ) : null}
      </div>
      </>}
    </footer>
  );
});

const t=i18n.t.bind(i18n);
