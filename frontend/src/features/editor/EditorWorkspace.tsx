import { useKaraokePreview } from './useKaraokePreview';
import {sourceDownloadUrl} from '../../adapters/http/client';
import {TopMenu} from './TopMenu';
import { planRubyWrap, timeEnvelope } from '../../domain/lyric-commands';
import { isBrowserRuntime } from '../../adapters/runtime';
import { DesktopOnlyNotice } from '../../shared/DesktopOnlyNotice';
import {quickSplitOptions} from '../../adapters/quick-split';
import {segmentText, distributeSegmentTime, loadSyllableDivider} from '../../domain/segmentation';
import { useSyncStyle } from '../../adapters/sync-style';
import { hasSyncStop, syncUnits as stopUnits } from '../../domain/sync-editing';
import { localAlignmentTargets } from '../../domain/alignment';
import { usePlaybackShortcut, useShortcuts, matchesBinding, shortcutInput, isEditableTextTarget, hasBlockingOverlay } from '../shortcuts';
import {usePreference} from '../../adapters/studio-preferences';
import { message as describeMessage, errorMessage } from '../../domain/messages';
import { i18n, formatMessage } from '../../i18n';
import { useTranslation } from 'react-i18next';
import { ShapeConversionDialog } from './ShapeConversionDialog';
import { projectErrorText } from '../project-error';
import { preferences } from '../../adapters/preferences';
import { recoverSelection, survivingSelection, selectionSelector, focusObject, preserveSelectionOnFocus } from './selection-recovery';
import { SongPartField } from './SongPartField';
import { planSelectionAction, attachmentSelection, attachmentTracks, type SelectionAction } from '../../domain/selection-editing';
import { createProjectDocument, createProjectEditorState, executeProjectCommand } from '../../domain/project-document';
import { CueSlot, CueProperties, KaraokeTools } from '../KaraokeTools';
import type { KaraokeCommand } from '../../domain/karaoke';
import { useNotice, type Notice } from '../../shared/MessageBar';
import { FloatingTrayProvider, useOptionalFloatingTray, useTrayEntry } from '../FloatingTray';
import { AmllSettings } from '../AmllPanel';
import type { ValidationTab } from '../PackagingPanel';
import type { AmllRule } from '../../domain/amll-compatibility';
import { displayLines } from '../../domain/amll-compatibility';
import type { ProjectEditing } from '../../domain/project-editing';
import { SyncLine } from './SyncLine';
import { useSyncProgress } from './sync-progress';
import { useProjectEditing } from './ProjectEditingContext';
import { emptyBeatCount } from '../../domain/project-editing';
import { Icon } from '../../shared/Icon';
import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import { targetId, selectionTargets, targetInterval } from './selection-targets';
import { SelectionProvider, useEditorSelection } from './SelectionContext';
import { flushSync } from 'react-dom';
import { JapaneseRubyDialog } from './JapaneseRubyDialog';
import { DictionaryRubyDialog } from './DictionaryRubyDialog';
import { Select } from '../../shared/Select';
import { useAudioReview } from '../AudioReviewContext';
import { AlignmentPanel, type AlignmentControl } from '../AlignmentPanel';
import { VocalPanel } from '../VocalPanel';
import { VOCAL_LINE_MIME } from '../VocalTracks';
import vocalStyles from '../vocal.module.css';
import type { ProjectDocument, ProjectCommand } from '../../domain/project-document';
import { visibleLineOrdinals, type OutputIssue } from '../../adapters/output-validation';
import { AcquisitionStore } from '../../acquisition-store';
import { useSearchConditions } from '../useSearchConditions';
import { LyricAcquisition } from '../LyricAcquisition';
import { BooleanField, IconButton } from '../../shared/Controls';
import { PackagingPanel } from '../PackagingPanel';
import { RomanizationGenerationDialog } from './RomanizationGenerationDialog';
import { lineStructureIssues } from '../../domain/line-structure';
import { useObjectDrag, type DragSource } from './object-drag';
import type { LyricCommand } from '../../domain/lyric-commands';
import { createLine, createWord, isAttachedBackground, isBackgroundLine, isMainLine, lineText, type LyricDocument, type LyricLine, type LyricWord, translationsForLine } from '../../domain/lyric-document';
import { utf16ToCodePoint } from '../../domain/text-boundaries';
import { copySelection, cutSelection, deleteSelection, invertIds, moveWordsAcrossLine, pastePlain, pasteRich, selectIds, selectionLineId, type EditorClipboard, type EditorSelection } from './editing-actions';
import { LyricList, type ListMemory } from './LyricList';
import { LyricLine as LyricLineView } from './LyricLine';
import { LyricWord as LyricWordView } from './LyricWord';
import { InlineDraft } from './InlineAdd';
import { EmptyBeatField, DraftInput, TimePair } from './EditorFields';
import { ColumnSeparator } from './ColumnSeparator';
import { OutlineRow } from './OutlineRow';
import { COLUMN_LIMITS, COLUMN_STORAGE, readColumnPreferences, renderedColumns, type ColumnPreferences, type ColumnSide } from './column-preferences';
import { EditorMenu } from './EditorMenu';
import { EditorRibbon } from './EditorRibbon';
import { SegmentationPanel } from './SegmentationPanel';
import { BatchToolsPanel } from './BatchToolsPanel';
import { RubyWordEditor } from './RubyWordEditor';
import { TranslationTrackDialog } from './TranslationTrackDialog';
import { TranslationEditor } from './TranslationEditor';
import { RomanizationRow } from './RomanizationRow';
import { LineSplitDialog } from './LineSplitDialog';
import { syncUnits } from '../../domain/sync-editing';
import { SyncPanel } from './SyncPanel';
import { MetadataPanel } from './MetadataPanel';
import {WordProperties} from './WordProperties';
import { SingerSelection } from './SingerSelection';
import { SingerDialog } from './SingerDialog';
import { SettingsDialog, DialogEditingLocked } from './SettingsDialog';
import { clearTimelineTimes } from '../../domain/timeline-editing';
import { ContextMenu, type ContextAction } from '../../shared/ContextMenu';
import { RubyGenerationDialog } from './RubyGenerationDialog';
import type { TransportHandle } from '../MediaTransport';
import type { DownloadFormat } from '../../adapters/lyric-output';
import styles from './semantic-editor.module.css';

const CLIPBOARD_MIME = 'application/x-lazulite-lyric';
const PreviewMode = lazy(() => import('./PreviewMode').then((module) => ({ default: module.PreviewMode })));

type Props = {
  onImportAudio?:()=>void;
  audioImportDisabled?: boolean;
  prepareAudioImport?:RefObject<(()=>boolean)|null>;
  alignment?: AlignmentControl;
  historyVersion?: number;
  project?: ProjectDocument;
  applyProject?: (command: ProjectCommand) => void;
  audioDurationMs?: number;
  sourceAssetId?: string;
  onTimelineHost?: (host: HTMLDivElement | null) => void;
  assignmentError?: { lineId: string; message: string; detail: import('../../domain/messages').Message; objectIds: string[] } | null;
  title: string;
  projectId?: string;
  document: LyricDocument;
  apply: (command: LyricCommand) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  saving?: boolean;
  notices?: (Notice | null)[];
  onSave: () => void;
  saveForPackaging?: () => Promise<{ revision: string; document: LyricDocument; editing?: ProjectEditing } | undefined>;
  selectedLineId?: string | null;
  playheadLineId?: string | null;
  transport?: RefObject<TransportHandle | null>;
};

export function EditorWorkspace(props: Props) {
  usePlaybackShortcut(() => {
    const transport = props.transport?.current;
    if (transport?.isPlaying()) transport.pause();
    else transport?.play();
  });
  useTranslation();
  const shared = useEditorSelection();
  const existingTray = useOptionalFloatingTray();
  const body = shared ? (
    <EditorWorkspaceContent key={props.projectId} {...props} />
  ) : (
    <SelectionProvider>
      <EditorWorkspaceContent key={props.projectId} {...props} />
    </SelectionProvider>
  );
  return existingTray ? body : <FloatingTrayProvider>{body}</FloatingTrayProvider>;
}

// Cached rows keep event functions stable while every invocation reads current state.
function useLiveCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result) {
  const latest = useRef(callback); latest.current = callback;
  return useRef((...args: Args) => latest.current(...args)).current;
}

function EditorWorkspaceContent(props: Props) {
  const keys=useShortcuts();
  const splitBusy=useRef(false);
  const splitVersion=useRef(0);
  useEffect(()=>{splitVersion.current++;},[props.document]);

  useTranslation();
  const editing = useProjectEditing();
  const [syncStyle] = useSyncStyle();
  const audioReview = useAudioReview();
  const { document, apply } = props;
  const searchConditions = useSearchConditions(props.projectId, props.sourceAssetId);
  const [acquisitionStore] = useState(() => new AcquisitionStore());
  useEffect(() => { acquisitionStore.activate(); return () => acquisitionStore.dispose(); }, [acquisitionStore]);
  const { selection, setSelection, area: selectionArea, focusRequest, requestFocus, commands: selectionCommands } = useEditorSelection()!;
  const selectionRef = useRef(selection); selectionRef.current = selection;
  const [syncTargetVersion, setSyncTargetVersion] = useState(0);
  const [clipboard, setClipboard] = useState<EditorClipboard | null>(null);
  const clipboardToken = useRef('');
  const pageRef = useRef<HTMLDivElement>(null);
  const wordInputs = useRef(new Map<string, HTMLInputElement>());
  const [mode, setMode] = useState<'audio' | 'acquire' | 'edit' | 'sync' | 'karaoke' | 'preview' | 'package'>(() => {
    const remembered = props.projectId ? preferences.getItem(`studio:workspace-mode:project:${props.projectId}`) : null;
    if (remembered === 'audio' || remembered === 'acquire' || remembered === 'edit' || remembered === 'karaoke' || remembered === 'sync' || remembered === 'preview' || remembered === 'package') return remembered;
    return props.projectId && !document.lines.some(line => line.words.some(word => word.text.trim())) ? 'acquire' : 'edit';
  });
  useEffect(() => { if (props.projectId) preferences.setItem(`studio:workspace-mode:project:${props.projectId}`, mode); }, [props.projectId, mode]);
  const alignmentRequest = audioReview?.alignmentRequest ?? 0;
  const handledAlignmentRequest = useRef(alignmentRequest);
  useEffect(() => {
    if (alignmentRequest === handledAlignmentRequest.current) return;
    handledAlignmentRequest.current = alignmentRequest;
    if (!audioReview.alignmentScope) setMode('audio');
  }, [alignmentRequest]);
  const [editorDisplay]=usePreference('studio:editor-display','advanced');
  const compact = mode === 'sync' || mode === 'karaoke' || mode === 'edit' && editorDisplay === 'simple';
  const [downloadFormat,setDownloadFormat]=useState<DownloadFormat>();
  const [karaokePreview, setKaraokePreview] = useState(false);
  const [karaokePreviewAutoScroll] = usePreference('studio:karaoke-preview-auto-scroll', true);
  const [karaokeFocusOutput,setKaraokeFocusOutput]=useState<string>();
  const {selectedCue,cueNavigation,selectCue}=useEditorSelection()!;
  const cue=props.project?.karaoke.cues.find(c=>c.id===selectedCue);
  const [validationTab,setValidationTab]=useState<ValidationTab>('lyrics');
  const [focusRule,setFocusRule]=useState<AmllRule>();
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const [columns, setColumns] = useState(readColumnPreferences);
  useEffect(()=>{const sync=()=>setColumns(readColumnPreferences());window.addEventListener('studio-preference-change',sync);return()=>window.removeEventListener('studio-preference-change',sync);},[]);
  const layoutRef = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLElement>(null), inspectorRef = useRef<HTMLElement>(null), mainRef = useRef<HTMLElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(1280);
  useEffect(() => {
    const element = layoutRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setLayoutWidth(element.clientWidth));
    observer.observe(element); return () => observer.disconnect();
  }, [mode]);
  const commitColumns = (next: ColumnPreferences) => { setColumns(next); preferences.setItem(COLUMN_STORAGE, JSON.stringify(next)); };
  const toggleColumn = (side: ColumnSide) => {
    const pane = side === 'outline' ? outlineRef.current : inspectorRef.current;
    if (pane?.contains(pane.ownerDocument.activeElement)) mainRef.current?.focus();
    commitColumns({ ...columns, [`${side}Visible`]: !columns[`${side}Visible`] });
  };
  const layoutColumns = mode === 'audio' ? { ...columns, inspectorVisible: false } : columns;
  const rendered = renderedColumns(layoutColumns, layoutWidth);
  const template = (sizes: { outline: number; inspector: number }) => `${columns.outlineVisible ? `${sizes.outline}px 6px ` : ''}minmax(0, 1fr)${layoutColumns.inspectorVisible ? ` 6px ${sizes.inspector}px` : ''}`;
  const separator = (side: ColumnSide) => {
    const other = side === 'outline' ? 'inspector' : 'outline';
    const maximum = Math.max(COLUMN_LIMITS[side].min, Math.min(COLUMN_LIMITS[side].max, layoutWidth - rendered[other] - (Number(columns.outlineVisible) + Number(layoutColumns.inspectorVisible)) * 6 - 480));
    return <ColumnSeparator side={side} width={rendered[side]} preferredWidth={columns[`${side}Width`]} maximum={maximum}
      onChange={width => {
        // Preview geometry directly; keep the 2000-row editor out of pointermove renders.
        const preview = renderedColumns({ ...layoutColumns, [`${side}Width`]: width }, layoutWidth);
        layoutRef.current!.style.gridTemplateColumns = template(preview);
        return preview[side];
      }}
      onCommit={width => commitColumns({ ...columns, [`${side}Width`]: width })} />;
  };
  const [settingsDialog, setSettingsDialog] = useState<'metadata' | 'singers' | 'tracks' | 'translations' | null>(null);
  const [message, publishMessage] = useNotice();
  const setMessage: typeof publishMessage = useLiveCallback((text,...options) => publishMessage(typeof text==='string' && props.project ? projectErrorText(props.project,text) : text,...options));
  useTrayEntry('editor-message', message ? { kind: 'notice', notice: message } : null);
  useTrayEntry('editor-prop-notice-0', props.notices?.[0] ? { kind: 'notice', notice: props.notices[0] } : null);
  useTrayEntry('editor-prop-notice-1', props.notices?.[1] ? { kind: 'notice', notice: props.notices[1] } : null);
  const [splitWordId, setSplitWordId] = useState<string | null>(null);
  const [batchToolsOpen, setBatchToolsOpen] = useState(false);
  const [rubyShortcut, setRubyShortcut] = useState<{ wordId: string; serial: number; afterRubyId?: string | null } | null>(null);
  const rubyShortcutSerial = useRef(0);
  const [syncEditingId, setSyncEditingId] = useState<string | null>(null);
  const syncDraftCommit = useRef<(() => boolean) | null>(null);
  const finishSyncDraft = () => { let ok = true; flushSync(() => { ok = syncDraftCommit.current?.() ?? true; }); return ok; };
  const [wordDraft, setWordDraft] = useState<{ lineId: string; afterWordId: string | null; serial: number } | null>(null);
  const wordDraftSerial = useRef(0);
  const [rubyWrapDraft, setRubyWrapDraft] = useState<{ lineId: string; wordIds: string[]; selection: EditorSelection; source: LyricDocument; serial: number } | null>(null);
  const rubyWrapSerial = useRef(0);
  const rubyWrapFocus = useRef<EditorSelection | null>(null);
  useLayoutEffect(() => {
    if (rubyWrapDraft || !rubyWrapFocus.current) return;
    const next = rubyWrapFocus.current; rubyWrapFocus.current = null;
    const target = mainRef.current?.querySelector<HTMLElement>(selectionSelector(next));
    if (target) focusObject(target); else requestFocus(next, 'canvas');
  }, [rubyWrapDraft, document]);
  useEffect(() => { setRubyWrapDraft(null); }, [document, mode]);
  const [splitLineId, setSplitLineId] = useState<string | null>(null);
  const [contentTransfer, setContentTransfer] = useState<{ trackId: string; contentId: string; ids: string[]; attachment?: 'translation'; targetLineId: string } | null>(null);
  const [romanizationGeneration, setRomanizationGeneration] = useState<string[] | null>(null);
  const [japaneseRuby, setJapaneseRuby] = useState<string[] | null>(null);
  const [dictionaryRuby, setDictionaryRuby] = useState<string[] | null>(null);
  const [shapeConversion, setShapeConversion] = useState<string[] | null>(null);
  const canvasComposing = useRef(false), editRejected = useRef(false);
  const finishForAudioImport=useLiveCallback(()=>{
    if(canvasComposing.current||!finishSyncDraft())return false;
    flushSync(()=>{const active=window.document.activeElement;if(active instanceof HTMLElement)active.blur();});
    return !editRejected.current&&!pageRef.current?.querySelector('[aria-invalid="true"]');
  });
  useLayoutEffect(()=>{
    const target=props.prepareAudioImport;if(!target)return;
    target.current=finishForAudioImport;return()=>{target.current=null;};
  },[props.prepareAudioImport,finishForAudioImport]);
  const openReadingDialog = (ids: string[], kind: 'japanese' | 'dictionary') => {
    if (canvasComposing.current) { setMessage(describeMessage('editor.finishComposition')); return; }
    flushSync(() => { const active = window.document.activeElement; if (active instanceof HTMLElement) active.blur(); });
    if (editRejected.current || pageRef.current?.querySelector('[aria-invalid="true"]')) { setMessage(describeMessage('editor.fixInput')); return; }
    if (ids.length) (kind === 'japanese' ? setJapaneseRuby : setDictionaryRuby)(ids);
  };
  const openShapeConversion = (ids: string[]) => {
    if (canvasComposing.current) { setMessage(describeMessage('editor.finishComposition')); return; }
    flushSync(() => { const active = window.document.activeElement; if (active instanceof HTMLElement) active.blur(); });
    if (editRejected.current || pageRef.current?.querySelector('[aria-invalid="true"]')) { setMessage(describeMessage('editor.fixInput')); return; }
    if (!finishSyncDraft()) return;
    if (ids.length) setShapeConversion([...ids]);
  };
  const [rubyGeneration, setRubyGeneration] = useState<{ lineIds: string[]; trackId?: string; contentId?: string } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; title: string; actions: ContextAction[]; target: HTMLElement } | null>(null);
  const [locate, setLocate] = useState<{ id: string; serial: number; focus?: string; selector?: string; nearest?: boolean } | null>(null);
  const locateSerial = useRef(0);
  const listMemory = useRef<Record<string, ListMemory>>({});
  const requestLocate = (id: string, focus?: string, options?: { nearest: boolean }) => setLocate({ id, focus, ...options, serial: ++locateSerial.current });
  useEffect(()=>{if(cue && cueNavigation){setMode('karaoke');requestLocate(cue.anchor.lineId,`[data-cue-id="${CSS.escape(cue.id)}"]`);}},[selectedCue,cueNavigation]);
  const pendingFocus = useRef<string | null>(null);
  const previousDocument = useRef(document);
  const pendingRemoval = useRef<{ before: LyricDocument; selection: EditorSelection } | null>(null);
  useLayoutEffect(() => {
    const before = previousDocument.current;
    previousDocument.current = document;
    if (before === document) return;
    const pending = pendingRemoval.current;
    pendingRemoval.current = null;
    const current = pending?.selection ?? selectionRef.current;
    if (!current) return;
    const next = pending ? recoverSelection(pending.before, document, current) : survivingSelection(before, document, current);
    if (pending || next !== current) {
      setSelection(next);
      if (pending || !window.document.activeElement?.isConnected || window.document.activeElement === window.document.body) requestFocus(next);
    }
  }, [document]);
  useEffect(() => {
    if (!focusRequest || focusRequest.area === 'timeline' || focusRequest.selection !== selection) return;
    const next = focusRequest.selection;
    if (!next) { focusObject(mainRef.current!); return; }
    const lineId = selectionLineId(next)!;
    if (focusRequest.area === 'outline') {
      const node = outlineRef.current?.querySelector<HTMLElement>(`[data-line-id="${CSS.escape(lineId)}"] [data-outline-drag]`);
      if (node) { focusObject(node); node.scrollIntoView({ block: 'nearest' }); return; }
    }
    const lineOnly = compact && (next.kind === 'romanization-content' || next.kind === 'romanization-unit');
    if (lineOnly) setSelection({ kind: 'lines', ids: [lineId], anchorId: lineId, activeId: lineId });
    setLocate({ id: lineId, focus: next.kind === 'lines' || lineOnly ? ':scope' : selectionSelector(next), nearest: true, serial: ++locateSerial.current });
  }, [focusRequest, selection]);
  useEffect(()=>{
    const prepare=(event:Event)=>{
      if(canvasComposing.current||!finishSyncDraft()){event.preventDefault();return;}
      flushSync(()=>{const active=window.document.activeElement;if(active instanceof HTMLElement && pageRef.current?.contains(active) && !active.closest('[role="dialog"]'))active.blur();});
      if(editRejected.current||pageRef.current?.querySelector('[aria-invalid="true"]'))event.preventDefault();
    };
    window.addEventListener('studio-editor-display-request',prepare);
    return()=>window.removeEventListener('studio-editor-display-request',prepare);
  },[finishForAudioImport]);
  const previousDisplay=useRef(editorDisplay);
  useLayoutEffect(()=>{
    if(previousDisplay.current===editorDisplay)return;
    previousDisplay.current=editorDisplay;
    if(mode!=='edit')return;
    const current=selectionRef.current;
    if(!current)return;
    const lineId=selectionLineId(current);
    if(!lineId)return;
    const hidden=editorDisplay==='simple'&&(current.kind==='romanization-content'||current.kind==='romanization-unit');
    const next=hidden?{kind:'lines' as const,ids:[lineId],anchorId:lineId,activeId:lineId}:current;
    if(hidden)setSelection(next);
    const target=next.kind==='lines'?':scope':selectionSelector(next);
    setLocate({id:lineId,...(window.document.querySelector('[role="dialog"]')?{selector:target}:{focus:target}),nearest:true,serial:++locateSerial.current});
  },[editorDisplay,mode]);
  const activeLineId = selection ? selectionLineId(selection) : props.selectedLineId;
  const selectedLine = document.lines.find((line) => line.id === activeLineId);
  // The active canvas selection is the single source of the timing target.
  const selectedTargets = useMemo(() => selectionTargets(document, selection), [document, selection]);
  const activePropertyTarget = selectedTargets.find(target => targetId(target) === selection?.activeId);
  const propertyWord = activePropertyTarget && (activePropertyTarget.kind === 'word' || activePropertyTarget.kind === 'ruby')
    ? document.lines.find(line => line.id === activePropertyTarget.lineId)?.words.find(word => word.id === activePropertyTarget.wordId) : undefined;
  const propertyText = activePropertyTarget?.kind === 'ruby' ? propertyWord?.rubyUnits.find(unit => unit.id === activePropertyTarget.rubyId)?.reading : propertyWord?.text;
  const activePropertyInterval = activePropertyTarget && targetInterval(document, activePropertyTarget);
  const syncLine = document.lines.find(line => line.id === activePropertyTarget?.lineId);
  const syncCursor = syncUnits(document, editing, syncLine?.id).find(unit => {
    if (!selection || !selection.ids.includes(selection.activeId)) return false;
    if (selection.kind === 'lines') return unit.lineId === selection.activeId;
    if (selection.kind === 'words') return unit.wordId === selection.activeId;
    if (selection.kind === 'ruby') return unit.rubyUnitId === selection.activeId;
    return false;
  }) ?? null;
  const [syncProgress, setSyncProgress] = useSyncProgress(document, editing, syncCursor, syncTargetVersion, props.historyVersion ?? 0);
  const mainLines = useMemo(() => document.lines.filter((line) => !line.backgroundOf), [document.lines]);
  const ordinalById = useMemo(() => visibleLineOrdinals(document), [document]);
  // Track creation/removal affects every row's new-content target, including empty rows.
  const translationVersion = useRef({ tracks: document.translationTracks, serial: 0 });
  if (translationVersion.current.tracks !== document.translationTracks) translationVersion.current = { tracks: document.translationTracks, serial: translationVersion.current.serial + 1 };
  const attachmentVersions = useMemo(() => {
    const result = new Map<string, unknown[]>();
    for (const [kind, tracks] of [['romanization', document.romanizationTracks], ['translation', document.translationTracks]] as const) {
      tracks.forEach((track, index) => track.contents.forEach(content => {
        const entries = result.get(content.lineId) ?? [];
        entries.push([kind, index, track.id, track.language, 'purpose' in track ? track.purpose : null, content]);
        result.set(content.lineId, entries);
      }));
    }
    return result;
  }, [document.romanizationTracks, document.translationTracks]);
  const selectedTargetsByLine = useMemo(() => {
    const result = new Map<string, string[]>();
    for (const target of selectedTargets) {
      const list = result.get(target.lineId);
      const id = targetId(target);
      if (list) list.push(id);
      else result.set(target.lineId, [id]);
    }
    return result;
  }, [selectedTargets]);
  const ignoredSyncSet = useMemo(() => new Set(editing.ignoredSyncLineIds), [editing.ignoredSyncLineIds]);
  const karaokeLineVersion = useMemo(() => {
    if (mode !== 'karaoke' || !props.project) return null;
    const { cues } = props.project.karaoke;
    const result = new Map<string, { cues: typeof cues; selected: string | null }>();
    for (const cue of cues) {
      const lineId = cue.anchor.lineId;
      const entry = result.get(lineId);
      const selected = cue.id === selectedCue ? cue.id : null;
      if (entry) {
        entry.cues.push(cue);
        if (selected) entry.selected = selected;
      } else {
        result.set(lineId, { cues: [cue], selected });
      }
    }
    return result;
  }, [mode, props.project, selectedCue]);
  const pinnedLineIds = useMemo(
    () => document.lines
      .filter((line) => line.id === rubyWrapDraft?.lineId || line.id === wordDraft?.lineId || line.words.some((word) => word.id === syncEditingId || word.id === rubyShortcut?.wordId || word.rubyUnits.some((unit) => unit.id === syncEditingId)))
      .map((line) => line.id),
    [document.lines, rubyWrapDraft?.lineId, wordDraft?.lineId, syncEditingId, rubyShortcut?.wordId],
  );
  const previousMode = useRef(mode);
  const externalSelection = useRef(props.selectedLineId);
  useEffect(() => {
    const returned = previousMode.current !== mode && (mode === 'edit' || mode === 'sync' || mode === 'karaoke');
    // ProjectEditor derives selectedLineId from this same selection context.
    // Its acknowledgement must not recenter a row under a stationary pointer.
    const external = externalSelection.current !== props.selectedLineId && props.selectedLineId !== selectionLineId(selection);
    previousMode.current = mode; externalSelection.current = props.selectedLineId;
    if (!returned && !external) return;
    // Validation links explicitly request keyboard focus; returning must not supersede them.
    if (returned && locate?.focus) return;
    if (syncDraftCommit.current && !syncDraftCommit.current()) return;
    const target = activePropertyTarget;
    const lineId = target?.lineId ?? (selection?.kind === 'romanization-content' ? selection.lineId : selection ? null : props.selectedLineId);
    if (!lineId || !document.lines.some(line => line.id === lineId)) { setLocate(null); return; }
    const selector = target?.kind === 'word' ? `[data-word-id="${CSS.escape(target.wordId)}"]`
      : target?.kind === 'ruby' ? `[data-ruby-id="${CSS.escape(target.rubyId)}"]`
      : target?.kind === 'romanization' ? `[${target.attachment?'data-translation-unit-id':'data-romanization-unit-id'}="${CSS.escape(target.unitId)}"]` : undefined;
    setLocate({ id: lineId, selector, serial: ++locateSerial.current });
  }, [mode, props.selectedLineId, activePropertyTarget, selection, document]);
  useEffect(() => {
    const pane = outlineRef.current?.querySelector<HTMLElement>(`.${styles.panelBody}`);
    const lineId = activePropertyTarget?.lineId ?? activeLineId;
    const row = lineId && pane?.querySelector<HTMLElement>(`[data-line-id="${CSS.escape(lineId)}"]`);
    if (!pane || !row) return;
    const view = pane.getBoundingClientRect(), box = row.getBoundingClientRect();
    if (box.top < view.top) pane.scrollTop += box.top - view.top;
    else if (box.bottom > view.bottom) pane.scrollTop += box.bottom - view.bottom;
  }, [activePropertyTarget?.lineId, activeLineId, mode, columns.outlineVisible]);
  const mainIds = mainLines.map((line) => line.id);
  const occupiedParents = new Set(document.lines.filter(line => line.backgroundOf && line.id !== selectedLine?.id).map(line => line.backgroundOf));
  const propertyLines = selectedLine?.backgroundOf && !(selection?.kind === 'lines' && selection.ids.includes(selectedLine.id)) ? [selectedLine]
    : selection?.kind === 'lines' && selection.ids.length ? document.lines.filter(line => selection.ids.includes(line.id)) : selectedLine ? [selectedLine] : [];
  const propertyGroups = new Set(propertyLines.map(line=>props.project?.karaoke.lineGroups[line.id]??''));
  const selectedMainLines = propertyLines.filter(isMainLine);
  const selectedWordLineIndexes = selection?.kind === 'words'
    ? document.lines.flatMap((line, index) => line.words.some((word) => selection.ids.includes(word.id)) ? [index] : []) : [];
  const selectLine = useLiveCallback((line: LyricLine, shift: boolean = false, toggle: boolean = false) => {
    if (syncDraftCommit.current && !finishSyncDraft()) return;
    setSyncTargetVersion(value => value + 1);
    const id = line.id;
    const currentSelection = selectionRef.current;
    const previous = currentSelection?.kind === 'lines' ? currentSelection : null;
    const ids = selectIds(displayLines(document,props.project?.lineOrder??[]).map(l => l.id), previous?.ids ?? [], previous?.anchorId ?? id, id, shift, toggle);
    setSelection({ kind: 'lines', ids, anchorId: shift || toggle ? previous?.anchorId ?? id : id, activeId: line.id });
  });
  const selectWord = useLiveCallback((line: LyricLine, word: LyricWord, shift: boolean = false, toggle: boolean = false) => {
    if (syncDraftCommit.current && !finishSyncDraft()) return;
    setSyncTargetVersion(value => value + 1);
    const currentSelection = selectionRef.current;
    const previous = currentSelection?.kind === 'words' ? currentSelection : null;
    const order = displayLines(document, props.project?.lineOrder ?? []).flatMap(item => item.words.map(word => word.id));
    const ids = selectIds(order, previous?.ids ?? [], previous?.anchorId ?? word.id, word.id, shift, toggle);
    setSelection({ kind: 'words', lineId: line.id, ids, anchorId: shift || toggle ? previous?.anchorId ?? word.id : word.id, activeId: word.id });
  });
  const selectRuby = useLiveCallback((line: LyricLine, word: LyricWord, rubyId: string, shift: boolean = false, toggle: boolean = false) => {
    if (syncDraftCommit.current && !finishSyncDraft()) return;
    setSyncTargetVersion(value => value + 1);
    const currentSelection = selectionRef.current;
    const previous = currentSelection?.kind === 'ruby' ? currentSelection : null;
    const order = displayLines(document, props.project?.lineOrder ?? []).flatMap(line => line.words.flatMap(word => word.rubyUnits.map(unit => unit.id)));
    const ids = selectIds(order, previous?.ids ?? [], previous?.anchorId ?? rubyId, rubyId, shift, toggle);
    setSelection({ kind: 'ruby', lineId: line.id, wordId: word.id, ids, anchorId: shift || toggle ? previous?.anchorId ?? rubyId : rubyId, activeId: rubyId });
  });
  const selectRomanizationContent = useLiveCallback((lineId: string, trackId: string, contentId: string, shift: boolean = false, toggle: boolean = false) => {
    if (syncDraftCommit.current && !finishSyncDraft()) return;
    setSyncTargetVersion(value => value + 1);
    const currentSelection = selectionRef.current;
    const previous = currentSelection?.kind === 'romanization-content' && currentSelection.trackId === trackId && currentSelection.lineId === lineId ? currentSelection : null;
    const order = document.romanizationTracks.find((track) => track.id === trackId)?.contents.filter((content) => content.lineId === lineId).map((content) => content.id) ?? [];
    const ids = selectIds(order, previous?.ids ?? [], previous?.anchorId ?? contentId, contentId, shift, toggle);
    setSelection({ kind: 'romanization-content', lineId, trackId, contentId, ids, anchorId: shift || toggle ? previous?.anchorId ?? contentId : contentId, activeId: contentId });
  });
  const selectRomanizationUnit = useLiveCallback((lineId: string, trackId: string, contentId: string, unitId: string, shift: boolean = false, toggle: boolean = false) => {
    if (syncDraftCommit.current && !finishSyncDraft()) return;
    setSyncTargetVersion(value => value + 1);
    const currentSelection = selectionRef.current;
    const previous = currentSelection?.kind === 'romanization-unit' ? currentSelection : null;
    const order = document.romanizationTracks.find(track => track.id === trackId)?.contents.flatMap(content => content.kind === 'timed' ? content.units.map(unit => unit.id) : []) ?? [];
    const ids = selectIds(order, previous?.ids ?? [], previous?.anchorId ?? unitId, unitId, shift, toggle);
    setSelection({ kind: 'romanization-unit', lineId, trackId, contentId, ids, anchorId: shift || toggle ? previous?.anchorId ?? unitId : unitId, activeId: unitId });
  });
  const [focusAgent,setFocusAgent] = useState<string>();
  const locateIssue = (issue: OutputIssue) => {
    if (issue.segmentId) { setMode('audio'); audioReview?.setSelected([issue.segmentId]); return; }
    if(issue.cueId && props.project) { const cue=props.project.karaoke.cues.find(c=>c.id===issue.cueId);if(cue){setMode('karaoke');selectCue(cue.id,cue.anchor.lineId);requestLocate(cue.anchor.lineId,`[data-cue-id="${CSS.escape(cue.id)}"]`);}return;}
    if(issue.karaokeSettings){
      if(issue.lineId){setMode('karaoke');const line=document.lines.find(line=>line.id===issue.lineId);if(line){selectLine(line);setColumns(value=>({...value,inspectorVisible:true}));requestAnimationFrame(()=>inspectorRef.current?.querySelector<HTMLElement>('[data-output-group]')?.focus());}}
      else {setKaraokeFocusOutput(issue.outputIds?.[0]);setMode('package');if(issue.formats?.includes('SUG'))setDownloadFormat('sug');else if(issue.formats?.includes('Nicokara'))setDownloadFormat('nicokara');}
      return;
    }
    if(issue.kind === 'agent') { setMode('edit'); setFocusAgent(issue.agentId); setSettingsDialog('singers'); return; }
    if (issue.kind === 'romanization-content' || issue.kind === 'romanization-unit' || issue.kind === 'translation-content' || issue.kind === 'translation-unit') {
      const tracks = issue.kind.startsWith('translation') ? document.translationTracks : document.romanizationTracks;
      const content = tracks.flatMap(track => track.contents).find(content => content.id === issue.contentId && content.lineId === issue.lineId);
      if (!content || issue.unitId && (content.kind !== 'timed' || !content.units.some(unit => unit.id === issue.unitId))) return;
    }
    const line=document.lines.find(l=>l.id===issue.lineId);
    if(!line)return;
    setMode('edit');
    let focus=':scope';
    if(issue.kind==='word' || issue.kind==='ruby') {
      const word=line.words.find(w=>w.id===issue.wordId); if(!word)return;
      if(issue.rubyId) { selectRuby(line,word,issue.rubyId); focus=`[data-ruby-id="${CSS.escape(issue.rubyId)}"]`; }
      else { selectWord(line,word); focus=`[data-word-id="${CSS.escape(word.id)}"]`; }
    } else if(issue.kind==='romanization-unit') {
      selectRomanizationUnit(line.id,issue.trackId!,issue.contentId!,issue.unitId!);
      focus=`[data-romanization-unit-id="${CSS.escape(issue.unitId!)}"]`;
    } else if(issue.kind==='romanization-content') {
      selectRomanizationContent(line.id,issue.trackId!,issue.contentId!);
      focus=`[data-romanization-content-id="${CSS.escape(issue.contentId!)}"]`;
    } else if (issue.kind === 'translation-content' || issue.kind === 'translation-unit') { const id=issue.unitId??issue.contentId!; setSelection({kind:issue.unitId?'romanization-unit':'romanization-content',attachment:'translation',lineId:line.id,trackId:issue.trackId!,contentId:issue.contentId!,ids:[id],anchorId:id,activeId:id}); focus = issue.unitId ? `[data-translation-unit-id="${CSS.escape(issue.unitId)}"] input` : `[data-translation-id="${CSS.escape(issue.contentId!)}"] :is(input, textarea)`; } else selectLine(line);
    requestLocate(line.id,focus);
  };
  const assignmentIssues: OutputIssue[] = props.assignmentError ? props.assignmentError.objectIds.map(id=>{
    const line=document.lines.find(l=>l.id===props.assignmentError!.lineId);
    const base={lineId:props.assignmentError!.lineId,missing:[],message:props.assignmentError!.message,detail:props.assignmentError!.detail} satisfies Omit<OutputIssue,'kind'>;
    const word=line?.words.find(w=>w.id===id||w.rubyUnits.some(u=>u.id===id));
    if(word){const ruby=word.rubyUnits.find(u=>u.id===id);return {...base,kind:ruby?'ruby':'word',wordId:word.id,...(ruby?{rubyId:ruby.id}:{})} as OutputIssue;}
    for(const track of document.romanizationTracks)for(const content of track.contents)if(content.lineId===line?.id&&content.kind==='timed'&&content.units.some(u=>u.id===id))return {...base,kind:'romanization-unit',trackId:track.id,contentId:content.id,unitId:id} as OutputIssue;
    return {...base,kind:'line'} as OutputIssue;
  }) : [];
  useEffect(()=>{
    if(!props.assignmentError)return;
    const paint=()=>{for(const id of props.assignmentError!.objectIds)for(const attr of ['data-line-id','data-word-id','data-ruby-id','data-romanization-unit-id','data-timeline-key'])globalThis.document.querySelectorAll(`[${attr}="${CSS.escape(id)}"]`).forEach(el=>el.setAttribute('data-assignment-error',''));};
    paint();const observer=new MutationObserver(paint);observer.observe(pageRef.current!,{childList:true,subtree:true});
    return()=>{observer.disconnect();globalThis.document.querySelectorAll('[data-assignment-error]').forEach(el=>el.removeAttribute('data-assignment-error'));};
  },[props.assignmentError,mode]);
  const pendingCue=useRef(false);
  const applyKaraokeCommand = (command:KaraokeCommand) => {
    if(command.kind==='insert')pendingCue.current=true;
    try { props.applyProject?.({type:'karaoke',command}); } catch(error) { setMessage(errorMessage(error)); throw error; }
  };
  const insertKaraoke = (command:KaraokeCommand) => {
    if(command.kind==='insert')pendingCue.current=true;
    try { applyKaraokeCommand(command); } catch { return; }
  };
  const previousCues=useRef(props.project?.karaoke.cues??[]);
  useEffect(()=>{const old=previousCues.current,next=props.project?.karaoke.cues??[];const removed=old.filter(c=>!next.some(n=>n.id===c.id));if(pendingCue.current){const inserted=next.find(c=>!old.some(o=>o.id===c.id));if(inserted)selectCue(inserted.id,inserted.anchor.lineId);pendingCue.current=false;}const removedActive = removed.find(item => item.id === selectedCue); if (removedActive && document.lines.some(line => line.id === removedActive.anchor.lineId)) { const id = removedActive.anchor.lineId; const next: EditorSelection = {kind:'lines',ids:[id],anchorId:id,activeId:id}; setSelection(next); requestFocus(next); } previousCues.current=next;},[props.project]);
  const dispatch = useLiveCallback((command: LyricCommand) => {
    if (props.alignment?.locked) return false;
    try { apply(command); editRejected.current = false; setMessage(''); return true; }
    catch (error) { editRejected.current = true; setMessage(errorMessage(error)); return false; }
  });
  const drag = useObjectDrag(document, pageRef, dispatch, setSelection);
  const displayed = useMemo(() => ({ ...drag.document, lines: displayLines(drag.document, props.project?.lineOrder ?? []) }), [drag.document, props.project?.lineOrder]);
  useKaraokePreview({
    enabled: mode === 'karaoke' && karaokePreview,
    autoScroll: karaokePreviewAutoScroll,
    document,
    cues: props.project?.karaoke.cues,
    mainRef,
    transport: props.transport,
    interactionActive: () => drag.active() || Boolean(pageRef.current?.querySelector('input:focus, textarea:focus, [contenteditable="true"]:focus')) || hasBlockingOverlay(),
    locate: id => requestLocate(id, undefined, { nearest: true }),
  });
  const displayOrder = useMemo(() => displayLines(document, props.project?.lineOrder ?? []), [document, props.project?.lineOrder]);
  const currentSelection = (): EditorSelection | null => selection;
  const copy = (target?: EditorSelection) => {
    const current = target ?? currentSelection();
    if (!current?.ids.length) return null;
    if (!copyAllowed(current)) { setMessage(describeMessage('editor.crossContentCopy')); return null; }
    const next = copySelection(document, current, editing, props.project?.karaoke.lineGroups);
    clipboardToken.current = crypto.randomUUID();
    setClipboard(next);
    setMessage(describeMessage('editor.copied'), 'status', 3000);
    return next;
  };
  const cut = (target?: EditorSelection) => {
    const current = target ?? currentSelection();
    if (!current?.ids.length) return null;
    if (!copyAllowed(current)) { setMessage(describeMessage('editor.crossContentCopy')); return null; }
    const next = copySelection(document, current, editing, props.project?.karaoke.lineGroups);
    const command = cutSelection(document, current);
    pendingRemoval.current = { before: document, selection: current };
    if (dispatch(command)) {
      setClipboard(next);
      clipboardToken.current = crypto.randomUUID();
      return next;
    }
    pendingRemoval.current = null;
    return null;
  };
  const removeSelection = (current = selection) => {
    if (!current?.ids.length) return;
    const command = deleteSelection(document, current);
    pendingRemoval.current = { before: document, selection: current };
    if (!dispatch(command)) pendingRemoval.current = null;
  };
  const paste = (next: EditorClipboard | null, plain?: string, target?: EditorSelection) => {
    if (!next && !plain) return;
    try {
      const result = next ? pasteRich(document, next, target ?? currentSelection()) : pastePlain(document, plain!, target ?? currentSelection());
      if (dispatch(result.command)) setSelection(result.selection);
    } catch (error) { setMessage(errorMessage(error)); }
  };
  const copyAllowed = (current: EditorSelection | null) => current?.kind !== 'romanization-unit' || attachmentTracks(document,current).flatMap(track => track.contents.filter(content => content.kind === 'timed' && content.units.some(unit => current.ids.includes(unit.id)))).length <= 1;
  const canCopySelection = copyAllowed(selection);
  useEffect(() => {
    selectionCommands.current = { copy: () => { try { return copy(); } catch (cause) { setMessage(errorMessage(cause)); return null; } }, cut: () => { try { return cut(); } catch (cause) { setMessage(errorMessage(cause)); return null; } }, merge: () => { if (!selection || props.alignment?.locked || drag.active()) return; const action = selectionAction(selection,'merge',t('editor.merge')); if (action.disabled) setMessage(action.reason ?? ''); else action.run(); }, split: () => { if (selection && !props.alignment?.locked && !drag.active()) void quickSplit(selection); }, remove: target => removeSelection(target), paste: text => paste(text ? null : clipboard, text), canCopy: Boolean(selection?.ids.length) && canCopySelection, canPaste: Boolean(clipboard), clipboardToken: () => clipboardToken.current, openContext };
  });
  const selectAll = (invert: boolean) => {
    if (selection?.kind === 'ruby') {
      const order = document.lines.find((line) => line.id === selection.lineId)?.words.find((word) => word.id === selection.wordId)?.rubyUnits.map((unit) => unit.id) ?? [];
      const ids = invert ? invertIds(order, selection.ids) : order;
      setSelection({ ...selection, ids, anchorId: ids[0] ?? '', activeId: ids.at(-1) ?? '' });
    } else if (selection?.kind === 'romanization-unit') {
      const order = attachmentTracks(document,selection).find(track => track.id === selection.trackId)?.contents.flatMap(content => content.kind === 'timed' ? content.units.map(unit => unit.id) : []) ?? [];
      const ids = invert ? invertIds(order, selection.ids) : order;
      setSelection({ ...selection, ids, anchorId: ids[0] ?? '', activeId: ids.at(-1) ?? '' });
    } else if (selection?.kind === 'romanization-content') {
      const order = attachmentTracks(document,selection).find((track) => track.id === selection.trackId)?.contents.filter((content) => content.lineId === selection.lineId).map((content) => content.id) ?? [];
      const ids = invert ? invertIds(order, selection.ids) : order;
      setSelection({ ...selection, ids, anchorId: ids[0] ?? '', activeId: ids.at(-1) ?? '' });
    } else if (selection?.kind === 'words') {
      const order = document.lines.flatMap((line) => line.words.map((word) => word.id));
      const ids = invert ? invertIds(order, selection.ids) : order;
      setSelection({ ...selection, ids, anchorId: ids[0] ?? '', activeId: ids.at(-1) ?? '' });
    } else {
      const ids = invert ? invertIds(mainIds, selection?.kind === 'lines' ? selection.ids : []) : mainIds;
      setSelection({ kind: 'lines', ids, anchorId: ids[0] ?? '', activeId: ids.at(-1) ?? '' });
    }
  };
  const moveSelectedWords = (direction: -1 | 1) => {
    if (selection?.kind !== 'words' || !selection.ids.length) return;
    if(selectedWordLineIndexes.length!==1){setMessage(describeMessage('editor.moveTargetRequired'));return;}
    const edge = direction < 0 ? Math.min(...selectedWordLineIndexes) : Math.max(...selectedWordLineIndexes);
    const target = document.lines[edge + direction];
    if (!target) return;
    try {
      if (dispatch(moveWordsAcrossLine(document, selection, target.id))) {
        setSelection({ ...selection, lineId: target.id });
      }
    } catch (error) { setMessage(errorMessage(error)); }
  };
  const pointerSource = (element: Element): DragSource | null => {
    const lineId = element.closest<HTMLElement>('[data-line-id]')?.dataset.lineId;
    if (!lineId) return null;
    const romanContentId = element.closest<HTMLElement>('[data-romanization-content-id]')?.dataset.romanizationContentId;
    const romanUnitId = element.closest<HTMLElement>('[data-romanization-unit-id]')?.dataset.romanizationUnitId;
    if (romanContentId) {
      const track = document.romanizationTracks.find((item) => item.contents.some((content) => content.id === romanContentId));
      if (!track) return null;
      return romanUnitId ? { kind: 'romanization-unit', lineId, trackId: track.id, contentId: romanContentId, unitId: romanUnitId }
        : { kind: 'romanization-content', lineId, trackId: track.id, contentId: romanContentId };
    }
    const wordId = element.closest<HTMLElement>('[data-word-id]')?.dataset.wordId;
    const rubyId = element.closest<HTMLElement>('[data-ruby-id]')?.dataset.rubyId;
    if (rubyId && wordId) return { kind: 'ruby', lineId, wordId, rubyId };
    if (wordId) return { kind: 'word', lineId, wordId };
    const line = document.lines.find((item) => item.id === lineId);
    return { kind: 'line', lineId: line?.backgroundOf ?? lineId };
  };
  const moveLine = (line: LyricLine, direction: -1 | 1) => {
    const index = mainLines.findIndex((item) => item.id === line.id);
    if (line.backgroundOf || index + direction < 0 || index + direction >= mainLines.length) return;
    dispatch({ type: 'move-line', lineId: line.id, afterLineId: direction < 0 ? mainLines[index - 2]?.id ?? null : mainLines[index + 1].id });
  };
  const moveWord = (line: LyricLine, word: LyricWord, direction: -1 | 1) => {
    const index = line.words.findIndex((item) => item.id === word.id);
    if (index + direction < 0 || index + direction >= line.words.length) return;
    dispatch({ type: 'move-word', lineId: line.id, wordId: word.id, toLineId: line.id, afterWordId: direction < 0 ? line.words[index - 2]?.id ?? null : line.words[index + 1].id });
  };
  const startWordDraft = useLiveCallback((lineId: string, afterWordId: string | null) => {
    setWordDraft({ lineId, afterWordId, serial: ++wordDraftSerial.current });
    requestLocate(lineId, '[data-word-draft] input');
  });
  const renderWordDraft = (line: LyricLine, afterWordId: string | null) => wordDraft?.lineId === line.id && wordDraft.afterWordId === afterWordId &&
    <span data-word-draft key={`draft-${wordDraft.serial}`}><InlineDraft label={t('editor.addWord')} close={() => setWordDraft(null)} commit={text => {
      const word = createWord(text);
      if (!dispatch({ type: 'insert-word', lineId: line.id, afterWordId, word })) return false;
      setSelection({ kind: 'words', lineId: line.id, ids: [word.id], anchorId: word.id, activeId: word.id });
      requestLocate(line.id, `[data-word-id="${word.id}"]${compact ? '' : ' input[data-editor-field="word"]'}`);
      return true;
    }} /></span>;
  const wrapRubyAction = (current: EditorSelection): ContextAction => {
    let reason: string | undefined;
    try {
      if (current.kind !== 'words') throw new Error(t('rubyWrap.continuous'));
      planRubyWrap(document, current.lineId, current.ids);
    } catch (cause) { reason = formatMessage(errorMessage(cause)); }
    return { id: 'wrap-ruby', label: t('rubyWrap.action'), disabled: !!reason, reason, run: () => {
      if (current.kind !== 'words' || props.alignment?.locked || drag.active()) return;
      rubyWrapCommitted.current = false;
      setRubyWrapDraft({ lineId: current.lineId, wordIds: [...current.ids], selection: current, source: document, serial: ++rubyWrapSerial.current });
      requestLocate(current.lineId, '[data-ruby-wrap-draft] input[data-editor-field="word"]');
    } };
  };
  const renderWrappedWord = (line: LyricLine, word: LyricWord) => {
    const draft = rubyWrapDraft;
    if (!draft || draft.source !== document || draft.lineId !== line.id || !draft.wordIds.includes(word.id)) return undefined;
    const plan = planRubyWrap(document, draft.lineId, draft.wordIds);
    if (word.id !== plan.words[0].id) return null;
    const preview: LyricWord = { ...createWord('', `ruby-wrap-${draft.serial}`), rubyUnits: plan.units, ...timeEnvelope(plan.units) };
    const close = () => {
      setRubyWrapDraft(null);
      if (!rubyWrapCommitted.current) { setSelection(draft.selection); rubyWrapFocus.current = draft.selection; }
    };
    return <div key={`wrap-${draft.serial}`} data-ruby-wrap-draft onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
      <LyricWordView id={preview.id} selected onSelect={() => {}}>
        <RubyWordEditor readOnly lineId={line.id} word={preview} selectedRubyIds={[]} onSelectRuby={() => {}} apply={() => false}/>
        <div className={styles.wordMain}><DraftInput autoFocus field="word" value="" label={t('rubyWrap.textRequired')} onCancel={close} onCommit={text => {
          if (!text.trim()) { close(); return; }
          const wordId = crypto.randomUUID();
          if (!dispatch({ type: 'wrap-words-ruby', lineId: draft.lineId, wordIds: draft.wordIds, wordId, text })) return;
          rubyWrapCommitted.current = true;
          const next: EditorSelection = {kind:'words',lineId:line.id,ids:[wordId],anchorId:wordId,activeId:wordId};
          setSelection(next); rubyWrapFocus.current = next;
          close();
        }}/></div>
        <TimePair readOnly begin={preview.beginMs} end={preview.endMs} label={t('rubyWrap.textRequired')} onCommit={() => {}}/>
      </LyricWordView>
    </div>;
  };
  const rubyWrapCommitted = useRef(false);
  const selectionAction = (current: EditorSelection, action: SelectionAction, label: string): ContextAction => {
    const plan = () => {
      const command = planSelectionAction(document, current, action, editing);
      const project = props.project ?? { ...createProjectDocument(document), editing };
      const next = executeProjectCommand(createProjectEditorState(project), { type: 'lyrics', command }).present;
      return { command, next };
    };
    try { plan(); } catch (cause) { return { id: action, label, disabled: true, reason: formatMessage(errorMessage(cause)), run: () => {} }; }
    return { id: action, label, reason: action === 'redistribute' ? t('editor.rubyScope') : undefined, run: () => {
      try {
        const {command,next} = plan();
        if (!dispatch(command)) return;
        if (action === 'merge') {
          let id: string, lineId: string;
          if (current.kind === 'lines') { const line=next.lyrics.lines.find(line=>current.ids.includes(line.id))!; id=line.id; lineId=id; }
          else if (current.kind === 'words' || current.kind === 'ruby') { const line=next.lyrics.lines.find(line=>line.words.some(word=>current.kind==='words'?current.ids.includes(word.id):word.rubyUnits.some(unit=>current.ids.includes(unit.id))))!; lineId=line.id; id=current.kind==='words'?line.words.find(word=>current.ids.includes(word.id))!.id:line.words.flatMap(word=>word.rubyUnits).find(unit=>current.ids.includes(unit.id))!.id; }
          else { const tracks=attachmentTracks(next.lyrics,current); const content=tracks.flatMap(track=>track.contents).find(content=>current.kind==='romanization-content'?current.ids.includes(content.id):content.kind==='timed'&&content.units.some(unit=>current.ids.includes(unit.id)))!; lineId=content.lineId; id=current.kind==='romanization-content'?content.id:content.kind==='timed'?content.units.find(unit=>current.ids.includes(unit.id))!.id:''; }
          const selected = { ...current, ids:[id], activeId:id, anchorId:id, ...(current.kind==='lines'?{}:{lineId}), ...(current.kind==='romanization-content'?{contentId:id}:{}) };
          setSelection(selected);
          const attr=current.kind==='lines'?'data-line-id':current.kind==='words'?'data-word-id':current.kind==='ruby'?'data-ruby-id':current.attachment==='translation'?current.kind==='romanization-content'?'data-translation-id':'data-translation-unit-id':current.kind==='romanization-content'?'data-romanization-content-id':'data-romanization-unit-id';
          requestLocate(lineId,`[${attr}="${CSS.escape(id)}"]${current.kind==='words'&&!compact?' input[data-editor-field="word"]':current.kind==='ruby'&&!compact?' input':''}`);
        }
      } catch(cause) { setMessage(errorMessage(cause)); }
    } };
  };
  const quickSplit = async (current:EditorSelection) => {
    if(splitBusy.current)return;
    const version=splitVersion.current;
    try {
      if(current.kind==='words') {
        if(current.ids.length!==1)throw new Error(t('editor.singleRequired'));
        const line=document.lines.find(line=>line.id===current.lineId);
        const word=line?.words.find(word=>word.id===current.ids[0]);
        if(!line||!word)return;
        if(word.rubyUnits.length){setSplitWordId(word.id);return;}
        if(word.obscene||emptyBeatCount(editing,word.id))throw new Error(t(word.obscene?'segment.blockObscene':'segment.blockBeat'));
        if(Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(word.text)).length<2)throw new Error(t('shortcuts.cannotSplit'));
        const options=quickSplitOptions();
        splitBusy.current=true;
        const divide=options.western==='syllable'?await loadSyllableDivider(options.language):undefined;
        if(version!==splitVersion.current)return;
        const parts=segmentText(word.text,options,divide);
        if(parts.length<2){setSplitWordId(word.id);return;}
        dispatch({type:'segment-words',changes:[{lineId:line.id,wordId:word.id,words:distributeSegmentTime(word,parts,options.punctuationWeight,editing)}]});
      } else if(current.kind==='lines') {
        if(current.ids.length!==1)throw new Error(t('editor.singleRequired'));
        const line=document.lines.find(line=>line.id===current.ids[0]);
        if(!line)return;
        if(line.backgroundOf||line.words.length<2)throw new Error(t('shortcuts.cannotSplit'));
        setSplitLineId(line.id);
      } else if(current.kind==='ruby') {
        const mora=selectionAction(current,'mora',t('editor.splitBeats'));
        if(!mora.disabled){mora.run();return;}
        if(current.ids.length!==1)throw new Error(t('shortcuts.cannotSplit'));
        const word=document.lines.find(line=>line.id===current.lineId)?.words.find(word=>word.id===current.wordId);
        const unit=word?.rubyUnits.find(unit=>unit.id===current.ids[0]);
        if(!word||!unit)return;
        const parts=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(unit.reading),item=>item.segment);
        if(parts.length<2)throw new Error(t('shortcuts.cannotSplit'));
        dispatch({type:'split-ruby',lineId:current.lineId,wordId:word.id,rubyId:unit.id,at:Array.from(parts.slice(0,Math.floor(parts.length/2)).join('')).length});
      } else {
        if(current.ids.length!==1)throw new Error(t('editor.singleRequired'));
        const action=selectionAction(current,current.kind==='romanization-unit'?'split':'tokenize',t('editor.splitUnit'));
        if(action.disabled)throw new Error(action.reason);
        action.run();
      }
    } catch(cause){setMessage(errorMessage(cause));}
    finally{splitBusy.current=false;}
  };
  const openContext = (target: HTMLElement, x: number, y: number) => {
    selectionArea.current = target.closest('[data-editable-timeline]') ? 'timeline' : outlineRef.current?.contains(target) ? 'outline' : 'canvas';
    const cueNode=target.closest<HTMLElement>('[data-cue-id]');
    if(cueNode) {
      const cue=props.project?.karaoke.cues.find(cue=>cue.id===cueNode.dataset.cueId);
      if(!cue)return false;
      selectCue(cue.id,cue.anchor.lineId,false);
      setContextMenu({x,y,target:cueNode,title:t('editor.cueActions'),actions:[{id:'delete-cue',danger:true,label:t('editor.deleteCue'),run:()=>insertKaraoke({kind:'remove',id:cue.id})}]});return true;
    }
    const beat = target.closest<HTMLElement>('[data-beat-owner]');
    if (mode === 'sync' && beat) {
      const id = beat.dataset.beatOwner!, kind = beat.dataset.beatKind as 'word' | 'ruby', count = emptyBeatCount(editing, id);
      const change = (count: number) => dispatch({ type: 'set-empty-beat', id, kind, count });
      setContextMenu({ x, y, target: beat, title: t(syncStyle === 'sug' ? 'editor.innerBeats' : 'editor.emptyBeats'), actions: [
        { label: t(syncStyle === 'sug' ? 'editor.increaseInnerBeats' : 'editor.increaseBeats'), disabled: count >= 32, run: () => change(count + 1) },
        { label: t(syncStyle === 'sug' ? 'editor.decreaseInnerBeats' : 'editor.decreaseBeats'), disabled: count === 0, run: () => change(count - 1) },
        { label: t(syncStyle === 'sug' ? 'editor.clearInnerBeats' : 'editor.clearBeats'), disabled: count === 0, run: () => change(0) },
      ] }); return true;
    }
    const rubyId = target.closest<HTMLElement>('[data-ruby-id]')?.dataset.rubyId;
    const translationId = target.closest<HTMLElement>('[data-translation-id]')?.dataset.translationId;
    const contentId = translationId ?? target.closest<HTMLElement>('[data-romanization-content-id]')?.dataset.romanizationContentId;
    const unitId = translationId ? target.closest<HTMLElement>('[data-translation-unit-id]')?.dataset.translationUnitId : target.closest<HTMLElement>('[data-romanization-unit-id]')?.dataset.romanizationUnitId;
    const wordId = target.closest<HTMLElement>('[data-word-id]')?.dataset.wordId;
    const lineId = target.closest<HTMLElement>('[data-line-id]')?.dataset.lineId;
    const line = document.lines.find(item=>item.id===lineId);
    if(!line)return false;
    const word=line.words.find(item=>item.id===wordId);
    let hit: EditorSelection;
    if(contentId) {
      const attachment=translationId?'translation' as const:undefined;
      const track=attachmentTracks(document,{attachment}).find(track=>track.contents.some(content=>content.id===contentId));
      if(!track)return false;
      const id=unitId??contentId;
      hit={kind:unitId?'romanization-unit':'romanization-content',attachment,trackId:track.id,contentId,lineId:line.id,ids:[id],activeId:id,anchorId:id};
    } else if(rubyId&&word) hit={kind:'ruby',lineId:line.id,wordId:word.id,ids:[rubyId],activeId:rubyId,anchorId:rubyId};
    else if(word)hit={kind:'words',lineId:line.id,ids:[word.id],activeId:word.id,anchorId:word.id};
    else hit={kind:'lines',ids:[line.id],activeId:line.id,anchorId:line.id};
    const effective: EditorSelection=selection?.kind===hit.kind&&selection.ids.includes(hit.activeId)?{...selection,...hit,ids:selection.ids,anchorId:selection.anchorId}:hit;
    const multiple=effective.ids.length>1;
    const single = (id: string,label:string,run:()=>void,reason=t('editor.singleRequired')): ContextAction => ({id,label,run,disabled:multiple,reason:multiple?reason:undefined});
    let title=t('editor.lineActions');
    const actions: ContextAction[]=[];
    if ((effective.kind === 'lines' || effective.kind === 'words') && props.alignment) {
      const scope = localAlignmentTargets(document,effective.kind,effective.ids);
      const enabled = scope.ids.length >= 1 && scope.beginMs !== null && scope.endMs !== null && scope.beginMs < scope.endMs;
      actions.push({id:'local-alignment',label:t('alignment.local'),disabled:!enabled,reason:enabled?undefined:t('alignment.localRangeRequired'),run:()=>audioReview.requestAlignmentOpen({scopeIds:scope.ids,envelopeIds:scope.envelopeIds})});
    }
    if (mode === 'sync' && (effective.kind === 'words' || effective.kind === 'ruby')) {
      actions.push(selectionAction(effective,'beat',t(syncStyle === 'sug' ? 'editor.addInnerBeats' : 'editor.addBeats')));
      const selectedUnits = stopUnits(document, editing, undefined, [], true).filter(unit => effective.ids.includes(effective.kind === 'words' ? unit.wordId : unit.rubyUnitId ?? ''));
      const allStops = selectedUnits.length > 0 && selectedUnits.every(unit => hasSyncStop(document, editing, unit));
      if (syncStyle === 'sug') actions.push({id:'sync-stop',label:t(allStops?'sync.removeStop':'sync.addStop'),disabled:!selectedUnits.length,run:()=>dispatch({type:'batch',commands:selectedUnits.map(unit=>({type:'set-sync-stop',id:unit.rubyUnitId??unit.wordId,kind:unit.rubyUnitId?'ruby':'word',stop:!allStops}))})});
    }
    if(effective.kind==='ruby'&&word) {
      title=t('editor.rubyActions');
      actions.push(single('insert-ruby',t('editor.addReading'),()=>setRubyShortcut({wordId:word.id,afterRubyId:rubyId,serial:++rubyShortcutSerial.current})),
        selectionAction(effective,'merge',t('editor.merge')),selectionAction(effective,'mora',t('editor.splitBeats')),selectionAction(effective,'redistribute',t('editor.redistributeReading')));
      const unit=word.rubyUnits.find(unit=>unit.id===rubyId)!;
      actions.push({...single('split-ruby',t('editor.splitReading'),()=>dispatch({type:'split-ruby',lineId:line.id,wordId:word.id,rubyId:unit.id,at:Math.floor(Array.from(unit.reading).length/2)})),disabled:multiple||Array.from(unit.reading).length<2});
    } else if(effective.kind==='words'&&word) {
      title=t('editor.wordActions');
      if (selectionArea.current === 'canvas') actions.push(wrapRubyAction(effective));
      const index=line.words.indexOf(word);
      actions.push({id:'insert-before',label:t('editor.insertWordBefore'),run:()=>startWordDraft(line.id,line.words[index-1]?.id??null)},{id:'insert-after',label:t('editor.insertWordAfter'),run:()=>startWordDraft(line.id,word.id)},
        single('split-word',t('editor.splitWord'),()=>setSplitWordId(word.id)),selectionAction(effective,'merge',t('editor.merge')));
      actions.push(single('add-ruby',t('editor.addRuby'),()=>setRubyShortcut({wordId:word.id,serial:++rubyShortcutSerial.current})),selectionAction(effective,'redistribute',t('editor.redistributeReading')));
    } else if(effective.kind==='lines') {
      const parent=line.backgroundOf??line.id;
      actions.push({id:'shape-conversion',label:t('editor.shape'),run:()=>openShapeConversion(effective.ids)}, {id:'dictionary-ruby',label:t('editor.dictionaryRuby'),run:()=>openReadingDialog(effective.ids, 'dictionary')},
        {id:'generate-ruby',label:t('editor.japaneseRuby'),run:()=>openReadingDialog(effective.ids, 'japanese')},
        {id:'insert-before',label:t('editor.insertLineBefore'),run:()=>dispatch({type:'insert-line',afterLineId:mainLines[mainLines.findIndex(item=>item.id===parent)-1]?.id??null})},
        {id:'insert-after',label:t('editor.insertLineAfter'),run:()=>dispatch({type:'insert-line',afterLineId:parent})},
        {id:'roman-to-ruby',label:t('editor.rubyFromRomanization'),run:()=>setRubyGeneration({lineIds:effective.ids})},
        {id:'generate-roman',label:t('editor.romanize'),run:()=>setRomanizationGeneration(effective.ids)},
        single('insert-word',t('editor.addWord'),()=>startWordDraft(line.id,line.words.at(-1)?.id??null)),
        {...single('split-line',t('editor.splitLine'),()=>setSplitLineId(line.id)),disabled:multiple||isBackgroundLine(line)||line.words.length<2,reason:multiple?t('editor.singleSplit'):lineStructureIssues(document,line).map(formatMessage).join(t('notice.separator'))},
        selectionAction(effective,'merge',t('editor.merge')));
      if(mode==='karaoke'&&props.project) {
        const count=props.project.karaoke.cues.filter(cue=>effective.ids.includes(cue.anchor.lineId)).length;
        actions.push({id:'clear-cues',danger:true,label:multiple?t('editor.clearSelectedCues'):t('editor.clearLineCue'),disabled:!count,reason:count?t('editor.clearCueCount',{count}):t('editor.noSelectedCues'),run:()=>applyKaraokeCommand({kind:'remove-lines',lineIds:effective.ids})});
      }
    } else if(effective.kind==='romanization-content'||effective.kind==='romanization-unit') {
      const translated=effective.attachment==='translation';
      title=translated?t('editor.translationActions'):t('editor.romanizationActions');
      actions.push(selectionAction(effective,'merge',t('editor.merge')),selectionAction(effective,'previous',t('editor.moveEarlier')),selectionAction(effective,'next',t('editor.moveLater')));
      if(effective.kind==='romanization-unit')actions.push(selectionAction(effective,'split',t('editor.splitUnit')));
      if(effective.kind==='romanization-content') {
        actions.push(selectionAction(effective,'tokenize',t('editor.segmentAndTime')));
        let reason: string|undefined;
        try { attachmentSelection(document,effective); } catch(cause) {reason=formatMessage(errorMessage(cause));}
        actions.push({id:'transfer',label:t('editor.moveToLine'),disabled:!!reason||document.lines.length<2,reason,run:()=>setContentTransfer({trackId:effective.trackId,contentId:effective.contentId,ids:effective.ids,attachment:effective.attachment,targetLineId:document.lines.find(item=>item.id!==line.id)?.id??''})});
        if(!translated)actions.push(single('roman-to-ruby',t('editor.rubyFromRomanization'),()=>setRubyGeneration({lineIds:[line.id],trackId:effective.trackId,contentId:effective.contentId}),t('editor.singleOverwrite')));
      }
      const tracks=attachmentTracks(document,effective), index=tracks.findIndex(track=>track.id===effective.trackId);
      const resolved=tracks.flatMap(track=>track.contents.flatMap(content=>effective.kind==='romanization-content'?(effective.ids.includes(content.id)?[track.id]:[]):content.kind==='timed'?content.units.filter(unit=>effective.ids.includes(unit.id)).map(()=>track.id):[]));
      const sameTrack=resolved.length===effective.ids.length&&new Set(resolved).size===1;
      actions.push({id:'manage-track',label:t('editor.manageTracks'),disabled:!sameTrack,reason:!sameTrack?t('editor.sameTrack'):undefined,run:()=>setSettingsDialog(translated?'translations':'tracks')});
      for(const direction of [-1,1] as const) actions.push({id:direction<0?'track-previous':'track-next',label:direction<0?t('editor.trackEarlier'):t('editor.trackLater'),disabled:!sameTrack||index+direction<0||index+direction>=tracks.length,reason:!sameTrack?t('editor.sameTrack'):index+direction<0||index+direction>=tracks.length?t('editor.trackBoundary'):undefined,run:()=>{
        if(!translated)dispatch({type:'move-romanization-track',trackId:effective.trackId,direction});
        else {const ordered=document.translationTracks.slice(); const [track]=ordered.splice(index,1);ordered.splice(index+direction,0,track);dispatch({type:'set-translation-tracks',source:document.translationTracks,tracks:ordered});}
      }});
    }
    const clearTargets=selectionTargets(document,effective);
    if(clearTargets.some(target=>{const value=targetInterval(document,target);return value?.beginMs!==null||value?.endMs!==null;})) actions.push({id:'clear-times',label:t('timeline.clearTimes'),run:()=>{try{if(dispatch({type:'replace-document',document:clearTimelineTimes(document,clearTargets,editing)}))requestFocus(effective,selectionArea.current);}catch(cause){setMessage(errorMessage(cause));}}});
    const noun=effective.kind==='lines'?t('selection.line'):effective.kind==='words'?t('selection.word'):effective.kind==='ruby'?t('editor.reading'):effective.kind==='romanization-content'?t('editor.content'):t('editor.unit');
    actions.push({id:'delete',danger:true,label:multiple?t('editor.deleteSelected',{kind:noun,count:effective.ids.length}):t('editor.deleteObject',{kind:noun}),run:()=>removeSelection(effective)});
    const shared: ContextAction[] = [
      { label: t('common.copy'), disabled: !copyAllowed(effective), run: () => { copy(effective); } },
      { label: t('common.cut'), disabled: !copyAllowed(effective), run: () => { cut(effective); } },
      { label: t('common.paste'), disabled: !clipboard, run: () => paste(clipboard, undefined, effective) },
    ];
    setSelection(effective);
    setContextMenu({ x, y, title, actions: [...shared, ...actions], target: target.closest<HTMLElement>('[data-translation-unit-id], [data-translation-id], [data-ruby-id], [data-romanization-unit-id], [data-romanization-content-id], [data-word-id], [data-line-id]') ?? target });
    return true;
  };
  const ownsSelection = (target: EventTarget) => {
    if ((mode !== 'edit' && mode !== 'sync' && mode !== 'karaoke') || !selection?.ids.length || isEditableTextTarget(target)) return false;
    if (!(target instanceof Element) || target.closest('[role="dialog"], [role="menu"]')) return false;
    return Boolean(outlineRef.current?.contains(target) || mainRef.current?.contains(target));
  };
  const ownsClipboard = (target: EventTarget) => ownsSelection(target) && !window.getSelection()?.toString();
  useEffect(() => { setContextMenu(null); }, [document, props.alignment?.locked]);
  const closeContext = () => setContextMenu(null);
  const navigateWord = (wordId: string, direction: -1 | 1) => {
    const order = document.lines.flatMap((line) => line.words.map((word) => ({ lineId: line.id, wordId: word.id })));
    const target = order[order.findIndex((item) => item.wordId === wordId) + direction];
    if (!target) return;
    const line = document.lines.find(line => line.id === target.lineId)!;
    selectWord(line, line.words.find(word => word.id === target.wordId)!);
    const input = wordInputs.current.get(target.wordId);
    if (input) input.focus();
    else {
      pendingFocus.current = target.wordId;
      requestLocate(target.lineId);
    }
  };
  const wordView = (line: LyricLine, word: LyricWord) => <LyricWordView key={word.id} id={word.id} placeholder={drag.isPlaceholder('word', word.id)}
    selected={selection?.kind === 'words' && selection.ids.includes(word.id)}
    onSelect={(shift, toggle) => selectWord(line, word, shift, toggle)}>
    <RubyWordEditor lineId={line.id} word={word} placeholderIds={drag.placeholders?.kind === 'ruby' ? drag.placeholders.ids : undefined} selectedRubyIds={selection?.kind === 'ruby' ? selection.ids : []}
      onSelectRuby={(rubyId, shift, toggle) => selectRuby(line, word, rubyId, shift, toggle)} apply={dispatch}
      requestAddSerial={rubyShortcut?.wordId === word.id ? rubyShortcut.serial : undefined} requestAfterRubyId={rubyShortcut?.wordId === word.id ? rubyShortcut.afterRubyId : undefined} />
    <div className={styles.wordMain}>
      <DraftInput field="word" value={word.text} label={t('editor.wordLabel',{text:word.text})} onFocus={() => selectWord(line, word)}
        onCommit={(text) => {
          const shortcut = text.endsWith('|');
          const next = shortcut ? text.slice(0, -1) : text;
          if (!next) { editRejected.current = true; setMessage(describeMessage('editor.textRequired')); return; }
          if ((next === word.text || dispatch({ type: 'edit-word', lineId: line.id, wordId: word.id, text: next })) && shortcut) setRubyShortcut({ wordId: word.id, serial: ++rubyShortcutSerial.current });
        }}
        onSplit={(at, draft) => dispatch({ type: 'batch', commands: [
          { type: 'edit-word', lineId: line.id, wordId: word.id, text: draft },
          { type: 'split-word', lineId: line.id, wordId: word.id, at: utf16ToCodePoint(draft, at) },
        ] })}
        onMove={(direction) => moveWord(line, word, direction)} onNavigate={(direction) => navigateWord(word.id, direction)}
        inputRef={(node) => { if (node) { wordInputs.current.set(word.id, node); if (pendingFocus.current === word.id) { pendingFocus.current = null; node.focus(); } } else wordInputs.current.delete(word.id); }} />
    </div>
    <TimePair begin={word.beginMs} end={word.endMs} label={t('editor.wordLabel',{text:word.text})} onCommit={(beginMs, endMs) => dispatch({ type: 'set-word-time', lineId: line.id, wordId: word.id, beginMs, endMs })} />
  </LyricWordView>;
  return <div ref={pageRef} data-workspace className={styles.page}
    onFocusCapture={event => {
      const node = event.target as Element;
      if (outlineRef.current?.contains(node)) selectionArea.current = 'outline';
      else if (mainRef.current?.contains(node)) selectionArea.current = 'canvas';
      if (preserveSelectionOnFocus(selectionRef.current, node)) {
        node.setAttribute('data-selection-focus', '');
        queueMicrotask(() => node.removeAttribute('data-selection-focus'));
      }
    }}
    onInputCapture={() => { editRejected.current = false; }}
    onCompositionStartCapture={() => { canvasComposing.current = true; }} onCompositionEndCapture={() => { canvasComposing.current = false; }}
    onPointerDownCapture={() => { pageRef.current!.dataset.pointerFocus = ''; }}
    onKeyDownCapture={() => { delete pageRef.current!.dataset.pointerFocus; }}
    onPointerDown={(event) => {
      if ((mode !== 'edit' && mode !== 'sync' && mode !== 'karaoke') || event.pointerType !== 'mouse' || event.button !== 0 || event.shiftKey) return;
      const element = event.target as Element;
      if (element.closest('[data-cue-id],input,select,textarea,a,[contenteditable="true"],[role="menu"]') || element.closest('button') && !element.closest('[data-outline-drag]')) return;
      const source = pointerSource(element);
      if (!source) return;
      event.preventDefault();
      if(element.closest('[data-translation-id]'))return;
      const node = element.closest<HTMLElement>('[data-translation-unit-id], [data-translation-id], [data-ruby-id], [data-romanization-unit-id], [data-romanization-content-id], [data-word-id], [data-line-id]')!;
      (element.closest<HTMLElement>('[data-outline-drag]') ?? node).focus({ preventScroll: true });
      const line = document.lines.find(line => line.id === source.lineId)!;
      const toggle = event.ctrlKey || event.metaKey;
      const choosePointer = () => {
      if (source.kind === 'line') {
        const clicked = document.lines.find(item => item.id === node.dataset.lineId)!;
        selectLine(clicked, false, toggle);
      }
      else if (source.kind === 'word') {
        selectWord(line, line.words.find(word => word.id === source.wordId)!, false, toggle);
      }
      else if (source.kind === 'ruby') {
        selectRuby(line, line.words.find(word => word.id === source.wordId)!, source.rubyId, false, toggle);
      }
      else if (source.kind === 'romanization-content') selectRomanizationContent(line.id, source.trackId, source.contentId, false, toggle);
      else selectRomanizationUnit(line.id, source.trackId, source.contentId, source.unitId, false, toggle);
      };
      const id = source.kind === 'line' ? node.dataset.lineId! : source.kind === 'word' ? source.wordId : source.kind === 'ruby' ? source.rubyId : source.kind === 'romanization-content' ? source.contentId : source.unitId;
      const kind = source.kind === 'line' ? 'lines' : source.kind === 'word' ? 'words' : source.kind;
      const selectedBefore = selection?.kind === kind && selection.ids.includes(id) ? selection : null;
      const preserve = !toggle && !!selectedBefore;
      if (selectedBefore && source.kind === 'line') source.lineIds = selectedBefore.ids;
      if (selectedBefore && source.kind === 'word') source.wordIds = selectedBefore.ids;
      if (selectedBefore && source.kind === 'ruby') source.rubyIds = selectedBefore.ids;
      if (!preserve) choosePointer();
      drag.start(source, node, event.pointerId, event.clientX, event.clientY, event.altKey || event.ctrlKey && !event.metaKey, () => {
        if (preserve) choosePointer();
        if (element.closest('[data-outline-drag]')) requestLocate(node.dataset.lineId!);
      }, () => { if (selectedBefore) setSelection(selectedBefore); });
    }}
    onPointerMove={(event) => {
      if (!drag.active()) return;
      event.preventDefault();
      drag.move(event.pointerId, event.clientX, event.clientY, event.altKey || event.ctrlKey && !event.metaKey);
    }}
    onPointerUp={() => { if (drag.active()) drag.finish(); }}
    onPointerCancel={drag.cancel}
    onLostPointerCapture={() => { if (drag.active()) drag.cancel(); }}
    onClickCapture={(event) => { if (drag.suppressClick.current) { drag.suppressClick.current = false; event.preventDefault(); event.stopPropagation(); } }}
    onDoubleClick={event => {
      if (!compact || isEditableTextTarget(event.target)) return;
      const node = window.document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-ruby-id], [data-word-id]');
      const id = node?.dataset.rubyId ?? node?.dataset.wordId;
      if (id && finishSyncDraft()) setSyncEditingId(id);
    }}
    onContextMenu={(event: ReactMouseEvent<HTMLDivElement>) => {
    if (isEditableTextTarget(event.target)) return;
    if (openContext(event.target as HTMLElement, event.clientX, event.clientY)) event.preventDefault();
  }} onCopy={(event) => {
    if (!ownsClipboard(event.target)) return;
    const item = copy();
    if (item) { event.clipboardData.setData('text/plain', item.text); event.clipboardData.setData(CLIPBOARD_MIME, clipboardToken.current); event.preventDefault(); }
  }} onCut={(event) => {
    if (!ownsClipboard(event.target)) return;
    const item = cut();
    if (item) { event.clipboardData.setData('text/plain', item.text); event.clipboardData.setData(CLIPBOARD_MIME, clipboardToken.current); event.preventDefault(); }
  }} onPaste={(event) => {
    if (!ownsClipboard(event.target)) return;
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    event.preventDefault();
    paste(clipboard && event.clipboardData.getData(CLIPBOARD_MIME) === clipboardToken.current ? clipboard : null, text);
  }} onKeyDown={(event) => {
    if (event.key === 'Escape' && drag.active()) { drag.cancel(); event.preventDefault(); return; }
    if (event.defaultPrevented || event.nativeEvent.isComposing || (event.target instanceof Element && event.target.closest('[role="dialog"]'))) return;
    if (hasBlockingOverlay()) return;
    if (matchesBinding(event.nativeEvent,keys.save)) {
      event.preventDefault();
      if (!props.saving) props.onSave();
      return;
    }
    if (shortcutInput(event.target,event.code)) return;
    if (matchesBinding(event.nativeEvent, keys.wrapRuby) && selection?.ids.length && selectionArea.current === 'canvas' && mainRef.current?.contains(event.target as Node) && !props.alignment?.locked && !drag.active()) {
      event.preventDefault(); if (event.repeat) return;
      const action = wrapRubyAction(selection);
      if (action.disabled) setMessage(action.reason ?? ''); else action.run();
      return;
    }
    if ((matchesBinding(event.nativeEvent,keys.merge)||matchesBinding(event.nativeEvent,keys.split)) && selection?.ids.length && ownsSelection(event.target) && !props.alignment?.locked && !drag.active()) {
      event.preventDefault();
      if(event.repeat)return;
      if(matchesBinding(event.nativeEvent,keys.split))void quickSplit(selection);
      else {const action=selectionAction(selection,'merge',t('editor.merge'));if(action.disabled)setMessage(action.reason??'');else action.run();}
      return;
    }
    if (matchesBinding(event.nativeEvent,keys.remove)) {
      if (mode === 'karaoke' && cue && !event.repeat && !props.alignment?.locked && !drag.active() && mainRef.current?.contains(event.target as Node)) {
        event.preventDefault(); event.stopPropagation();
        try { applyKaraokeCommand({kind:'remove',id:cue.id}); } catch (error) { setMessage(errorMessage(error)); }
        return;
      }
      if (!event.defaultPrevented && !event.repeat
        && !drag.active() && !window.document.querySelector('[role="dialog"], [role="menu"], details[data-top-menu][open]')
        && ownsSelection(event.target)) {
        event.preventDefault();
        try { removeSelection(); } catch (error) { setMessage(errorMessage(error)); }
      }
      return;
    }

    if ((matchesBinding(event.nativeEvent,keys.undo)||matchesBinding(event.nativeEvent,keys.redo))) {
      event.preventDefault();
      // History may remove the focused object. Keep the next key in the editor.
      const focused = event.target as HTMLElement;
      requestAnimationFrame(() => {
        if (!focused.isConnected && window.document.activeElement === window.document.body) mainRef.current?.focus({ preventScroll: true });
      });
      if (matchesBinding(event.nativeEvent,keys.redo)) { if (props.canRedo) props.redo(); }
      else if (props.canUndo) props.undo();
      return;
    }
    if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
      const target = event.target as HTMLElement;
      const rect = target.getBoundingClientRect();
      if (openContext(target, rect.left + 12, rect.bottom)) event.preventDefault();
    }
    if (matchesBinding(event.nativeEvent,keys.selectAll)) { event.preventDefault(); selectAll(false); }
    if (event.key === 'Escape') { event.preventDefault(); setSelection({ kind: 'lines', ids: [], anchorId: '', activeId: '' }); }
  }}>
    <EditorMenu {...props} editingLocked={props.alignment?.locked} amllSettings={props.project&&props.applyProject?close=><AmllSettings project={props.project!} apply={command=>{if(props.alignment?.locked)return;try{props.applyProject!(command);}catch(e){setMessage(errorMessage(e));}}} locate={rule=>{close();setValidationTab('amll');setFocusRule(rule);setMode('package');}}/>:undefined} activeMenuId={activeMenuId} onMenuChange={setActiveMenuId} outlineVisible={columns.outlineVisible} inspectorVisible={columns.inspectorVisible} onToggleOutline={() => toggleColumn('outline')} onToggleInspector={() => toggleColumn('inspector')} canUndo={props.canUndo && !props.alignment?.locked} canRedo={props.canRedo && !props.alignment?.locked} />
    <nav className={styles.modeTabs} aria-label={t('editor.mode')}>{([['acquire',t('editor.acquire'),'cloud'],['audio',t('editor.audio'),'music'],['edit',t('editor.edit'),'pencil'],['sync',t('editor.sync'),'target'],['karaoke',t('editor.karaoke'),'karaoke'],['preview',t('editor.amllPreview'),'lyric-list'],['package',t('editor.package'),'folder']] as const).map(([id,label,icon]) => <button data-role="inline" key={id} aria-current={mode === id ? 'page' : undefined} onClick={() => { if (canvasComposing.current || !finishSyncDraft()) return; flushSync(() => { const input = window.document.activeElement; if (input instanceof HTMLInputElement) input.blur(); }); if (pageRef.current?.querySelector('[aria-invalid="true"]')) return; setLocate(null); setRubyShortcut(null); setMode(id); setActiveMenuId(null); }}><Icon name={icon} size={17}/>{label}</button>)}</nav>
    {mode === 'audio' && <div className={styles.ribbon} aria-label={t('vocal.actions')}>
      <div className={vocalStyles.segmentTools} ref={audioReview.setToolsHost}/>
      <div className={vocalStyles.analysisTools} ref={audioReview.setAnalysisHost}/>
      {!props.sourceAssetId && <button data-role="primary" disabled>{t('vocal.separate')}</button>}
      <TopMenu id="audio-replace" title={t('music.replace')} className={styles.ribbonMenu} activeMenuId={activeMenuId} onMenuChange={setActiveMenuId}>
        <button data-role="inline" disabled={!props.onImportAudio || props.audioImportDisabled || props.alignment?.locked || props.saving} onClick={event=>{if(finishForAudioImport()){event.currentTarget.closest('details')?.querySelector('summary')?.focus();props.onImportAudio?.();}}}>{t(props.sourceAssetId?'music.replaceOriginal':'music.uploadOriginal')}</button>
        {props.sourceAssetId && props.projectId && !isBrowserRuntime ? <span className={vocalStyles.menuItems} ref={audioReview.setUploadHost}/> : <><button data-role="inline" disabled>{t('vocal.upload')}</button><button data-role="inline" disabled>{t('vocal.uploadBacking')}</button></>}
      </TopMenu>
      <TopMenu id="audio-download" title={t('music.downloadAudio')} className={styles.ribbonMenu} activeMenuId={activeMenuId} onMenuChange={setActiveMenuId}>
        {props.sourceAssetId && props.projectId && !isBrowserRuntime ? <a data-role="inline" href={sourceDownloadUrl(props.projectId)} download onClick={event=>{setActiveMenuId(null);event.currentTarget.closest('details')?.querySelector('summary')?.focus();}}>{t('music.downloadOriginal')}</a> : <button data-role="inline" disabled>{t('music.downloadOriginal')}</button>}
        {props.sourceAssetId && props.projectId && !isBrowserRuntime ? <span className={vocalStyles.menuItems} ref={audioReview.setDownloadHost}/> : <><button data-role="inline" disabled>{t('vocal.downloadVocal')}</button><button data-role="inline" disabled>{t('vocal.downloadBacking')}</button></>}
      </TopMenu>
      <div className={vocalStyles.alignmentTools} ref={audioReview.setAlignmentHost}/>
    </div>}
    {props.projectId && props.project && props.alignment && <AlignmentPanel pid={props.projectId} project={props.project} dirty={props.dirty} control={props.alignment} assetId={props.sourceAssetId} durationMs={props.audioDurationMs??null} visible={mode==='audio'} finishDraft={()=>{
      if(canvasComposing.current || !finishSyncDraft())return false;
      flushSync(()=>{const active=window.document.activeElement;if(active instanceof HTMLElement)active.blur();});
      return !editRejected.current && !pageRef.current?.querySelector('[aria-invalid="true"]');
    }}/>}
    {props.projectId && props.project && props.applyProject && props.sourceAssetId && <VocalPanel activeMenuId={activeMenuId} onMenuChange={setActiveMenuId} key={props.sourceAssetId} locked={props.alignment?.locked} visible={mode==='audio'} projectId={props.projectId} project={props.project} sourceAssetId={props.sourceAssetId} apply={props.applyProject} save={props.saveForPackaging} durationMs={props.audioDurationMs??null}/>}
    {mode === 'audio' && (isBrowserRuntime ? <section className={styles.auxiliaryPlaceholder}><DesktopOnlyNotice/></section> : props.projectId && props.project && props.applyProject && props.sourceAssetId ? <div ref={layoutRef} className={vocalStyles.audioLayout} style={{gridTemplateColumns:template(rendered)}}>
      {columns.outlineVisible && <aside onFocusCapture={() => { selectionArea.current = 'outline'; }} ref={outlineRef} className={styles.outline} aria-label={t('editor.audioOutline')}><h2>{t('editor.outline')}</h2><div className={styles.panelBody}>{displayOrder.map(line => <div key={line.id} draggable onDragStart={e=>{selectLine(line);e.dataTransfer.setData(VOCAL_LINE_MIME,line.id);e.dataTransfer.effectAllowed="copy";const ghost=e.currentTarget.cloneNode(true) as HTMLElement;ghost.style.cssText="position:fixed;left:-10000px;opacity:.6;width:220px";window.document.body.appendChild(ghost);e.dataTransfer.setDragImage(ghost,20,16);setTimeout(()=>ghost.remove(),0);}}>
        <div onClick={event => selectLine(line, event.shiftKey, event.ctrlKey || event.metaKey)}><OutlineRow line={line} ordinal={ordinalById.get(line.backgroundOf ?? line.id)} selected={selection?.kind === 'lines' && selection.ids.includes(line.id)}/></div>
        {props.assignmentError?.lineId===line.id && <div role="alert" className={vocalStyles.error}>{formatMessage(props.assignmentError.detail)}{assignmentIssues.map((issue,i)=><button data-role="secondary" key={i} onClick={()=>locateIssue(issue)}>{t('editor.locate')}{issue.kind==='ruby'?t('selection.ruby'):issue.kind==='word'?t('selection.word'):issue.kind==='romanization-unit'?t('selection.romanizationUnit'):t('selection.line')}{i+1}</button>)}</div>}
      </div>)}</div></aside>}
      {columns.outlineVisible && separator('outline')}
      <main ref={mainRef} tabIndex={-1} className={vocalStyles.main}><div ref={audioReview.setStatusHost}/><div hidden={!audioReview.timelineReady} className={vocalStyles.host} ref={props.onTimelineHost}/></main>
    </div> : <section className={styles.auxiliaryPlaceholder}><h1>{t('editor.vocalAnalysis')}</h1><p>{t('editor.audioRequired')}</p></section>)}
    <fieldset disabled={props.alignment?.locked} style={{display:"contents"}}>
    {mode === 'acquire' && <LyricAcquisition projectId={props.projectId} sourceAssetId={props.sourceAssetId} store={acquisitionStore} searchConditions={searchConditions} document={document} apply={apply} onImported={() => setMode('edit')} />}
    {mode === 'package' && <PackagingPanel audioDurationMs={props.audioDurationMs} downloadFormat={downloadFormat} onDownloadFormat={setDownloadFormat} focusOutputId={karaokeFocusOutput} validationTab={validationTab} onValidationTab={setValidationTab} focusRule={focusRule} onRuleLocated={()=>setFocusRule(undefined)} project={props.project} applyProject={props.applyProject} title={props.title} document={document} saveForPackaging={props.saveForPackaging} projectId={props.projectId} sourceAssetId={props.sourceAssetId} locateIssue={locateIssue} />}
    {mode === 'preview' && <Suspense fallback={<p>{t('editor.previewLoading')}</p>}><PreviewMode document={document} transport={props.transport} onSelectLine={id => { const line = document.lines.find(line => line.id === id); if (line) selectLine(line); }} /></Suspense>}
    {mode === 'karaoke' && props.project && props.applyProject && <KaraokeTools project={props.project} apply={props.applyProject} preview={karaokePreview} onTogglePreview={() => setKaraokePreview(value => !value)} />}
    {mode === 'sync' && <SyncPanel progress={syncProgress} onProgress={setSyncProgress} preferenceScope={props.projectId ? `project:${props.projectId}` : `local:${props.title}`} document={document} lineOrder={props.project?.lineOrder} cursor={syncCursor} targetVersion={syncTargetVersion} apply={dispatch} transport={props.transport}
      onCursor={(cursor) => { const line = document.lines.find((item) => item.id === cursor.lineId)!; const word = line.words.find((item) => item.id === cursor.wordId)!; const id=cursor.rubyUnitId??cursor.wordId; setSelection(cursor.rubyUnitId?{kind:'ruby',lineId:line.id,wordId:word.id,ids:[id],anchorId:id,activeId:id}:{kind:'words',lineId:line.id,ids:[id],anchorId:id,activeId:id}); requestLocate(line.id, cursor.rubyUnitId ? `[data-ruby-id="${cursor.rubyUnitId}"]` : `[data-word-id="${cursor.wordId}"]`); }} />}
    {mode === 'edit' && <EditorRibbon activeMenuId={activeMenuId} onMenuChange={setActiveMenuId} selection={selection} canCopy={canCopySelection} canPaste={Boolean(clipboard)}
      canMoveUp={selectedWordLineIndexes.length === 1 && selectedWordLineIndexes[0] > 0}
      canMoveDown={selectedWordLineIndexes.length === 1 && selectedWordLineIndexes.at(-1) !== document.lines.length - 1}
      copy={() => { copy(); }} cut={() => { cut(); }} remove={() => removeSelection()} paste={() => paste(clipboard)}
      selectAll={() => selectAll(false)} invertSelection={() => selectAll(true)}
      clearSelection={() => setSelection({ kind: 'lines', ids: [], anchorId: '', activeId: '' })}
      moveUp={() => moveSelectedWords(-1)} moveDown={() => moveSelectedWords(1)} openBatchTools={() => setBatchToolsOpen(true)}
      canGenerateJapaneseRuby={selection?.kind === 'lines' && selection.ids.length > 0} openJapaneseRuby={() => openReadingDialog(selection?.kind === 'lines' ? selection.ids : [], 'japanese')}
      openShapeConversion={() => openShapeConversion(selection?.kind === 'lines' ? selection.ids : [])}
      openDictionaryRuby={() => openReadingDialog(selection?.kind === 'lines' ? selection.ids : [], 'dictionary')}
      canGenerateRuby={propertyLines.some((line) => document.romanizationTracks.some((track) => track.contents.some((content) => content.lineId === line.id)))}
      canGenerateRomanization={propertyLines.length > 0} openRomanizationGeneration={() => setRomanizationGeneration(propertyLines.map(line => line.id))} openTranslationTracks={() => setSettingsDialog('translations')} openTracks={() => setSettingsDialog('tracks')} openMetadata={() => setSettingsDialog('metadata')} singersDisabled={props.project?.amll.simplified} openSingers={() => setSettingsDialog('singers')} openRubyGeneration={() => setRubyGeneration({ lineIds: propertyLines.map((line) => line.id) })} />}
    {(mode === 'edit' || mode === 'sync' || mode === 'karaoke') && <div ref={layoutRef} className={styles.layout} style={{ gridTemplateColumns: template(rendered) }}>{columns.outlineVisible && <aside onFocusCapture={() => { selectionArea.current = 'outline'; }} ref={outlineRef} className={styles.outline} onClick={event => {
      const button = (event.target as Element).closest('[data-outline-drag]');
      if (!button) return;
      const line = document.lines.find(item => item.id === button.parentElement!.getAttribute('data-line-id'))!;
      selectLine(line, event.shiftKey, event.ctrlKey || event.metaKey); requestLocate(line.id);
    }}><h2>{t('editor.outline')}</h2><div className={styles.panelBody}>
      {displayed.lines.map(line => <OutlineRow key={line.id} line={line} placeholder={drag.isPlaceholder('line', line.backgroundOf ?? line.id)} ordinal={ordinalById.get(line.backgroundOf ?? line.id)}
        selected={selection?.kind === 'lines' && selection.ids.includes(line.id)} context={selection?.kind !== 'lines' && activePropertyTarget?.lineId === line.id} />)}
    </div></aside>}{columns.outlineVisible && separator('outline')}
      <main ref={mainRef} data-karaoke-preview={mode === 'karaoke' && karaokePreview ? '' : undefined} tabIndex={-1} className={styles.canvas} onFocusCapture={() => { selectionArea.current = 'canvas'; }}>
        <LyricList lineVersion={line => JSON.stringify([
          mode, editorDisplay, mode==='karaoke' ? karaokeLineVersion?.get(line.id) : null, ordinalById.get(line.backgroundOf ?? line.id), props.playheadLineId === line.id,
          selection?.kind, selectedTargetsByLine.get(line.id),
          selection?.kind === 'romanization-content' && selection.lineId === line.id ? selection.ids : null,
          selection?.kind === 'romanization-unit' && selection.attachment && selection.lineId === line.id ? selection.ids : null,
          translationVersion.current.serial, attachmentVersions.get(line.id),
          wordDraft?.lineId === line.id ? wordDraft : null,
          rubyWrapDraft?.lineId === line.id ? rubyWrapDraft.serial : null,
          line.words.some(word => word.id === rubyShortcut?.wordId) ? rubyShortcut : null,
          line.words.some(word => word.id === syncEditingId || word.rubyUnits.some(unit => unit.id === syncEditingId)) ? syncEditingId : null,
          syncCursor?.lineId === line.id ? [syncCursor, syncProgress] : null,
          syncStyle, ignoredSyncSet.has(line.id), line.words.map(word => [editing.syncStops[word.id], editing.emptyBeats[word.id], word.rubyUnits.map(unit => [editing.emptyBeats[unit.id], editing.syncStops[unit.id]])]),
          drag.placeholders?.ids ? [...drag.placeholders.ids] : null,
        ])} pinnedLineIds={pinnedLineIds} key={`${mode}:${mode==='edit'?editorDisplay:''}`} advanced={mode === 'edit' && editorDisplay === 'advanced'} memory={listMemory.current[`${mode}:${editorDisplay}`] ??= { offset: 0, handled: null }} lines={displayed.lines} locate={locate} append={() => {
          const line = createLine('');
          if (dispatch({ type: 'insert-line', afterLineId: mainLines.at(-1)?.id ?? null, line })) {
            setSelection({ kind: 'lines', ids: [line.id], anchorId: line.id, activeId: line.id });
            requestLocate(line.id);
          }
        }} renderLine={(line) => compact ? <SyncLine presentation={mode==='edit'?'edit':mode==='karaoke'?'karaoke':'sync'} karaoke={mode==='karaoke'&&props.project ? {
          add:<button data-role="inline" aria-label={t('editor.addCountIn')} onClick={()=>insertKaraoke({kind:'insert',anchor:{kind:'before',lineId:line.id}})}>＋</button>,
          before:<CueSlot project={props.project} anchor={{kind:'before',lineId:line.id}} apply={applyKaraokeCommand}/>,
          gap:(leftId,rightId,wordId)=><CueSlot project={props.project!} anchor={wordId?{kind:'ruby',lineId:line.id,wordId,leftId,rightId}:{kind:'word',lineId:line.id,leftId,rightId}} apply={applyKaraokeCommand}/>
        }:undefined} key={line.id} line={line} ordinal={ordinalById.get(line.backgroundOf ?? line.id)} gutterDigits={String(mainLines.length).length} editing={editing} selection={selection} cursor={syncCursor} progress={syncProgress}
          draft={{ id: syncEditingId, commit: syncDraftCommit, open: id => { if (finishSyncDraft()) setSyncEditingId(id); }, close: () => setSyncEditingId(null) }} apply={dispatch}
          selectLine={(shift, toggle) => selectLine(line, shift, toggle)} selectWord={(word, shift, toggle) => selectWord(line, word, shift, toggle)} selectRuby={(word, id, shift, toggle) => selectRuby(line, word, id, shift, toggle)}
          renderWrappedWord={word => renderWrappedWord(line, word)} renderWordDraft={after => renderWordDraft(line, after)} addWord={() => startWordDraft(line.id, line.words.at(-1)?.id ?? null)} rubyDraft={rubyShortcut} closeRubyDraft={() => setRubyShortcut(null)} placeholder={drag.isPlaceholder}/>
          : <LyricLineView key={line.id} line={line} placeholder={drag.isPlaceholder('line', line.backgroundOf ?? line.id)}
          selected={selection?.kind === 'lines' && selection.ids.includes(line.id)}
          playhead={props.playheadLineId === line.id}
          onSelect={(shift, toggle) => selectLine(line, shift, toggle)} onMove={(direction) => moveLine(line, direction)}>
          <div className={styles.lineHeader}><span>L{ordinalById.get(line.backgroundOf ?? line.id)} · {isBackgroundLine(line) ? t('outline.background') : t('editor.mainVocal')}</span></div>
          <div className={styles.words}>{renderWordDraft(line, null)}{line.words.map(word => <Fragment key={word.id}>{renderWrappedWord(line, word) !== undefined ? renderWrappedWord(line, word) : wordView(line, word)}{renderWordDraft(line, word.id)}</Fragment>)}
            <button data-role="inline" className="icon-button" data-tooltip={t('editor.addWord')} aria-label={t('editor.addWord')} onClick={event => { event.stopPropagation(); startWordDraft(line.id, line.words.at(-1)?.id ?? null); }}><Icon name="add"/></button>
          </div>
          <TranslationEditor document={document} lineId={line.id} apply={dispatch} />
          <div className={styles.romanizationTracks}>
            {displayed.romanizationTracks.map((track, trackIndex) => {
              const contents = track.contents.filter((content) => content.lineId === line.id);
              return <div key={track.id}>
                <div className={styles.romanizationTrackHeader}>
                  <span>L{ordinalById.get(line.backgroundOf ?? line.id)}{isBackgroundLine(line) ? t('editor.backgroundSuffix') : ''} {t('editor.romanizationTrackSuffix')}{trackIndex + 1} · {track.language ?? t('editor.unspecifiedLanguage')}</span>
                  <IconButton icon="add" label={t('editor.addRomanization')} data-role="secondary" onClick={() => dispatch({ type: 'insert-romanization-content', trackId: track.id, content: { id: crypto.randomUUID(), lineId: line.id, kind: 'plain', text: '' } })}/>
                </div>
                {contents.map((content) => <RomanizationRow key={content.id} track={track} content={content}
                    placeholder={drag.isPlaceholder('romanization-content', content.id)} placeholderUnitIds={drag.placeholders?.kind === 'romanization-unit' ? drag.placeholders.ids : undefined}
                    selectedContent={selection?.kind === 'romanization-content' && selection.ids.includes(content.id)}
                    selectedUnitIds={selection?.kind === 'romanization-unit' ? selection.ids : []}
                    selectContent={(shift, toggle) => selectRomanizationContent(line.id, track.id, content.id, shift, toggle)}
                    selectUnit={(unitId, shift, toggle) => selectRomanizationUnit(line.id, track.id, content.id, unitId, shift, toggle)} apply={dispatch} />)}
              </div>;
            })}
          </div>
        </LyricLineView>} />
      </main>
      {columns.inspectorVisible && separator('inspector')}{columns.inspectorVisible && <aside ref={inspectorRef} className={styles.inspector}><h2>{t('editor.inspector')}</h2><div className={styles.panelBody}>{mode==='karaoke'&&cue&&props.project&&<CueProperties key={cue.id} project={props.project} cue={cue} apply={applyKaraokeCommand}/>} {selectedLine && !(mode==='karaoke'&&cue) && <>
        <p>{selection?.kind === 'lines' ? t('editor.selectedLine') : t('editor.parentLine')}：{selection?.kind === 'lines' && selection.ids.length > 1 ? t('editor.lineCount',{count:selection.ids.length}) : `L${ordinalById.get(selectedLine.backgroundOf ?? selectedLine.id)}${isBackgroundLine(selectedLine) ? t('editor.backgroundSuffix') : ''}`}</p>
        {selection?.kind === 'lines' && selection.ids.length > 1 && <p className={styles.fieldContext}>{t('editor.currentLine',{number:ordinalById.get(selectedLine.backgroundOf ?? selectedLine.id)})}</p>}
        {activePropertyTarget && activePropertyTarget.kind !== 'line' && activePropertyInterval && <>
          <p>{t('selection.summary',{kind:selection?.kind==='words'?t('selection.word'):selection?.kind==='ruby'?t('selection.ruby'):t('selection.romanizationUnit'),count:selection?.ids.length})}</p>
          {selection?.ids.length === 1 && propertyText !== undefined && <p className={styles.propertyQuote}>{propertyText}</p>}
          {selection?.ids.length === 1 ? <TimePair begin={activePropertyInterval.beginMs} end={activePropertyInterval.endMs} label={t('editor.selectedObject')} onCommit={(beginMs, endMs) => {
            const target = activePropertyTarget;
            if (target.kind === 'word') dispatch({ type: 'set-word-time', lineId: target.lineId, wordId: target.wordId, beginMs, endMs });
            else if (target.kind === 'ruby') dispatch({ type: 'set-ruby-time', lineId: target.lineId, wordId: target.wordId, rubyId: target.rubyId, beginMs, endMs });
            else if (target.kind === 'romanization') { const key=target.attachment==='translation'?'translationTracks':'romanizationTracks'; dispatch({type:'replace-document',document:{...document,[key]:document[key].map(track=>track.id!==target.trackId?track:{...track,contents:track.contents.map(content=>content.id!==target.contentId||content.kind!=='timed'?content:{...content,units:content.units.map(unit=>unit.id===target.unitId?{...unit,beginMs,endMs}:unit)})})}}); }
          }} /> : <small>{t('editor.multiTimeHelp')}</small>}
        </>}
        {mode === 'sync' && selection?.ids.length === 1 && activePropertyTarget && propertyWord && (activePropertyTarget.kind === 'ruby' || activePropertyTarget.kind === 'word' && propertyWord.rubyUnits.length === 0) && <EmptyBeatField
          key={targetId(activePropertyTarget)} count={emptyBeatCount(editing, targetId(activePropertyTarget))} whitespace={!propertyText?.trim()}
          commit={count => dispatch({ type: 'set-empty-beat', kind: activePropertyTarget.kind as 'ruby' | 'word', id: targetId(activePropertyTarget), count })}/>}
        {selection?.kind === 'words' && <WordProperties words={document.lines.flatMap(line=>line.words.filter(word=>selection.ids.includes(word.id)).map(word=>({lineId:line.id,word})))} agents={document.agents} noWordAgents={props.project?.amll.noWordAgents} apply={dispatch}/>}
        {selection?.kind === 'lines' && <>
        {mode==='karaoke'&&props.project&&<label>{t('editor.group')}<Select data-output-group aria-label={t('editor.group')} style={{color:propertyLines.every(l=>!props.project!.karaoke.lineGroups[l.id])?'var(--muted)':undefined}} value={propertyGroups.size>1?'__mixed':props.project.karaoke.lineGroups[propertyLines[0]?.id]??''} onChange={e=>insertKaraoke({kind:'assign',lineIds:propertyLines.map(l=>l.id),groupId:e.target.value})}>{propertyGroups.size>1&&<option value="__mixed" disabled>{t('common.multipleValues')}</option>}<option value="">{t('editor.noGroup')}</option>{props.project.karaoke.groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</Select></label>}
        {selection.ids.length === 1 && <TimePair begin={selectedLine.beginMs} end={selectedLine.endMs} label={t(isBackgroundLine(selectedLine)?'editor.backgroundLineLabel':'editor.lineLabel',{number:ordinalById.get(selectedLine.backgroundOf??selectedLine.id)})} onCommit={(beginMs, endMs) => dispatch({ type: 'set-line-time', lineId: selectedLine.id, beginMs, endMs })} />}
        {selection?.kind === 'lines' && selection.ids.length > 1 && <small>{t('editor.multiLineTimeHelp')}</small>}
        {propertyLines.length > 0 && <>
          <BooleanField label={t('editor.skipAlignment')} switchControl={!(selection?.kind === 'lines' && selection.ids.length > 1)} checked={propertyLines.every(line => editing.skippedAlignmentLineIds.includes(line.id))} mixed={propertyLines.some(line => editing.skippedAlignmentLineIds.includes(line.id)) && !propertyLines.every(line => editing.skippedAlignmentLineIds.includes(line.id))} onChange={checked => dispatch({type:'batch', commands:propertyLines.map(line=>({type:'set-skip-alignment',lineId:line.id,skip:checked}))})}/>
          {mode === 'sync' && <BooleanField label={t('editor.skipSync')} switchControl={!(selection?.kind === 'lines' && selection.ids.length > 1)} checked={propertyLines.every(line => editing.ignoredSyncLineIds.includes(line.id))} mixed={propertyLines.some(line => editing.ignoredSyncLineIds.includes(line.id)) && !propertyLines.every(line => editing.ignoredSyncLineIds.includes(line.id))} onChange={checked => dispatch({type:'batch', commands:propertyLines.map(line=>({type:'set-ignore-sync',lineId:line.id,ignoreSync:checked}))})}/>}
        </>}
        <SongPartField document={document} lines={propertyLines} apply={dispatch}/>
        {props.project?.amll.simplified ? selectedMainLines.map(line=><BooleanField key={line.id} label={t('editor.duet')} switchControl checked={line.agentRefs.includes('v2')} onChange={duet=>props.applyProject?.({type:'duet',lineId:line.id,duet})}/>) : <SingerSelection agents={document.agents} lines={propertyLines} apply={dispatch} />}
        {isAttachedBackground(selectedLine)&&props.project&&<BooleanField label={t('editor.backgroundBefore')} switchControl checked={displayOrder.indexOf(selectedLine)<displayOrder.findIndex(line=>line.id===selectedLine.backgroundOf)} onChange={before=>props.applyProject?.({type:'background-position',lineId:selectedLine.id,before})}/>}
        {selection?.kind !== 'lines' || selection.ids.length <= 1 ? <>
          <BooleanField label={t('editor.backgroundLyrics')} switchControl checked={isBackgroundLine(selectedLine)} onChange={(checked) => {
            if (!checked) { dispatch({ type: 'set-background-of', lineId: selectedLine.id, parentLineId: null, isBackground: false }); return; }
            const index = document.lines.findIndex(line => line.id === selectedLine.id);
            const preceding = document.lines.slice(0, index).filter(isMainLine).at(-1);
            if (!preceding || (props.project?.amll.noMultipleBackgrounds && document.lines.some(line => line.backgroundOf === preceding.id))) {
              dispatch({ type: 'set-background-of', lineId: selectedLine.id, parentLineId: null, isBackground: true });
              return;
            }
            dispatch({ type: 'set-background-of', lineId: selectedLine.id, parentLineId: preceding.id, isBackground: true });
          }} />
          <label>{t('editor.mainLine')}<Select disabled={!isBackgroundLine(selectedLine)} value={selectedLine.backgroundOf ?? ''} onChange={(event) => {
            const parentId = event.target.value;
            dispatch({ type: 'set-background-of', lineId: selectedLine.id, parentLineId: parentId || null, isBackground: true });
          }}>
            <option value="">{t('editor.noMainLine')}</option>{mainLines.filter((line) => isMainLine(line) && line.id !== selectedLine.id && !occupiedParents.has(line.id)).map((line) => <option key={line.id} value={line.id}>L{ordinalById.get(line.id)}</option>)}
          </Select></label>
        </> : null}
        </>}
      </>}
      </div></aside>}</div>}
    </fieldset>
    <DialogEditingLocked.Provider value={Boolean(props.alignment?.locked)}>
    {settingsDialog === 'translations' && <TranslationTrackDialog document={document} apply={dispatch} close={() => setSettingsDialog(null)} />}
    {settingsDialog === 'metadata' && <SettingsDialog title={t('editor.metadata')} close={() => setSettingsDialog(null)}><MetadataPanel document={document} apply={dispatch} projectId={props.projectId} sourceAssetId={props.sourceAssetId} /></SettingsDialog>}
    {settingsDialog === 'singers' && !props.project?.amll.simplified && <SingerDialog focusAgent={focusAgent} document={document} apply={dispatch} close={() => setSettingsDialog(null)} />}
    {settingsDialog === 'tracks' && <SettingsDialog title={t('editor.romanizationTrackManagement')} close={() => setSettingsDialog(null)}><div className={styles.trackManager}>
      {document.romanizationTracks.map((track, index) => <div key={track.id}><strong>{t('editor.track')}{index + 1}</strong>
        <DraftInput value={track.language ?? ''} label={t('editor.trackLanguage',{number:index+1})} placeholder={t('common.language')} onCommit={(language) => dispatch({ type: 'set-romanization-track-language', trackId: track.id, language: language || null })} />
        <span>{t('editor.itemCount',{count:track.contents.length})}</span>
        <IconButton icon="up" label={t('editor.romanizationTrackUp')} data-role="inline" disabled={index === 0} onClick={() => dispatch({ type: 'move-romanization-track', trackId: track.id, direction: -1 })}/>
        <IconButton icon="down" label={t('editor.romanizationTrackDown')} data-role="inline" disabled={index === document.romanizationTracks.length - 1} onClick={() => dispatch({ type: 'move-romanization-track', trackId: track.id, direction: 1 })}/>
        <IconButton icon="trash" label={t('editor.deleteRomanizationTrack')} data-role="danger" onClick={() => dispatch({ type: 'delete-romanization-track', trackId: track.id })}/>
      </div>)}
      <IconButton icon="add" label={t('editor.addRomanizationTrack')} data-role="inline" onClick={() => dispatch({ type: 'add-romanization-track', track: { id: crypto.randomUUID(), language: null, contents: [] } })}/>
    </div></SettingsDialog>}
    {contentTransfer && (() => {
      const track = attachmentTracks(document,contentTransfer).find((item) => item.id === contentTransfer.trackId);
      const content = track?.contents.find((item) => item.id === contentTransfer.contentId);
      if (!track || !content) return null;
      return <SettingsDialog title={t('editor.moveAttachment')} close={() => setContentTransfer(null)} actions={<><button data-role="secondary" onClick={() => setContentTransfer(null)}>{t('common.cancel')}</button><button data-role="secondary" onClick={() => {
          if(!document.lines.some(line=>line.id===contentTransfer.targetLineId)){setMessage(describeMessage('editor.targetLineGone'));return;}
          const selected=track.contents.filter(item=>contentTransfer.ids.includes(item.id));
          if(selected.length!==contentTransfer.ids.length){setMessage(describeMessage('editor.contentGone'));return;}
          const contents=track.contents.filter(item=>!contentTransfer.ids.includes(item.id));
          const last=contents.reduce((last,item,i)=>item.lineId===contentTransfer.targetLineId?i:last,-1);
          contents.splice(last<0?contents.length:last+1,0,...selected.map(item=>({...item,lineId:contentTransfer.targetLineId})));
          const key=contentTransfer.attachment==='translation'?'translationTracks':'romanizationTracks';
          if(dispatch({type:'replace-document',document:{...document,[key]:document[key].map(item=>item.id===track.id?{...item,contents}:item)}}))setContentTransfer(null);
        }}>{t('editor.applyOneUndo')}</button></>}><p>{t('editor.contentCount',{count:contentTransfer.ids.length})}</p>
        <label>{t('editor.targetLine')}<Select value={contentTransfer.targetLineId} onChange={(event) => setContentTransfer({ ...contentTransfer, targetLineId: event.target.value })}>
          {document.lines.filter((line) => line.id !== content.lineId).map((line) => <option key={line.id} value={line.id}>{isBackgroundLine(line) ? t('outline.background')+' · ' : ''}{lineText(line) || t('outline.emptyLine')}</option>)}
        </Select></label>
        <p>{t('editor.moveAttachmentHelp')}</p>

      </SettingsDialog>;
    })()}
    {splitWordId && <SegmentationPanel key={splitWordId} document={document} wordIds={[splitWordId]} singleWord apply={dispatch} close={() => setSplitWordId(null)} />}
    {batchToolsOpen && <BatchToolsPanel project={props.project} document={document} selection={selection} currentLineId={selectedLine?.id ?? null} apply={dispatch} close={() => setBatchToolsOpen(false)} />}
    {romanizationGeneration && <RomanizationGenerationDialog document={document} lineIds={romanizationGeneration}
      preferenceScope={props.projectId ? `project:${props.projectId}` : `local:${props.title}`} apply={dispatch} close={() => setRomanizationGeneration(null)} />}
    {shapeConversion && <ShapeConversionDialog document={document} lineIds={shapeConversion} apply={dispatch} close={() => setShapeConversion(null)} />}
    {dictionaryRuby && <DictionaryRubyDialog document={document} lineIds={dictionaryRuby} apply={dispatch} close={() => setDictionaryRuby(null)} />}
    {japaneseRuby && <JapaneseRubyDialog document={document} lineIds={japaneseRuby} apply={dispatch} close={() => setJapaneseRuby(null)} />}
    {rubyGeneration && <RubyGenerationDialog document={document} lineIds={rubyGeneration.lineIds} initialTrackId={rubyGeneration.trackId} initialContentId={rubyGeneration.contentId}
      apply={dispatch} close={() => setRubyGeneration(null)} />}
    {splitLineId && document.lines.find((line) => line.id === splitLineId) && <LineSplitDialog translations={translationsForLine(document, splitLineId)} key={splitLineId} line={document.lines.find((line) => line.id === splitLineId)!}
      backgrounds={document.lines.filter((line) => line.backgroundOf === splitLineId)}
      attached={document.romanizationTracks.flatMap((track) => track.contents.filter((content) => content.lineId === splitLineId).map((content) => ({ track, content })))}
      close={() => setSplitLineId(null)}
      submit={plan => dispatch({ type: 'split-line', ...plan })} />}
    {contextMenu && !props.alignment?.locked && <ContextMenu returnFocus={()=>focusObject(contextMenu.target.isConnected ? contextMenu.target : mainRef.current!)} target={contextMenu.target} x={contextMenu.x} y={contextMenu.y} title={contextMenu.title} actions={contextMenu.actions} close={closeContext} />}
    </DialogEditingLocked.Provider>
  </div>;
}

const t=i18n.t.bind(i18n);
