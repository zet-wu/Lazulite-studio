import { useShortcuts, matchesBinding, shortcutInput } from './shortcuts';
import { TimelineContent, timelineViewStart } from './TimelineContent';
import { useTimelineAutoExpand, useTimelineSwapBoundaryDrag } from '../adapters/timeline-preferences';
import { TimelineStaging } from './TimelineStaging';
import { message as describeMessage, MessageError, errorMessage, type Message } from '../domain/messages';
import { i18n, formatMessage } from '../i18n';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { assertChangedTimes, lyricTimes, projectTimes } from '../domain/time-boundaries';
import { focusObject, selectionSelector, preserveSelectionOnFocus } from './editor/selection-recovery';
import { selectionLineId, selectIds } from './editor/editing-actions';
import { KaraokeContext } from './KaraokeContext';
import { createProjectEditorState, executeProjectCommand } from '../domain/project-document';
import { KaraokeTrack } from './KaraokeTrack';
import { useProjectEditing } from './editor/ProjectEditingContext';
import { projectTimeline } from '../domain/timeline-projection';
import { ContextMenu } from '../shared/ContextMenu';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { useEditorSelection } from './editor/SelectionContext';
import { lyricSnapAnchors, stableSnapAnchor, documentTargets, targetId, targetSelection, selectionKind, selectionTargets, targetInterval, type LyricSnapAnchor } from './editor/selection-targets';
import { TimelineIndicators, TimelineIndicatorContext } from './TimelineIndicators';
import { useCallback, useContext, useEffect, useMemo, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent, type RefObject } from 'react';
import type { LyricCommand } from '../domain/lyric-commands';
import { isBackgroundLine, type LyricDocument, type RomanizationContent } from '../domain/lyric-document';
import { timelineReadingGaps, closeTimelineGap, type ReadingTarget, clearTimelineTimes, moveTimeline, resizeTimelineBoundary, timelineBoundaryTargets, snapTimelineInterval, snapTimelineTime, timelineDelta, type TimelineTarget } from '../domain/timeline-editing';
import { beatSnapAnchors } from '../domain/beat-grid';
import type { BeatGrid } from '../domain/project-document';
import { packIntervals } from '../domain/pack-intervals';
import styles from './media.module.css';

export type TimelinePlaybackFrame = { positionMs: number; update: ((positionMs: number) => void) | null };

export type LyricTrackSlots = Record<'karaoke'|'line'|'expanded'|'gap'|'staging', ReactNode>;
type Props = { renderTracks?: (tracks: LyricTrackSlots) => ReactNode; playbackFrame?: RefObject<TimelinePlaybackFrame>; follow?: boolean; locked?: boolean; document: LyricDocument; selectedLineId: string | null; startMs: number; endMs: number; positionMs: number; beatGrid?: BeatGrid; snapBeat?: boolean; snapToleranceMs?: number; snap: boolean;
  visible: { expanded?: boolean; staging?: boolean; karaoke: boolean; line: boolean; word: boolean; ruby: boolean; gap: boolean; romanization: boolean };
  onLocate?: (begin:number,end:number)=>void;
  externalAnchors?: number[]; durationMs?: number | null;
  apply: (command: LyricCommand) => void; onPan: (startMs: number) => void; onError: (message: string | Message) => void };
type Drag = { linked: boolean; modifier: boolean; viewStartMs: number; pointerY?:number; clear?: boolean; validDrop?: boolean; started: boolean; source: LyricDocument; target: TimelineTarget | null; side: 'move' | 'beginMs' | 'endMs' | 'select' | 'pan'; x: number; y: number; current: number; width: number; originalMs: number; moving: TimelineTarget[]; basePoints: number[]; moveSnapOptions: LyricSnapAnchor[]; moveSnapTimes: number[]; baseTimes: ReturnType<typeof lyricTimes>; candidate: { timeMs: number; document: LyricDocument; error: string | Message } };
const timed = (begin: number | null, end: number | null): begin is number => begin !== null && end !== null;
const intervalSpan = (begin: number, end: number): [number, number] => begin <= end ? [begin, end] : [end, begin];
const isLyricTimelineTarget = (target: EventTarget) => (target as Element).closest('[data-track-lane], [data-expanded-line], [data-staging-drop]') !== null;

export function TimelineTracks({ renderTracks, playbackFrame, follow = false, locked, document, selectedLineId, startMs, endMs, positionMs, beatGrid, snapBeat = true, snapToleranceMs, snap, visible, externalAnchors = [], durationMs = null, apply, onLocate, onPan, onError }: Props) {
  useTranslation();
  const keys = useShortcuts();
  const editing = useProjectEditing();
  const {paddingMs = 0} = useContext(TimelineIndicatorContext);
  const projectContext = useContext(KaraokeContext);
  const tracksRef = useRef<HTMLDivElement>(null);
  const playingBars = useRef(new Map<string, { element: HTMLElement; beginMs: number | null; endMs: number | null }>());
  const playbackRange = useRef({ validFrom: Infinity, validUntil: -Infinity });
  const updatePlaying = useCallback((position: number) => {
    const range = playbackRange.current;
    if (position >= range.validFrom && position < range.validUntil) return;
    let validFrom = -Infinity, validUntil = Infinity;
    for (const { element, beginMs, endMs } of playingBars.current.values()) {
      const playing = beginMs !== null && endMs !== null && position >= beginMs && position < endMs;
      if (element.classList.contains(styles.trackPlaying) !== playing) element.classList.toggle(styles.trackPlaying, playing);
      if (playing && element.getAttribute('aria-current') !== 'time') element.setAttribute('aria-current', 'time');
      else if (!playing && element.hasAttribute('aria-current')) element.removeAttribute('aria-current');
      if (beginMs === null || endMs === null || beginMs >= endMs) continue;
      for (const boundary of [beginMs, endMs]) {
        if (boundary <= position) validFrom = Math.max(validFrom, boundary);
        else validUntil = Math.min(validUntil, boundary);
      }
    }
    playbackRange.current = { validFrom, validUntil };
  }, []);
  useLayoutEffect(() => {
    playbackRange.current = { validFrom: Infinity, validUntil: -Infinity };
    updatePlaying(playbackFrame?.current.positionMs ?? positionMs);
  });
  useLayoutEffect(() => {
    if (!playbackFrame) return;
    playbackFrame.current.update = updatePlaying;
    return () => { playbackFrame.current.update = null; };
  }, [playbackFrame, updatePlaying]);
  const [plotWidth, setPlotWidth] = useState(640);
  useEffect(() => {
    const lane = tracksRef.current!.querySelector('[data-track-lane]');
    if (!lane) return;
    const observer = new ResizeObserver(() => setPlotWidth(lane.getBoundingClientRect().width));
    observer.observe(lane); return () => observer.disconnect();
  }, [visible.line, visible.word, visible.ruby]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [stagingTarget,setStagingTarget]=useState<TimelineTarget|null>(null);
  const { selection, setSelection, expanded, commands, area, focusRequest, requestFocus } = useEditorSelection()!;
  const [autoExpand] = useTimelineAutoExpand();
  const [swapBoundaryDrag] = useTimelineSwapBoundaryDrag();
  const activeLineIds = autoExpand === 'always' || autoExpand === 'follow' && follow
    ? document.lines.filter(line => line.beginMs !== null && line.endMs !== null && line.beginMs <= positionMs && positionMs < line.endMs).map(line => line.id) : [];
  const activeKey = activeLineIds.join(':');
  const [focusedTargetId, setFocusedTargetId] = useState<string | null>(null);
  const [focusedLineId, setFocusedLineId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; target: HTMLElement } | null>(null);
  const heldTargetIds = [focusedTargetId, drag?.target ? targetId(drag.target) : null, menu?.target.dataset.timelineKey];
  const interactionLineIds = [focusedLineId, drag?.target?.lineId, menu?.target.closest<HTMLElement>('[data-expanded-line]')?.dataset.expandedLine];
  const heldLineIds = [...interactionLineIds,stagingTarget?.lineId];
  const projection = useMemo(() => projectTimeline(document, durationMs), [document, durationMs]);
  const intersects = (begin: number | null, end: number | null) => timed(begin, end) && Math.max(begin, end!) >= startMs && Math.min(begin, end!) <= endMs;
  const buffered = (begin: number | null, end: number | null) => timed(begin,end) && Math.max(begin, end!) >= startMs-paddingMs && Math.min(begin, end!) <= endMs+paddingMs;
  const expandedLines = projection.lines.filter(line => {
    if (!expanded.includes(line.id) && !activeLineIds.includes(line.id) && !heldLineIds.includes(line.id)) return false;
    if (!(visible.word || visible.ruby && line.words.some(word => word.rubyUnits.length) || visible.romanization && [...document.romanizationTracks,...document.translationTracks].some(track => track.contents.some(content => content.lineId === line.id)))) return false;
    return heldLineIds.includes(line.id) || intersects(line.beginMs, line.endMs)
      || line.words.some(word => visible.word && intersects(word.beginMs,word.endMs) || visible.ruby && word.rubyUnits.some(unit => intersects(unit.beginMs,unit.endMs)))
      || visible.romanization && [...projection.translationTracks,...projection.romanizationTracks].some(track => track.contents.some(content => content.lineId === line.id && content.kind === 'timed' && content.units.some(unit => intersects(unit.beginMs,unit.endMs))));
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: expandedLines.length, getScrollElement: () => scrollRef.current, estimateSize: () => 80, overscan: 3, getItemKey: index => expandedLines[index].id,
    rangeExtractor: range => [...new Set([...defaultRangeExtractor(range), ...expandedLines.flatMap((line,index) => heldLineIds.includes(line.id) ? [index] : [])])].sort((a,b) => a-b) });
  useEffect(() => {
    const focus = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest('[role="menu"]')) return;
      setFocusedTargetId(tracksRef.current?.contains(target) ? target.closest<HTMLElement>('[data-timeline-key]')?.dataset.timelineKey ?? null : null);
      setFocusedLineId(tracksRef.current?.contains(target) ? target.closest<HTMLElement>('[data-expanded-line]')?.dataset.expandedLine ?? target.closest<HTMLElement>('[data-timeline-key]')?.dataset.lineId ?? null : null);
    };
    window.addEventListener('focusin', focus);
    return () => window.removeEventListener('focusin', focus);
  }, []);
  useLayoutEffect(() => {
    if (!activeLineIds.length || drag || menu) return;
    const index = expandedLines.findIndex(line => activeLineIds.includes(line.id));
    if (index < 0) return;
    if (expandedLines.length > 20) virtual.scrollToIndex(index, {align:'auto'});
    else tracksRef.current?.querySelector<HTMLElement>(`[data-expanded-line="${CSS.escape(expandedLines[index].id)}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
  }, [activeKey, expandedLines.length]);
  useEffect(() => { setMenu(null); }, [document, locked]);
  const closeMenu = () => setMenu(null);
  const allTargets = useMemo(() => documentTargets(document), [document]);
  const targetsByLine = useMemo(() => {
    const map = new Map<string, TimelineTarget[]>();
    for (const target of allTargets) {
      let list = map.get(target.lineId);
      if (!list) { list = []; map.set(target.lineId, list); }
      list.push(target);
    }
    return map;
  }, [allTargets]);
  const karaokeAnchors = useMemo(() => [
    ...externalAnchors,
    ...allTargets.flatMap(target => {
      const interval = targetInterval(document, target);
      return interval ? [interval.beginMs, interval.endMs].filter((n): n is number => n !== null) : [];
    }),
  ], [externalAnchors, allTargets, document]);
  const documentById = useMemo(() => new Map(document.lines.map(item => [item.id, item])), [document.lines]);
  const choose = (target: TimelineTarget, shift = false, toggle = false) => {
    const id = targetId(target), previous = selection?.kind === selectionKind(target) && (target.kind!=='romanization'||(selection.kind==='romanization-unit'&&selection.attachment===target.attachment)) ? selection : null;
    const order = allTargets.filter(item => item.kind === target.kind && (target.kind!=='romanization'||item.kind==='romanization'&&item.attachment===target.attachment) && (!shift || target.kind !== 'romanization' || item.kind === 'romanization' && item.trackId === target.trackId)).map(targetId);
    const ids = selectIds(order, previous?.ids ?? [], previous?.anchorId ?? id, id, shift, toggle);
    setSelection(targetSelection(target, ids, shift || toggle ? previous?.anchorId ?? id : id));
  };
  const contentBar = (trackId: string, content: Extract<RomanizationContent,{kind:'plain'}>, attachment?: 'translation') => {
    const previous=selection?.kind==='romanization-content'&&selection.attachment===attachment&&selection.trackId===trackId?selection:null;
    const chooseContent=(shift=false,toggle=false)=>{
      const tracks=attachment==='translation'?document.translationTracks:document.romanizationTracks;
      const order=tracks.find(track=>track.id===trackId)!.contents.filter(item=>item.lineId===content.lineId).map(item=>item.id);
      const ids=selectIds(order,previous?.ids??[],previous?.anchorId??content.id,content.id,shift,toggle);
      setSelection({kind:'romanization-content',...(attachment?{attachment}:{}),lineId:content.lineId,trackId,contentId:content.id,ids,activeId:content.id,anchorId:shift||toggle?previous?.anchorId??content.id:content.id});
    };
    return <span role="button" tabIndex={0} className={previous?.ids.includes(content.id)?styles.trackSelected:undefined} title={content.text} aria-pressed={!!previous?.ids.includes(content.id)} data-line-id={content.lineId} data-translation-id={attachment?content.id:undefined} data-romanization-content-id={!attachment?content.id:undefined}
      onClick={event=>chooseContent(event.shiftKey,event.ctrlKey||event.metaKey)}
      onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();chooseContent(event.shiftKey,event.ctrlKey||event.metaKey);}if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10'){event.preventDefault();event.stopPropagation();const rect=event.currentTarget.getBoundingClientRect();commands.current?.openContext(event.currentTarget,rect.left,rect.bottom);}}}
      onContextMenu={event=>{event.preventDefault();event.stopPropagation();focusObject(event.currentTarget);commands.current?.openContext(event.currentTarget,event.clientX,event.clientY);}}>{content.text}</span>;
  };
  const dragRef = useRef<Drag | null>(null);
  const moveFrame = useRef<number | null>(null);
  const pendingMove = useRef<{ clientX: number; clientY: number; element: HTMLElement } | null>(null);
  const cancelMoveFrame = useCallback(() => {
    if (moveFrame.current !== null) { cancelAnimationFrame(moveFrame.current); moveFrame.current = null; }
    pendingMove.current = null;
  }, []);
  const { publish } = useContext(TimelineIndicatorContext);
  const capture = useRef<{ element: HTMLElement; id: number } | null>(null);
  const cancel = useCallback(() => {
    cancelMoveFrame();
    dragRef.current = null; setDrag(null); publish(null);
    const held = capture.current; capture.current = null;
    if (held?.element.hasPointerCapture(held.id)) held.element.releasePointerCapture(held.id);
  }, [cancelMoveFrame, publish]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && dragRef.current) { event.preventDefault(); cancel(); } };
    window.addEventListener('keydown', escape); return () => { window.removeEventListener('keydown', escape); cancel(); };
  }, [cancel]);
  useEffect(() => { cancel(); }, [document, locked, durationMs, visible.staging, visible.line, visible.word, visible.ruby, visible.romanization, cancel]);
  const previousViewport = useRef({startMs,endMs});
  useEffect(() => {
    const previous=previousViewport.current;previousViewport.current={startMs,endMs};
    if(dragRef.current?.side!=='pan' && (!follow || endMs-startMs!==previous.endMs-previous.startMs)) cancel();
  }, [startMs,endMs,follow,cancel]);
  const candidateDocument = drag?.clear ? document : drag?.candidate.document ?? document;
  const displayed = useMemo(() => projectTimeline(candidateDocument, durationMs), [candidateDocument, durationMs]);
  const propsEndMs = endMs;
  const spanMs = Math.max(1, endMs - startMs);
  const mainLines = displayed.lines;
  const { ordinalById, displayedById } = useMemo(() => {
    const ordinals = new Map<string, number>();
    const byId = new Map<string, LyricDocument['lines'][number]>();
    let n = 0;
    for (const item of mainLines) {
      byId.set(item.id, item);
      if (!item.backgroundOf) ordinals.set(item.id, ++n);
    }
    return { ordinalById: ordinals, displayedById: byId };
  }, [mainLines]);
  const line = displayedById.get(selectedLineId ?? '');
  const overview = mainLines.filter(item => buffered(item.beginMs, item.endMs) || timed(item.beginMs,item.endMs) && heldTargetIds.includes(item.id));
  const currentLayout = useMemo(() => packIntervals(projection.lines.filter(item => buffered(item.beginMs, item.endMs) || timed(item.beginMs,item.endMs) && heldTargetIds.includes(item.id)).map(item => { const [begin, end] = intervalSpan(item.beginMs!, item.endMs!); return { key: item.id, beginMs: begin, endMs: end }; })), [projection, startMs, endMs, focusedTargetId, menu, paddingMs]);
  const frozenLayout = useRef(currentLayout);
  const draggingTime = drag && !['pan', 'select'].includes(drag.side);
  if (!draggingTime) frozenLayout.current = currentLayout;
  const lineLayout = draggingTime ? frozenLayout.current : currentLayout;
  const gaps = line ? timelineReadingGaps(line) : [];
  const pct = (timeMs: number) => `${((timeMs - startMs) / spanMs) * 100}%`;
  const begin = (event: PointerEvent<HTMLElement>, target: TimelineTarget | null, side: Drag['side'], originalMs: number) => {
    if (event.button !== 0 || locked && target !== null) return;
    event.preventDefault(); event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    onError('');
    let nextSelection = selection;
    if (target) {
      const node = event.currentTarget.closest<HTMLElement>('[data-timeline-key]');
      if (node) focusObject(node);
      if (side === 'move' && (event.shiftKey || event.ctrlKey || event.metaKey) || !selectionTargets(document, selection).some(item => targetId(item) === targetId(target))) {
        choose(target, side === 'move' && event.shiftKey, side === 'move' && (event.ctrlKey || event.metaKey));
      }
      if (side === 'move' && (event.shiftKey || event.ctrlKey || event.metaKey)) return;
    }
    const currentSelected = selectionTargets(document, nextSelection);
    const moving = target ? side !== 'move' ? [target] : (currentSelected.some(item => targetId(item) === targetId(target)) ? currentSelected : [target]) : [];
    const basePoints = [...externalAnchors, ...beatSnapAnchors(beatGrid, startMs, endMs, snapBeat)];
    const movingIds = new Set(moving.map(targetId));
    const moveSnapOptions = side === 'move' && target
      ? lyricSnapAnchors(document, null, item => movingIds.has(targetId(item)) || moving.some(m => m.kind === 'line' && item.lineId === m.lineId || m.kind === 'word' && item.kind === 'ruby' && item.wordId === m.wordId), basePoints)
      : [];
    const moveSnapTimes = moveSnapOptions.map(option => option.time);
    const lane = (event.currentTarget.closest('[data-track-lane]') ?? tracksRef.current!.querySelector('[data-track-lane]')) as HTMLElement;
    const next: Drag = { linked: Boolean(event.ctrlKey || event.metaKey) === swapBoundaryDrag, modifier: Boolean(event.ctrlKey || event.metaKey), viewStartMs: timelineViewStart(event.currentTarget,startMs), started: false, source: document, target, side, x: event.clientX, y: event.clientY, current: event.clientX, width: lane.getBoundingClientRect().width, originalMs, moving, basePoints, moveSnapOptions, moveSnapTimes, baseTimes: lyricTimes(document), candidate: { timeMs: originalMs, document, error: '' } };
    event.currentTarget.setPointerCapture(event.pointerId);
    capture.current = { element: event.currentTarget, id: event.pointerId };
    if (side !== 'pan') publish({ timeMs: originalMs, valid: true });
    frozenLayout.current = currentLayout;
    dragRef.current = next; setDrag(next);
  };
  const applyMove = (clientX: number, clientY: number, element: HTMLElement) => {
    const current = dragRef.current;
    if (!current) return;
    const delta = timelineDelta(clientX - current.x, current.width, spanMs) + (current.side === 'pan' ? 0 : Math.round(timelineViewStart(element,startMs)-current.viewStartMs));
    const proposed = current.originalMs + delta;
    const moving = current.moving;
    const hit = window.document.elementFromPoint(clientX,clientY);
    const drop = hit?.closest('[data-staging-drop]');
    if (current.side === 'move' && current.target && drop && tracksRef.current?.contains(drop)) {
      const candidate: Drag['candidate'] = {timeMs:current.originalMs,document,error:''};
      try {
        candidate.document = clearTimelineTimes(document,moving,editing);
        if(projectContext) executeProjectCommand(createProjectEditorState(projectContext.project),{type:'lyrics',command:{type:'replace-document',document:candidate.document}});
      } catch(cause) { candidate.error = errorMessage(cause); }
      const next = {...current,clear:true,validDrop:true,current:clientX,pointerY:clientY,started:current.started || Math.hypot(clientX-current.x,clientY-current.y)>=3,candidate};
      dragRef.current=next;setDrag(next);publish(null);return;
    }
    const plots = tracksRef.current?.closest('#timeline-plots');
    const lane = tracksRef.current?.querySelector<HTMLElement>('[data-track-lane]');
    const laneRect = lane?.getBoundingClientRect();
    let validDrop = false;
    if (hit && !(drop && tracksRef.current?.contains(drop))) {
      const inHorizontal = laneRect ? clientX >= laneRect.left && clientX <= laneRect.right : false;
      if (plots) {
        const plotArea = plots.querySelector<HTMLElement>('[data-timeline-plot-area]') ?? plots;
        const areaRect = plotArea.getBoundingClientRect();
        validDrop = plots.contains(hit) && inHorizontal && clientY >= areaRect.top && clientY <= areaRect.bottom;
      } else if (tracksRef.current?.contains(hit)) {
        const lanes = [...tracksRef.current.querySelectorAll<HTMLElement>('[data-track-lane]')];
        const rects = lanes.map(item => item.getBoundingClientRect());
        const top = rects.length ? Math.min(...rects.map(r => r.top)) : Infinity;
        const bottom = rects.length ? Math.max(...rects.map(r => r.bottom)) : -Infinity;
        validDrop = inHorizontal && clientY >= top && clientY <= bottom;
      }
    }
    const validate=(next:LyricDocument,time:number)=>{
      if(durationMs===null)throw new MessageError(describeMessage('timeline.sourceUnknown'));
      if(projectContext){
        const command:LyricCommand=current.side==='move'&&moving.every(item=>item.kind==='line')?{type:'shift-lines',lineIds:moving.map(item=>item.lineId),deltaMs:time-current.originalMs}:{type:'replace-document',document:next};
        const nextProject=executeProjectCommand(createProjectEditorState(projectContext.project),{type:'lyrics',command});
        assertChangedTimes(projectTimes(projectContext.project),projectTimes(nextProject.present),durationMs);
      }else assertChangedTimes(current.baseTimes,lyricTimes(next),durationMs);
    };
    let timeMs=proposed;
    if(current.side==='move'&&current.target){
      const interval=targetInterval(document,current.target)!;
      const [intervalBegin, intervalEnd] = intervalSpan(interval.beginMs!, interval.endMs!);
      const correction=snapTimelineInterval(intervalBegin+delta,intervalEnd+delta,current.moveSnapTimes,spanMs,current.width,snap,(correction,index)=>{
        try{
          if(durationMs===null)return false;
          const next=moveTimeline(document,moving,delta+correction,editing);
          assertChangedTimes(current.baseTimes,lyricTimes(next),durationMs);
          return stableSnapAnchor(current.moveSnapOptions[index],next);
        }catch(error){if(error instanceof MessageError)return false;throw error;}
      },snapToleranceMs);
      timeMs+=correction;
    }else if(current.side!=='select'&&current.side!=='pan'){
      let unsnapped = document;
      if (current.target) try {
        unsnapped = resizeTimelineBoundary(document, current.target, current.side as 'beginMs' | 'endMs', proposed, current.linked, editing);
      } catch (error) { if (!(error instanceof MessageError)) throw error; }
      const movingIds = new Set(moving.map(targetId));
      const edges = current.target ? timelineBoundaryTargets(document, current.target, current.side as 'beginMs' | 'endMs', current.linked) : [];
      const options = lyricSnapAnchors(document, unsnapped, item => movingIds.has(targetId(item)), current.basePoints).filter(anchor => !anchor.target || !edges.some(edge => targetId(edge.target) === targetId(anchor.target!) && edge.side === anchor.side));
      timeMs = snapTimelineTime(proposed, options.map(option => option.time), spanMs, current.width, snap, snapToleranceMs);
    }
    const candidate: Drag['candidate'] = { timeMs, document, error: '' };
    if (current.target && Math.abs(clientX - current.x) >= 3) {
      const target = current.target;
      try {
        if (durationMs === null) throw new MessageError(describeMessage('timeline.sourceUnknown'));
        candidate.document = current.side === 'move'
          ? moveTimeline(document, moving, timeMs - current.originalMs, editing)
          : resizeTimelineBoundary(document, target, current.side as 'beginMs' | 'endMs', timeMs, current.linked, editing);
        validate(candidate.document,timeMs);
      } catch (cause) { candidate.error = errorMessage(cause); }
    } else if (current.target) candidate.timeMs = current.originalMs;
    const next = { ...current, clear:false, validDrop, pointerY:clientY, started: current.started || Math.abs(clientX - current.x) >= 3, current: clientX, candidate };
    dragRef.current = next; setDrag(next);
    if (next.side === 'pan') { if (Math.abs(next.current - next.x) >= 4) onPan(next.originalMs - delta); }
    else publish({ timeMs: candidate.timeMs, valid: !candidate.error });
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    dragRef.current = { ...dragRef.current, modifier: Boolean(event.ctrlKey || event.metaKey), linked: Boolean(event.ctrlKey || event.metaKey) === swapBoundaryDrag };
    pendingMove.current = { clientX: event.clientX, clientY: event.clientY, element: event.currentTarget };
    if (moveFrame.current === null) {
      moveFrame.current = requestAnimationFrame(() => {
        moveFrame.current = null;
        const point = pendingMove.current;
        pendingMove.current = null;
        if (point) applyMove(point.clientX, point.clientY, point.element);
      });
    }
  };
  const moveContext = useRef({ applyMove, swapBoundaryDrag });
  moveContext.current = { applyMove, swapBoundaryDrag };
  useEffect(() => {
    const modifiers = (event: KeyboardEvent) => {
      const { applyMove, swapBoundaryDrag } = moveContext.current;
      const current = dragRef.current, held = capture.current;
      if (!current || !held || current.side !== 'beginMs' && current.side !== 'endMs') return;
      const modifier = Boolean(event.ctrlKey || event.metaKey);
      if (modifier === current.modifier) return;
      dragRef.current = { ...current, modifier, linked: modifier === swapBoundaryDrag };
      const pending = pendingMove.current;
      applyMove(pending?.clientX ?? current.current, pending?.clientY ?? current.pointerY ?? current.y, held.element);
    };
    window.addEventListener('keydown', modifiers); window.addEventListener('keyup', modifiers);
    return () => { window.removeEventListener('keydown', modifiers); window.removeEventListener('keyup', modifiers); };
  }, []);
  const finish = (event: PointerEvent<HTMLElement>) => {
    if (dragRef.current) dragRef.current = { ...dragRef.current, modifier: Boolean(event.ctrlKey || event.metaKey), linked: Boolean(event.ctrlKey || event.metaKey) === swapBoundaryDrag };
    const pending = pendingMove.current;
    cancelMoveFrame();
    if (pending || (dragRef.current?.target && dragRef.current.started)) applyMove(pending?.clientX ?? event.clientX, pending?.clientY ?? event.clientY, pending?.element ?? event.currentTarget);
    const current = dragRef.current;
    cancel();
    if (!current || current.source !== document || current.side === 'pan') return;
    if (current.side === 'select') {
      const first = current.originalMs, last = current.candidate.timeMs;
      const picked = boxTargets.current.filter(target => { const item = targetInterval(projection, target); return item && item.beginMs !== null && item.endMs !== null && Math.min(item.beginMs, item.endMs) < Math.max(first, last) && Math.max(item.beginMs, item.endMs) > Math.min(first, last); });
      if (picked.length) setSelection(targetSelection(picked.at(-1)!, picked.map(targetId), targetId(picked[0])));
      return;
    }
    if (!current.target || !current.started) {
      if (current.target) choose(current.target);
      return;
    }
    if (!current.validDrop) return;
    if (current.candidate.error) { onError(current.candidate.error); return; }
    const moving = current.moving;
    try {
      apply(!current.clear && current.side === 'move' && moving.every(target => target.kind === 'line')
      ? { type: 'shift-lines', lineIds: moving.map(target => target.lineId), deltaMs: current.candidate.timeMs - current.originalMs }
      : { type: 'replace-document', document: current.candidate.document }); onError('');
      if(current.clear) requestFocus(selection,'timeline');
    } catch(cause) { onError(errorMessage(cause)); }
  };
  useEffect(() => {
    if (focusRequest?.area !== 'timeline' || focusRequest.selection !== selection) return;
    const wanted = focusRequest.selection;
    const focusTimeline=()=>focusObject(tracksRef.current!.querySelector<HTMLElement>('[data-staging-drop]') ?? tracksRef.current!.closest<HTMLElement>('#timeline-plots')!);
    if (!wanted) { focusTimeline(); return; }
    const lineId = selectionLineId(wanted)!;
    const index = expandedLines.findIndex(line => line.id === lineId);
    if (expandedLines.length > 20 && index >= 0 && !virtual.getVirtualItems().some(item => item.index === index)) virtual.scrollToIndex(index, { align: 'auto' });
    const target = selectionTargets(projection, wanted).find(item => targetId(item) === wanted.activeId);
    const interval = target && targetInterval(projection, target);
    if (interval?.beginMs != null && interval.endMs != null) {
      const [lo] = intervalSpan(interval.beginMs, interval.endMs);
      if (lo < startMs) onPan(lo);
      else if (lo > endMs) onPan(Math.max(0, lo - (endMs - startMs) + 100));
    }
    let frame = 0, attempts = 0;
    const focus = () => {
      const selector = wanted.kind === 'romanization-content' ? `${selectionSelector(wanted)}:not([data-timeline-key])` : `[data-timeline-key="${CSS.escape(wanted.activeId)}"]`;
      const exact = tracksRef.current?.querySelector<HTMLElement>(`[data-staging-key="${CSS.escape(wanted.activeId)}"]`) ?? tracksRef.current?.querySelector<HTMLElement>(selector);
      if (exact) { focusObject(exact); exact.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return; }
      if (++attempts < 12) { frame = requestAnimationFrame(focus); return; }
      const parent = tracksRef.current?.querySelector<HTMLElement>(`[data-timeline-key="${CSS.escape(lineId)}"]`);
      if (parent) {
        focusObject(parent);
      } else focusTimeline();
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, selection]);
  const boxTargets = useRef<TimelineTarget[]>([]);
  const bar = (target: TimelineTarget, label: string, beginMs: number, endMs: number, active = false, laneLayoutOverride?: ReturnType<typeof packIntervals>, caption = label) => {
    const key = target.kind === 'line' ? target.lineId : target.kind === 'word' ? target.wordId : target.kind === 'ruby' ? target.rubyId : target.unitId;
    const layout = laneLayoutOverride ?? lineLayout;
    const real = targetInterval(candidateDocument, target);
    const playing = real?.beginMs != null && real?.endMs != null && real.beginMs < real.endMs && positionMs >= real.beginMs && positionMs < real.endMs;
    const reversed = beginMs > endMs;
    const leftMs = reversed ? endMs : beginMs;
    const rightMs = reversed ? beginMs : endMs;
    const ghostBegin = real?.beginMs === null, ghostEnd = real?.endMs === null;
    const leftSide = reversed ? 'endMs' : 'beginMs';
    const leftValue = reversed ? endMs : beginMs;
    const leftGhost = reversed ? ghostEnd : ghostBegin;
    const rightSide = reversed ? 'beginMs' : 'endMs';
    const rightValue = reversed ? beginMs : endMs;
    const rightGhost = reversed ? ghostBegin : ghostEnd;
    const leftDescription = leftGhost ? t('timeline.temporary',{side:t(leftSide==='beginMs'?'time.begin':'time.end'),time:leftValue}) : undefined;
    const rightDescription = rightGhost ? t('timeline.temporary',{side:t(rightSide==='beginMs'?'time.begin':'time.end'),time:rightValue}) : undefined;
    const description = ghostBegin || ghostEnd ? t('timeline.temporary',{side:t(ghostBegin?'time.begin':'time.end'),time:ghostBegin?beginMs:endMs}) : undefined;
    active = selection?.kind === selectionKind(target) && selection.ids.includes(key) || false;
    const clippedBegin = leftMs;
    const right = rightMs;
    const narrow = (rightMs - leftMs) / spanMs * plotWidth < 16;
    return <div key={key} ref={element => { if (element) playingBars.current.set(key, { element, beginMs: real?.beginMs ?? null, endMs: real?.endMs ?? null }); else playingBars.current.delete(key); }} data-timeline-key={key} data-reversed={reversed || undefined} data-line-id={target.lineId} data-word-id={target.kind==='word'||target.kind==='ruby'?target.wordId:undefined} data-ruby-id={target.kind==='ruby'?target.rubyId:undefined} data-romanization-content-id={target.kind==='romanization'&&!target.attachment?target.contentId:undefined} data-romanization-unit-id={target.kind==='romanization'&&!target.attachment?target.unitId:undefined} data-translation-id={target.kind==='romanization'&&target.attachment?target.contentId:undefined} data-translation-unit-id={target.kind==='romanization'&&target.attachment?target.unitId:undefined}
      className={`${styles.trackBar} ${target.kind === 'line' && (()=>{const found=documentById.get(target.lineId);return found&&isBackgroundLine(found);})() ? styles.backgroundBar : ''} ${active ? styles.trackSelected : ''} ${narrow ? styles.narrowHit : ''} ${playing ? styles.trackPlaying : ''}`} role="button" aria-current={playing ? "time" : undefined} aria-disabled={locked} tabIndex={0} aria-label={label} title={description} aria-description={description} data-temporary-begin={leftGhost || undefined} data-temporary-end={rightGhost || undefined}
      style={{ transform: narrow && leftMs === rightMs && leftMs === propsEndMs ? 'translateX(-100%)' : undefined, left: pct(clippedBegin), width: `${Math.max(0, right - clippedBegin) / spanMs * 100}%`, top: `calc(${layout.lanes.get(key) ?? 0} * var(--timeline-lane-height) + var(--timeline-bar-inset))`, height: 'var(--timeline-bar-height)' }}
      onPointerDown={(event) => begin(event, target, 'move', leftMs)} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onFocus={event => { if (!preserveSelectionOnFocus(selection, event.currentTarget) && !dragRef.current) choose(target); }}
      onContextMenu={event => { event.preventDefault(); if(locked)return; event.stopPropagation(); focusObject(event.currentTarget); if(!commands.current?.openContext(event.currentTarget,event.clientX,event.clientY)){choose(target); setMenu({ x: event.clientX, y: event.clientY, target: event.currentTarget });} }}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(target, event.shiftKey, event.ctrlKey || event.metaKey); }
        if (!locked && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) { event.preventDefault(); const box = event.currentTarget.getBoundingClientRect(); if(!commands.current?.openContext(event.currentTarget,box.left,box.bottom)){choose(target);setMenu({ x: box.left, y: box.bottom, target: event.currentTarget });} }
        if (isLyricTimelineTarget(event.target) && !event.defaultPrevented && !event.repeat && !event.nativeEvent.isComposing && !shortcutInput(event.target,event.code) && !locked && !dragRef.current) { const action = (['merge', 'split', 'remove'] as const).find(action => matchesBinding(event.nativeEvent, keys[action])); if (action) { event.preventDefault(); event.stopPropagation(); commands.current?.[action](); } }
      }}>
      {narrow && <><span data-time-color className={styles.narrowColor} style={{ width: (right - clippedBegin) / spanMs * plotWidth }} /><span className={styles.narrowMarker} title={t('timeline.narrow')} /></>}
      {(!narrow || leftGhost) && <span className={`${styles.trackHandle} ${reversed ? styles.reversedLeftHandle : ''} ${leftGhost ? styles.temporaryHandle : ''}`} title={leftGhost ? leftDescription : undefined} aria-label={t(leftSide === 'beginMs' ? 'timeline.beginBoundary' : 'timeline.endBoundary',{label})} onPointerDown={(event) => begin(event, target, leftSide, leftValue)} onPointerMove={move} onPointerUp={finish} />}
      <span className={styles.trackBarText}>{caption}</span>
      {(!narrow || rightGhost) && <span className={`${styles.trackHandle} ${reversed ? styles.reversedRightHandle : ''} ${rightGhost ? styles.temporaryHandle : ''}`} title={rightGhost ? rightDescription : undefined} aria-label={t(rightSide === 'beginMs' ? 'timeline.beginBoundary' : 'timeline.endBoundary',{label})} onPointerDown={(event) => begin(event, target, rightSide, rightValue)} onPointerMove={move} onPointerUp={finish} />}
    </div>;
  };
  const row = (name: string, content: React.ReactNode, selectable: TimelineTarget[] = [], laneCount = 1, caption = name, assignmentKind?: TimelineTarget['kind']) => <div className={styles.trackRow} key={name}><strong data-timeline-text title={caption}>{caption}</strong><div data-wheel-zoom data-track-lane data-assignment-kind={assignmentKind ?? selectable[0]?.kind} className={styles.trackLane} style={{ height: `calc(${Math.max(1, laneCount)} * var(--timeline-lane-height))` }}
    onPointerDown={(event) => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); boxTargets.current = selectable; begin(event, null, selectable.length > 0 && event.shiftKey ? 'select' : 'pan', selectable.length > 0 && event.shiftKey ? timelineViewStart(event.currentTarget,startMs) + Math.round((event.clientX - rect.left) / rect.width * spanMs) : timelineViewStart(event.currentTarget,startMs)); } }}
    onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel}>
    <TimelineContent>{content}</TimelineContent><TimelineIndicators /></div></div>;
  const closeGap = (left: ReadingTarget, right: ReadingTarget) => {
    try {
      const changed = closeTimelineGap(document, left, right);
      apply({ type: 'replace-document', document: changed }); onError('');
    } catch (cause) { onError(errorMessage(cause)); }
  };
  const trackSlots: LyricTrackSlots = {
karaoke: (visible.karaoke && <KaraokeTrack durationMs={durationMs} startMs={startMs} endMs={endMs} snap={snap} beatGrid={beatGrid} snapBeat={snapBeat} snapToleranceMs={snapToleranceMs} anchors={karaokeAnchors} onError={onError}/>),
line: (visible.line && row('lines', overview.filter(item => !editing || lineLayout.lanes.has(item.id)).map(item => {
      const number = ordinalById.get(item.backgroundOf ?? item.id);
      const background = isBackgroundLine(item) ? ` ${t('outline.background')}` : '';
      return bar({ kind: 'line', lineId: item.id }, t('timeline.lineLabel', { number, background }), item.beginMs!, item.endMs!, false, undefined, `L${number}${background}`);
    }), [], lineLayout.laneCount,t('edit.lineUnit'),'line')),
expanded: (visible.expanded !== false && (<div ref={scrollRef} className={styles.expandedTracks} style={!expandedLines.length ? { display: 'none' } : undefined}><div style={expandedLines.length > 20 ? { height: virtual.getTotalSize(), position: 'relative' } : undefined}>
    {(expandedLines.length > 20 ? virtual.getVirtualItems() : expandedLines.map((line, index) => ({ index, key: line.id, start: 0 }))).map(virtualRow => {
      const item = displayedById.get(expandedLines[virtualRow.index].id)!;
      const label = `L${ordinalById.get(item.backgroundOf ?? item.id)}${isBackgroundLine(item) ? ` ${t('outline.background')}` : ''}`;
      const renderTargets = (name: string, targets: TimelineTarget[]) => {
        const intervals = targets.filter(target => { const value = targetInterval(projection, target); return value && timed(value.beginMs,value.endMs) && (buffered(value.beginMs, value.endMs) || heldTargetIds.includes(targetId(target))); });
        const assigning=stagingTarget&&targets.some(target=>targetId(target)===targetId(stagingTarget));
        if (!intervals.length && !assigning && !interactionLineIds.includes(item.id)) return null;
        const layout = packIntervals(intervals.map(target => { const value = targetInterval(projection, target)!; const [begin, end] = intervalSpan(value.beginMs!, value.endMs!); return { key: targetId(target), beginMs: begin, endMs: end }; }));
        return row(`${label} ${name}`, intervals.map(target => { const value = targetInterval(displayed, target)!; const text = 'text' in value ? value.text : 'reading' in value ? value.reading : ''; return bar(target, t('timeline.itemLabel',{name,text}), value.beginMs!, value.endMs!, false, layout, text); }), targets, layout.laneCount, name);
      };
      const targets = targetsByLine.get(item.id) ?? [];
      return <section key={item.id} data-expanded-line={item.id} data-index={virtualRow.index} ref={expandedLines.length > 20 ? virtual.measureElement : undefined} className={styles.expandedGroup} style={expandedLines.length > 20 ? { position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${virtualRow.start}px)` } : undefined} aria-label={t('timeline.subtracks',{label})}>
        <strong className={styles.groupLabel}>{label}</strong>
        {visible.word && renderTargets(t('selection.word'), targets.filter(target => target.kind === 'word'))}
        {visible.ruby && targets.some(target => target.kind === 'ruby') && renderTargets(t('batch.reading'), targets.filter(target => target.kind === 'ruby'))}
        {visible.romanization && document.translationTracks.map((track,index)=>track.contents.filter(content=>content.lineId===item.id).map(content=>content.kind==='timed'?<div key={content.id} style={{display:'contents'}}>{renderTargets(t('timeline.translationLabel',{language:track.language??t('common.unspecified'),number:index+1}),targets.filter(target=>target.kind==='romanization'&&target.attachment==='translation'&&target.contentId===content.id))}</div>:row(`${item.id}:translation:${track.id}:${content.id}`,contentBar(track.id,content,'translation'),[],1,`${label} ${t('timeline.translationLabel',{language:'',number:index+1})}`)))}
        {visible.romanization && document.romanizationTracks.map((track, index) => track.contents.filter(content => content.lineId === item.id).map(content => content.kind === 'plain' ? row(`${item.id}:romanization:${track.id}:${content.id}`,contentBar(track.id,content),[],1,`${label} ${t('timeline.romanizationLabel',{language:track.language??t('common.unspecified'),number:index+1})}`) : <div key={content.id} style={{ display: 'contents' }}>
          {renderTargets(t('timeline.romanizationLabel',{language:track.language??t('common.unspecified'),number:index+1}), targets.filter(target => target.kind === 'romanization' && target.contentId === content.id))}
          {content.units.some(unit => unit.beginMs === null || unit.endMs === null) && <button data-role="inline" onClick={() => setSelection({ kind: 'romanization-content', lineId: item.id, trackId: track.id, contentId: content.id, ids: [content.id], anchorId: content.id, activeId: content.id })}>{t('timeline.untimedRomanization')}</button>}
        </div>))}
      </section>;
    })}
    </div></div>)),
gap: (visible.gap && line && row('gaps', gaps.map(({ leftTarget: left, rightTarget: right, beginMs, endMs, overlap }) => <button data-role="secondary" disabled={locked} key={`${targetId(left)}:${targetId(right)}`} className={`${styles.gapBar} ${overlap ? styles.overlap : ''}`} style={{ left: pct(beginMs), width: `${Math.max(1, (endMs - beginMs) / spanMs * 100)}%` }} title={overlap ? t('timeline.removeOverlap') : t('timeline.closeGap')} onClick={() => closeGap(left, right)}>{overlap ? t('timeline.overlap') : t('timeline.gap')}</button>),[],1,t('timeline.gap'))),
staging: (visible.staging !== false && <TimelineStaging clearPreview={drag?.clear} onDragTarget={setStagingTarget} document={document} startMs={startMs} endMs={endMs} durationMs={durationMs} snap={snap} beatGrid={beatGrid} snapBeat={snapBeat} snapToleranceMs={snapToleranceMs} anchors={externalAnchors} locked={locked} visible={visible} host={tracksRef} apply={apply} onLocate={onLocate} onError={onError}/>)
  };
  return <div ref={tracksRef} className={renderTracks ? styles.plotArea : styles.tracks} data-timeline-plot-area={renderTracks ? true : undefined} data-editable-timeline aria-label={t('timeline.editable')} tabIndex={-1} onFocusCapture={event => { if (isLyricTimelineTarget(event.target)) area.current = 'timeline'; }}
    onKeyDown={event => { if (isLyricTimelineTarget(event.target) && !event.defaultPrevented && !event.repeat && !event.nativeEvent.isComposing && !shortcutInput(event.target,event.code) && !locked && !dragRef.current) { const action = (['merge', 'split', 'remove'] as const).find(action => matchesBinding(event.nativeEvent, keys[action])); if (action) { event.preventDefault(); event.stopPropagation(); commands.current?.[action](); } } }}
    onCopy={event => { if (!isLyricTimelineTarget(event.target)) return; if ((event.target as Element).closest('input,textarea,[contenteditable="true"]')) return; if (!commands.current?.canCopy || window.getSelection()?.toString()) return; const value = commands.current.copy(); if (value) { event.preventDefault(); event.clipboardData.setData('text/plain', value.text); event.clipboardData.setData('application/x-lazulite-lyric', commands.current.clipboardToken()); } }}
    onCut={event => { if (!isLyricTimelineTarget(event.target)) return; if ((event.target as Element).closest('input,textarea,[contenteditable="true"]')) return; if (!commands.current?.canCopy || window.getSelection()?.toString()) return; const value = commands.current.cut(); if (value) { event.preventDefault(); event.clipboardData.setData('text/plain', value.text); event.clipboardData.setData('application/x-lazulite-lyric', commands.current.clipboardToken()); } }}
    onPaste={event => { if (!isLyricTimelineTarget(event.target)) return; if ((event.target as Element).closest('input,textarea,[contenteditable="true"]')) return; event.preventDefault(); commands.current?.paste(event.clipboardData.getData('application/x-lazulite-lyric') === commands.current.clipboardToken() ? undefined : event.clipboardData.getData('text/plain')); }}>
    {drag?.candidate.error && createPortal(<p role="alert" className={styles.dragError} style={{left:Math.max(8,Math.min(drag.current+12,window.innerWidth-328)),top:Math.min((drag.pointerY??drag.y)+12,window.innerHeight-60)}}>{typeof drag.candidate.error==='string'?drag.candidate.error:formatMessage(drag.candidate.error)}</p>,window.document.body)}
    {menu && !locked && <ContextMenu target={menu.target} x={menu.x} y={menu.y} title={t('timeline.menu')} close={closeMenu} actions={[
      { label: t('common.copy'), disabled: !commands.current?.canCopy, run: () => { commands.current?.copy(); } },
      { label: t('common.cut'), disabled: !commands.current?.canCopy, run: () => { commands.current?.cut(); } },
      { label: t('common.paste'), disabled: !commands.current?.canPaste, run: () => commands.current?.paste() },
      { label:t('timeline.clearTimes'), disabled:!selectionTargets(document,selection).length, run:()=>{try{apply({type:'replace-document',document:clearTimelineTimes(document,selectionTargets(document,selection),editing)});requestFocus(selection,'timeline');}catch(cause){onError(errorMessage(cause));}} },
      { danger:true, label: t('timeline.deleteSelected'), disabled: !selection?.ids.length, run: () => commands.current?.remove() },
    ]} />}
    {renderTracks ? renderTracks(trackSlots) : Object.values(trackSlots)}
  </div>;
}

const t=i18n.t.bind(i18n);
