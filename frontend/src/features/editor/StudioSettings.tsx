import {ModelDownloads,useModelDownloads} from '../ModelDownloads';
import {applyTheme} from '../../shared/theme';
import {TimelineTrackSettings} from '../TimelineTrackSettings';
import {useTimelinePitchView} from '../../adapters/timeline-preferences';
import { isBrowserRuntime } from '../../adapters/runtime';
import { DesktopOnlyNotice } from '../../shared/DesktopOnlyNotice';
import {quickSplitKey} from '../../adapters/quick-split';
import {DEFAULT_SEGMENT_OPTIONS, SYLLABLE_LANGUAGES, type SegmentOptions} from '../../domain/segmentation';
import {useSyncStyle, type SyncStyle} from '../../adapters/sync-style';
import {changeEditorDisplay, type EditorDisplay} from '../../adapters/editor-display';
import {VocalModels} from '../VocalModels';
import {PitchModels} from '../PitchModels';
import {useDefaultBeatSubdivision, useTimelineAutoExpand, useSpectrumHeight, type AutoExpandMode, useTimelineSnapAnchors, useTimelineSnapTolerance, useTimelineSwapWheel, useTimelineSwapBoundaryDrag, useTimelineVisibility, useStagingIgnoredCharacters} from '../../adapters/timeline-preferences';
import type { BeatSubdivision } from '../../domain/beat-grid';
import {SettingField, SettingToggle} from '../../shared/SettingsFields';
import fields from '../../shared/settings-fields.module.css';
import {IconButton} from '../../shared/Controls';
import {Select} from '../../shared/Select';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useTranslation} from 'react-i18next';
import {SettingsDialog,SettingsPanel} from './SettingsDialog';
import {LanguageSelector} from '../LanguageSelector';
import {AlignmentModelsDialog} from '../AlignmentModelsDialog';
import {AlignmentDefaults} from '../AlignmentDefaults';
import {DeviceSettings} from '../DeviceSettings';
import {DictionaryManager} from './DictionaryManager';
import {ShortcutDialog} from './ShortcutDialog';
import {usePreference} from '../../adapters/studio-preferences';
import {normalizeKanaHighlight, defaultKanaHighlight} from './kana-highlight';
import {readColumnPreferences, COLUMN_STORAGE, COLUMN_DEFAULTS} from './column-preferences';
import {formatMessage} from '../../i18n';
import {type PreferenceFailure} from '../../adapters/preferences';
import {useMessageText} from '../../shared/useMessageText';
import {errorMessage} from '../../domain/messages';
import styles from './studio-settings.module.css';

export function StudioSettings({close, amll, locked=false, initial='appearance'}:{close:()=>void; amll?:ReactNode; locked?:boolean; initial?:string}) {
  const {t}=useTranslation();
  const [saveError,setSaveError]=useMessageText('');
  useEffect(() => {
    // Capture claims the error before the application listener sees it.
    const failed = (event: Event) => {
      event.preventDefault();
      setSaveError((event as CustomEvent<PreferenceFailure>).detail.text);
    };
    const clear = () => setSaveError('');
    window.addEventListener('studio-preference-error', failed, {capture: true});
    window.addEventListener('studio-preference-saved', clear);
    return () => {
      window.removeEventListener('studio-preference-error', failed, {capture: true});
      window.removeEventListener('studio-preference-saved', clear);
    };
  }, []);
  const [autoExpand,setAutoExpand]=useTimelineAutoExpand();
  const [spectrumHeight,setSpectrumHeight]=useSpectrumHeight();
  const [heightDraft,setHeightDraft]=useState(String(spectrumHeight));
  const [heightError,setHeightError]=useState('');
  useEffect(()=>{setHeightDraft(String(spectrumHeight));setHeightError('');},[spectrumHeight]);
  const commitHeight=()=>{
    const value=Number(heightDraft);
    if(!heightDraft.trim()||!Number.isInteger(value)||value<36||value>216){setHeightError(t('settings.spectrumHeightInvalid'));return;}
    setSpectrumHeight(value);setHeightDraft(String(value));setHeightError('');
  };
  const [swapWheel,setSwapWheel]=useTimelineSwapWheel();
  const [swapBoundaryDrag,setSwapBoundaryDrag]=useTimelineSwapBoundaryDrag();
  const [defaultBeatSubdivision,setDefaultBeatSubdivision]=useDefaultBeatSubdivision();
  const [snapToleranceMs,setSnapToleranceMs]=useTimelineSnapTolerance();
  const [snapToleranceDraft,setSnapToleranceDraft]=useState(String(snapToleranceMs));
  const [snapToleranceError,setSnapToleranceError]=useState('');
  useEffect(()=>{setSnapToleranceDraft(String(snapToleranceMs));setSnapToleranceError('');},[snapToleranceMs]);
  const commitSnapTolerance=()=>{
    const value=Number(snapToleranceDraft);
    if(!snapToleranceDraft.trim()||!Number.isInteger(value)||value<0||value>250){setSnapToleranceError(t('settings.snapToleranceInvalid'));return;}
    setSnapToleranceMs(value);setSnapToleranceDraft(String(value));setSnapToleranceError('');
  };
  const [snapAnchors,setSnapAnchor]=useTimelineSnapAnchors();
  const [pitchView,setPitchView]=useTimelinePitchView();
  const [layers,setLayer]=useTimelineVisibility();
  const [ignored,setIgnored]=useStagingIgnoredCharacters();
  const [ignoredDraft,setIgnoredDraft]=useState(ignored);
  useEffect(()=>setIgnoredDraft(ignored),[ignored]);
  const [splitRaw,setSplitRaw]=usePreference(quickSplitKey,JSON.stringify(DEFAULT_SEGMENT_OPTIONS));
  const splitOptions:SegmentOptions={...DEFAULT_SEGMENT_OPTIONS,...JSON.parse(splitRaw)};
  const setSplit=<K extends keyof SegmentOptions>(key:K,value:SegmentOptions[K])=>setSplitRaw(JSON.stringify({...splitOptions,[key]:value}));
  const [page,setPage]=useState(initial);
  const [downloadGroup,setDownloadGroup]=useState<string>();
  const restoreDownloadFocus=useRef<string|undefined>(undefined);
  const settingsContent=useRef<HTMLDivElement>(null);
  const openDownloads=(category:string)=>{setDownloadGroup(category);setPage('downloads');};
  const returnToModels=(category?:string)=>{restoreDownloadFocus.current=category??'models';setPage('models');};
  useEffect(()=>{
    if(page==='models'&&restoreDownloadFocus.current){
      if(restoreDownloadFocus.current==='models')settingsContent.current?.parentElement?.querySelector<HTMLElement>('[data-settings-page="models"]')?.focus();
      else settingsContent.current?.querySelector<HTMLElement>(`[data-model-download-category="${restoreDownloadFocus.current}"]`)?.focus();
      restoreDownloadFocus.current=undefined;
    }
  },[page]);
  const [display]=usePreference('studio:editor-display','advanced');
  const [theme,setTheme]=usePreference('lazulite-editor-theme','light');
  const [columns,setColumns]=usePreference(COLUMN_STORAGE,JSON.stringify(COLUMN_DEFAULTS));
  const columnValues={...readColumnPreferences(),...JSON.parse(columns)};
  const [skipAlignment,setSkipAlignment]=usePreference('studio:background-skip-alignment',true);
  const [syncStyle,setSyncStyle]=useSyncStyle();
  const [skipSync,setSkipSync]=usePreference('studio:background-skip-sync',true);
  const [autoPitch,setAutoPitch]=usePreference('studio:auto-analyze-pitch',true);
  const [particles,setParticles]=usePreference('studio:convert-particles',true);
  const [highlight,setHighlight]=usePreference('studio:kana-highlight',defaultKanaHighlight);
  const [draft,setDraft]=useState(highlight),[error,setError]=useState('');
  const [translation,setTranslation]=usePreference('studio:preview-translation',true);
  const [romanization,setRomanization]=usePreference('studio:preview-romanization',true);
  const [hide,setHide]=usePreference('studio:preview-hide',false);
  const [karaokeAutoScroll,setKaraokeAutoScroll]=usePreference('studio:karaoke-preview-auto-scroll',true);
  const [fade,setFade]=usePreference('studio:preview-fade',0.5);
  useEffect(()=>{applyTheme(theme);},[theme]);
  const categories=[['appearance','settings.appearance'],['editing','settings.editing'],['sync','editor.sync'],['models','settings.modelsResources'],['downloads','settings.modelDownloads'],['compute','settings.computeAnalysis'],['timeline','settings.timeline'],['shortcuts','menu.shortcuts'],['preview','settings.preview']] as const;
  const title=page==='amll'?t('menu.amll'):t(categories.find(([key])=>key===page)![1]);
  return <SettingsDialog wide title={t('menu.settings')} feedback={saveError?{id:'save-error',text:saveError,onDismiss:()=>setSaveError('')}:null} close={close}><div className={styles.layout}>
    <nav aria-label={t('menu.settings')} className={`${styles.navigation} ${fields.navigation}`}><strong>{t('settings.studio')}</strong>
      {categories.map(([key,label])=><button key={key} data-settings-page={key} data-role="secondary" aria-current={page===key?'page':undefined} onClick={()=>{if(key==='downloads')setDownloadGroup(undefined);setPage(key);}}>{t(label)}</button>)}
      <strong className={styles.project}>{t('settings.project')}</strong>
      <button data-role="secondary" disabled={!amll} aria-current={page==='amll'?'page':undefined} onClick={()=>setPage('amll')}>{t('menu.amll')}</button>{!amll&&<small>{t('settings.openProject')}</small>}
    </nav>
    <div ref={settingsContent} className={styles.content}><h2>{title}</h2>
      {page==='appearance'&&<><LanguageSelector/><SettingField label={t('settings.theme')}><Select aria-label={t('settings.theme')} value={theme} onChange={e=>setTheme(e.target.value)}><option value="light">{t('menu.light')}</option><option value="dark">{t('menu.dark')}</option></Select></SettingField>
        <SettingField label={t('settings.editorDisplay')}><Select aria-label={t('settings.editorDisplay')} value={display} onChange={e=>changeEditorDisplay(e.target.value as EditorDisplay)}><option value="simple">{t('settings.simpleMode')}</option><option value="advanced">{t('settings.advancedMode')}</option></Select></SettingField>
        {(['outlineVisible','inspectorVisible'] as const).map(key=><SettingToggle key={key} label={t(key==='outlineVisible'?'menu.outline':'menu.inspector')} checked={columnValues[key]} onChange={value=>setColumns(JSON.stringify({...columnValues,[key]:value}))}/>)}
        <SettingField label={t('settings.resetWidths')}><IconButton icon="refresh" data-role="secondary" label={t('settings.resetWidths')} onClick={()=>setColumns(JSON.stringify({...columnValues,outlineWidth:COLUMN_DEFAULTS.outlineWidth,inspectorWidth:COLUMN_DEFAULTS.inspectorWidth}))}/></SettingField></>}
      {page==='sync'&&<><SettingField label={t('settings.syncStyle')}><Select aria-label={t('settings.syncStyle')} value={syncStyle} onChange={e=>setSyncStyle(e.target.value as SyncStyle)}><option value="sug">StrangeUtaGame</option><option value="amll">AMLL</option></Select></SettingField><SettingToggle label={t('settings.backgroundSkipSync')} checked={skipSync} onChange={setSkipSync}/></>}
      {page==='editing'&&<><SettingToggle label={t('settings.backgroundSkipAlignment')} checked={skipAlignment} onChange={setSkipAlignment}/><SettingToggle label={t('settings.convertParticles')} disabled={isBrowserRuntime} checked={particles} onChange={setParticles}/><SettingField label={t('settings.defaultHighlight')} error={error}><input value={draft} onChange={e=>setDraft(e.target.value)} onBlur={()=>{try{const value=normalizeKanaHighlight(draft);setHighlight(value);setDraft(value);setError('');}catch(cause){setError(formatMessage(errorMessage(cause)));}}}/></SettingField><h3>{t('settings.quickSplit')}</h3>
        <SettingToggle label={t('segment.cjk')} checked={splitOptions.splitCjk} onChange={v=>setSplit('splitCjk',v)}/>
        <SettingToggle label={t('segment.japaneseMora')} checked={splitOptions.japaneseMora} disabled={!splitOptions.splitCjk} onChange={v=>setSplit('japaneseMora',v)}/>
        <SettingField label={t('segment.western')}><Select value={splitOptions.western} onChange={e=>setSplit('western',e.target.value as SegmentOptions['western'])}><option value="word">{t('segment.words')}</option><option value="syllable">{t('segment.syllables')}</option></Select></SettingField>
        {splitOptions.western==='syllable'&&<SettingField label={t('segment.language')}><Select value={splitOptions.language} onChange={e=>setSplit('language',e.target.value as SegmentOptions['language'])}>{SYLLABLE_LANGUAGES.map(([value,label])=><option key={value} value={value}>{label}</option>)}</Select></SettingField>}
        <SettingField label={t('segment.punctuation')}><Select value={splitOptions.punctuation} onChange={e=>setSplit('punctuation',e.target.value as SegmentOptions['punctuation'])}><option value="merge">{t('segment.adjacent')}</option><option value="separate">{t('segment.separate')}</option></Select></SettingField>
        <SettingField label={t('segment.whitespace')}><Select value={splitOptions.whitespace} onChange={e=>setSplit('whitespace',e.target.value as SegmentOptions['whitespace'])}>{(['next','previous','separate'] as const).map(value=><option key={value} value={value}>{t(value==='separate'?'segment.keepSeparate':`segment.${value}`)}</option>)}</Select></SettingField>
      </>}
      {(page==='models'||page==='downloads')&&(isBrowserRuntime?<DesktopOnlyNotice/>:<ModelSettingsPage page={page} close={close} initialGroup={downloadGroup} openDownloads={openDownloads} returnToModels={returnToModels}/>)}
      {page==='compute'&&(isBrowserRuntime ? <DesktopOnlyNotice/> : <><DeviceSettings embedded/><SettingToggle label={t('pitch.autoAnalyze')} checked={autoPitch} onChange={setAutoPitch}/><AlignmentDefaults/></>)}
      {page==='timeline'&&<><SettingField label={t('settings.autoExpand')}><Select aria-label={t('settings.autoExpand')} value={autoExpand} onChange={e=>setAutoExpand(e.target.value as AutoExpandMode)}>{(['always','follow','off'] as const).map(mode=><option key={mode} value={mode}>{t(`settings.autoExpand.${mode}`)}</option>)}</Select></SettingField><SettingToggle label={t('settings.swapWheel')} checked={swapWheel} onChange={setSwapWheel}/><SettingToggle label={t('settings.swapBoundaryDrag')} checked={swapBoundaryDrag} onChange={setSwapBoundaryDrag}/><SettingField label={t('settings.stagingIgnored')}><input aria-label={t('settings.stagingIgnored')} name="staging-ignored-characters" autoComplete="off" spellCheck={false} value={ignoredDraft} onChange={e=>setIgnoredDraft(e.target.value)} onBlur={()=>setIgnored(ignoredDraft)} onKeyDown={e=>{if(e.key==='Enter'){setIgnored(ignoredDraft);e.currentTarget.blur();}if(e.key==='Escape'&&ignoredDraft!==ignored){setIgnoredDraft(ignored);e.stopPropagation();}}}/></SettingField><SettingField label={t('settings.spectrumHeight')} description={t('settings.spectrumHeightRange')} error={heightError} errorId="spectrum-height-error"><input type="number" min={36} max={216} step={1} name="spectrum-height" autoComplete="off" aria-label={t('settings.spectrumHeight')} aria-invalid={!!heightError} aria-describedby={heightError?'spectrum-height-error':undefined} value={heightDraft} onChange={e=>{setHeightDraft(e.target.value);setHeightError('');}} onBlur={commitHeight} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commitHeight();}if(e.key==='Escape'){e.stopPropagation();setHeightDraft(String(spectrumHeight));setHeightError('');}}}/><span>px</span></SettingField><h3>{t('settings.beatAndSnap')}</h3><SettingField label={t('settings.defaultBeatSubdivision')}><Select aria-label={t('settings.defaultBeatSubdivision')} value={defaultBeatSubdivision} onChange={e=>setDefaultBeatSubdivision(e.target.value as BeatSubdivision)}>{(['1/4','1/8','1/16'] as const).map(item=><option key={item} value={item}>{item}</option>)}</Select></SettingField><SettingField label={t('settings.snapTolerance')} description={t('settings.snapToleranceRange')} error={snapToleranceError} errorId="snap-tolerance-error"><input type="number" min={0} max={250} step={1} name="snap-tolerance-ms" autoComplete="off" aria-label={t('settings.snapTolerance')} aria-invalid={!!snapToleranceError} aria-describedby={snapToleranceError?'snap-tolerance-error':undefined} value={snapToleranceDraft} onChange={e=>{setSnapToleranceDraft(e.target.value);setSnapToleranceError('');}} onBlur={commitSnapTolerance} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commitSnapTolerance();}if(e.key==='Escape'){e.stopPropagation();setSnapToleranceDraft(String(snapToleranceMs));setSnapToleranceError('');}}}/><span>ms</span></SettingField><SettingToggle label={t('settings.snapAnchorBeat')} checked={snapAnchors.beat} onChange={value=>setSnapAnchor('beat',value)}/><SettingToggle label={t('settings.snapAnchorNote')} checked={snapAnchors.note} onChange={value=>setSnapAnchor('note',value)}/><SettingToggle label={t('media.beatGrid')} checked={layers.beat} onChange={value=>setLayer('beat',value)}/><SettingField label={t('settings.pitchView')}><Select value={pitchView} onChange={event=>setPitchView(event.target.value as 'collapsed'|'expanded')}><option value="collapsed">{t('settings.pitchCollapsed')}</option><option value="expanded">{t('settings.pitchExpanded')}</option></Select></SettingField><TimelineTrackSettings/></>}
      {page==='shortcuts'&&<ShortcutDialog embedded close={close}/>}
      {page==='preview'&&<><h3>{t('settings.amllPreview')}</h3>{[[translation,setTranslation,'capability.translation'],[romanization,setRomanization,'capability.romanization'],[hide,setHide,'preview.hidePlayed']].map(([value,set,label])=><SettingToggle key={String(label)} label={t(String(label))} checked={Boolean(value)} onChange={set as (value:boolean)=>void}/>)}<SettingField label={t('preview.gradient')}><input type="range" min="0.05" max="1.5" step="0.05" value={fade} onChange={e=>setFade(Number(e.target.value))}/></SettingField><h3>{t('settings.karaokePreview')}</h3><SettingToggle label={t('settings.karaokePreviewAutoScroll')} checked={karaokeAutoScroll} onChange={setKaraokeAutoScroll}/></>}
      {page==='amll'&&<fieldset className={fields.group} disabled={locked}>{amll}</fieldset>}
    </div>
  </div></SettingsDialog>;
}

function ModelSettingsPage({page,close,initialGroup,openDownloads,returnToModels}:{page:'models'|'downloads';close:()=>void;initialGroup?:string;openDownloads:(category:string)=>void;returnToModels:(category?:string)=>void}) {
  const {t}=useTranslation();
  const downloads=useModelDownloads();
  const directoryLocked=(category:string)=>downloads.data?.groups.some(group=>group.id===category&&group.busy)??false;
  return <SettingsPanel embedded hideTitle title={t('settings.modelsResources')} close={close}
    feedback={downloads.isError?{id:'download-catalog-error',text:downloads.error.message,actions:<button data-role="secondary" onClick={()=>void downloads.refetch()}>{t('common.retry')}</button>}:null}>
    {page==='models'?<><VocalModels onDownload={()=>openDownloads('vocal')} directoryLocked={directoryLocked('vocal')}/><AlignmentModelsDialog embedded close={close} onDownload={()=>openDownloads('alignment')} directoryLocked={directoryLocked('alignment')}/><PitchModels onDownload={()=>openDownloads('pitch')} directoryLocked={directoryLocked('pitch')}/><DictionaryManager embedded close={close}/></>:
      downloads.data?<ModelDownloads catalog={downloads.data} initialGroup={initialGroup} returnToModels={returnToModels}/>:downloads.isPending?<p>{t('alignment.checkingModels')}</p>:null}
  </SettingsPanel>;
}
