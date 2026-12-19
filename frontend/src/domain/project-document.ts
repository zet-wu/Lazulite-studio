import {defaultBackgroundDefaults, type BackgroundDefaults} from './project-editing';
import { message, MessageError, messageList } from './messages';
import { cueProblem, createKaraoke, reconcileKaraoke, applyKaraoke, type Karaoke, type KaraokeCommand } from './karaoke';
import { assertAmll, checkAmll, createAmllSettings, amllDependencies, displayLines, groupDisplayLines, lineAgents, type AmllRule, type AmllSettings } from './amll-compatibility';
import { createProjectEditing, type ProjectEditing } from './project-editing';
import { applyLyricTransaction, type LyricCommand } from './lyric-commands';
import { createLyricDocument, isBackgroundLine, type LyricDocument } from './lyric-document';

export type VocalSegment = { id: string; beginMs: number; endMs: number };
export type BeatGrid = { bpm: number; gridOffsetMs: number; subdivision: '1/4' | '1/8' | '1/16' };
export type Acoustics = { analysisId: string | null; segments: VocalSegment[]; backingAnalysisId: string | null; backingSegments: VocalSegment[] };
export type ProjectDocument = {
  schemaVersion: 'studio-project-v9';
  lyrics: LyricDocument;
  karaoke: Karaoke;
  amll: AmllSettings;
  lineOrder: string[];
  acoustics: Acoustics;
  editing: ProjectEditing;
  beatGrid?: BeatGrid;
};
export type ProjectSnapshot = Omit<ProjectDocument, 'lyrics' | 'acoustics'> & { lyrics: { draftTtml: string }; acoustics: Omit<Acoustics, 'backingAnalysisId'|'backingSegments'> & Partial<Pick<Acoustics, 'backingAnalysisId'|'backingSegments'>> };
export type ProjectEditorState = { present: ProjectDocument; past: ProjectDocument[]; future: ProjectDocument[] };
export type ProjectCommand = { type: 'karaoke'; command: KaraokeCommand } | { type: 'alignment'; source: ProjectDocument; project: ProjectDocument } | { type: 'amll-setting'; rule: AmllRule; enabled: boolean } | { type: 'background-position'; lineId: string; before: boolean } | { type: 'amll-batch'; rule: AmllRule; ids?: string[]; duetAgents?: string[] } | { type: 'duet'; lineId: string; duet: boolean } | { type: 'lyrics'; command: LyricCommand } | { type: 'acoustics'; acoustics: Acoustics } | { type: 'beat-grid'; beatGrid: BeatGrid | null };
export function createProjectDocument(lyrics = createLyricDocument()): ProjectDocument {
  return { schemaVersion: 'studio-project-v9', lyrics, karaoke: createKaraoke(lyrics), amll: createAmllSettings(), lineOrder: [], editing: createProjectEditing(), acoustics: { analysisId: null, segments: [], backingAnalysisId: null, backingSegments: [] } };
}
export function validateSegments(segments: VocalSegment[]) {
  const ids = new Set<string>();
  for (const segment of segments) {
    if (!segment.id || ids.has(segment.id) || !Number.isSafeInteger(segment.beginMs) || !Number.isSafeInteger(segment.endMs) || segment.beginMs < 0 || segment.beginMs >= segment.endMs) throw new MessageError(message('project.segmentInvalid'));
    ids.add(segment.id);
  }
}
export function createProjectEditorState(present: ProjectDocument): ProjectEditorState { return { present, past: [], future: [] }; }
export function executeProjectCommand(state: ProjectEditorState, command: ProjectCommand, defaults: BackgroundDefaults = defaultBackgroundDefaults): ProjectEditorState {
  let present: ProjectDocument;
  if (command.type === 'karaoke') {
    const karaoke = applyKaraoke(state.present.lyrics, state.present.karaoke, command.command);
    if (karaoke === state.present.karaoke) return state;
    present = { ...state.present, karaoke };
  } else if (command.type === 'alignment') {
    if (command.source !== state.present) throw new MessageError(message('project.alignmentStale'));
    if (command.project === state.present) return state;
    present = command.project;
  } else if (command.type === 'beat-grid') {
    const before = state.present.beatGrid, after = command.beatGrid;
    if (before?.bpm === after?.bpm && before?.gridOffsetMs === after?.gridOffsetMs && before?.subdivision === after?.subdivision) return state;
    present = { ...state.present };
    if (after) present.beatGrid = { ...after };
    else delete present.beatGrid;
  } else if (command.type === 'amll-setting') {
    const amll = {...state.present.amll};
    if (amll.simplified && amllDependencies.includes(command.rule)) throw new MessageError(message('project.simpleLocked'));
    amll[command.rule] = command.enabled;
    if (amll.simplified) for (const key of amllDependencies) amll[key] = true;
    if (JSON.stringify(amll) === JSON.stringify(state.present.amll)) return state;
    present = {...state.present, amll};
  } else if (command.type === 'background-position') {
    const lineById = new Map(state.present.lyrics.lines.map(line => [line.id, line]));
    const line = lineById.get(command.lineId);
    if (!line?.backgroundOf) throw new MessageError(message('project.backgroundPrepend'));
    const shown=displayLines(state.present.lyrics,state.present.lineOrder);
    if((shown.indexOf(line)<shown.findIndex(item=>item.id===line.backgroundOf))===command.before)return state;
    const ids=shown.map(item=>item.id).filter(id=>id!==line.id);
    const parent=ids.indexOf(line.backgroundOf!);
    const end=ids.reduce((last,id,i)=>lineById.get(id)?.backgroundOf===line.backgroundOf ? Math.max(last,i):last,parent);
    ids.splice((command.before?parent:end+1),0,line.id);
    if(ids.join(' ')==shown.map(item=>item.id).join(' '))return state;
    present = {...state.present,lineOrder:ids};
  } else if (command.type === 'amll-batch' || command.type === 'duet') {
    const lyrics = structuredClone(state.present.lyrics);
    if(command.type==='duet') {
      if(!state.present.amll.simplified) throw new MessageError(message('project.simpleSingersRequired'));
      const line=lyrics.lines.find(line=>line.id===command.lineId);
      if(!line || isBackgroundLine(line)) throw new MessageError(message('project.chooseLead'));
      const id=command.duet?'v2':'v1';
      if(!lyrics.agents.some(agent=>agent.id===id)) lyrics.agents.push({id,name:null,type:'person'});
      line.agentRefs=[id];
      for(const bg of lyrics.lines) if(bg.backgroundOf===line.id) bg.agentRefs=[];
    } else {
      const ids=new Set(command.ids?.length?command.ids:checkAmll(lyrics)[command.rule].map(issue=>issue.id));
      const included=(id:string)=>ids.has(id);
        if(command.rule==='simplified') {
          const duetAgents=new Set(command.duetAgents);
          for(const line of lyrics.lines) {
            if (line.backgroundOf) {
              line.agentRefs=[];
            } else {
              delete line.isBackground;
              line.agentRefs=[duetAgents.has(line.agentRefs[0])?'v2':'v1'];
            }
            for(const word of line.words) delete word.agentRefs;
          }
          lyrics.agents=[{id:'v1',name:null,type:'person'},{id:'v2',name:null,type:'person'}];
        } else if(command.rule==='noMultipleBackgrounds') {
        const displayed=displayLines(lyrics,state.present.lineOrder);
        const byId=new Map(lyrics.lines.map(line=>[line.id,line]));
        const bgByParent=new Map<string,typeof lyrics.lines>();
        for(const line of lyrics.lines) if(line.backgroundOf){const group=bgByParent.get(line.backgroundOf)??[];group.push(line);bgByParent.set(line.backgroundOf,group);}
        let converted=false;
        for(const parent of lyrics.lines) {
          if(parent.backgroundOf||!included(parent.id)) continue;
          for(const bg of (bgByParent.get(parent.id)??[]).slice(1)) {
            bg.agentRefs=[...lineAgents(lyrics,bg,byId)]; bg.backgroundOf=null; delete bg.isBackground; converted=true;
          }
        }
        if(converted) lyrics.lines=displayed;
      } else for(const line of lyrics.lines) {
        if(command.rule==='noChorus') {
          if(included(line.id)) line.agentRefs=line.agentRefs.slice(0,1);
          for(const word of line.words) if(included(word.id)&&word.agentRefs) word.agentRefs=word.agentRefs.slice(0,1);
        }
        if(command.rule==='noWordAgents') for(const word of line.words) if(included(word.id)) delete word.agentRefs;
        if(command.rule==='noIndependentBackground'&&line.backgroundOf&&included(line.id)) {line.agentRefs=[];for(const word of line.words) delete word.agentRefs;}
        if(command.rule==='noStandaloneBackground'&&!line.backgroundOf&&isBackgroundLine(line)&&included(line.id)) delete line.isBackground;
      }
    }
    if(JSON.stringify(lyrics)===JSON.stringify(state.present.lyrics)) return state;
    const result=applyLyricTransaction(state.present.lyrics,{type:'replace-document',document:lyrics},state.present.editing, defaults);
    present={...state.present,...result, lineOrder:command.type==='amll-batch'&&command.rule==='noMultipleBackgrounds'?lyrics.lines.map(line=>line.id):state.present.lineOrder};
  } else if (command.type === 'lyrics') {
    const previous=displayLines(state.present.lyrics,state.present.lineOrder);
    const prevIndex=new Map(previous.map((item,idx)=>[item.id,idx]));
    const enrich = <T extends LyricCommand>(item: T): T => {
      if (item.type !== 'set-background-of' || item.parentLineId !== null || item.beforeParent !== undefined) return item;
      const source = state.present.lyrics.lines.find(line => line.id === item.lineId);
      if (!source?.backgroundOf) return item;
      const beforeParent = (prevIndex.get(source.id) ?? 0) < (prevIndex.get(source.backgroundOf) ?? -1);
      return { ...item, beforeParent };
    };
    const enrichedCommand: LyricCommand = command.command.type === 'batch'
      ? { ...command.command, commands: command.command.commands.map(enrich) }
      : enrich(command.command);
    const result = applyLyricTransaction(state.present.lyrics, enrichedCommand, state.present.editing, defaults);
    if (result.lyrics === state.present.lyrics && result.editing === state.present.editing) return state;
    let karaoke = state.present.karaoke;
    const commands = command.command.type === 'batch' ? command.command.commands : [command.command];
    for (const item of commands) if (item.type === 'insert-line' && item.line && item.sourceGroupId !== undefined) {
      const group = karaoke.groups.some(group=>group.id===item.sourceGroupId) ? item.sourceGroupId : '';
      karaoke = { ...karaoke, lineGroups: { ...karaoke.lineGroups, [item.line.id]: group } };
    }
    for (const item of commands) if (item.type === 'split-line') {
      const group = karaoke.lineGroups[item.lineId] ?? '';
      karaoke = { ...karaoke, lineGroups: { ...karaoke.lineGroups, ...Object.fromEntries(item.newLineIds.map(id => [id, group])) } };
    }
    const moved = new Set<string>();
    for (const item of commands) if (item.type === 'merge-lines') {
      const selected = state.present.lyrics.lines.filter(line => item.lineIds.includes(line.id));
      const group = selected.map(line => karaoke.lineGroups[line.id]).find(id => id && karaoke.groups.some(group => group.id === id)) ?? '';
      karaoke = { ...karaoke, lineGroups: { ...karaoke.lineGroups, [selected[0].id]: group } };
    }
    for (const item of commands) if (item.type === 'shift-lines') {
      karaoke = { ...karaoke, cues: karaoke.cues.map(cue => {
        if (!item.lineIds.includes(cue.anchor.lineId)) return cue;
        moved.add(cue.id);
        return { ...cue, beginMs: cue.beginMs + item.deltaMs, endMs: cue.endMs + item.deltaMs };
      }) };
    }
    if (moved.size) {
      const resultLineIndex = new Map(result.lyrics.lines.map((line, idx) => [line.id, idx]));
      for (const cue of karaoke.cues) if (moved.has(cue.id)) {
        const problem = cueProblem(result.lyrics, karaoke, cue);
        if (problem) throw new MessageError(messageList([message('project.cueLocation',{number:(resultLineIndex.get(cue.anchor.lineId) ?? -1)+1,text:cue.text}),message(problem)]));
      }
    }
    const ordering=commands.some(item=>item.type==='replace-document'&&item.editing)?result.lyrics.lines:previous;
    const orderingIndex=new Map(ordering.map((item,idx)=>[item.id,idx]));
    const before=ordering.filter((line,i)=>line.backgroundOf&&i<(orderingIndex.get(line.backgroundOf)??-1)).map(line=>line.id);
    const changedOrder=result.lyrics.lines.map(line=>line.id).join(' ')!==state.present.lyrics.lines.map(line=>line.id).join(' ');
    const detachedIds=new Set(commands.flatMap(item=>item.type==='set-background-of'&&item.parentLineId===null?[item.lineId]:[]));
    const nextOrder=changedOrder?groupDisplayLines(result.lyrics,before.filter(id=>!detachedIds.has(id))).map(line=>line.id):state.present.lineOrder;
    present = { ...state.present, ...result, karaoke, lineOrder:detachedIds.size&&!before.some(id=>!detachedIds.has(id))?[]:nextOrder };
  } else {
    validateSegments(command.acoustics.segments);
    validateSegments(command.acoustics.backingSegments);
    if (command.acoustics === state.present.acoustics) return state;
    present = { ...state.present, acoustics: command.acoustics };
  }
  if (present.lyrics !== state.present.lyrics) {
    const lineIds = new Set(present.lyrics.lines.map(line => line.id));
    present = { ...present, karaoke: reconcileKaraoke(present.lyrics, present.karaoke, state.present.lyrics), lineOrder: present.lineOrder.filter(id => lineIds.has(id)) };
  }
  if (present.lyrics !== state.present.lyrics || present.amll !== state.present.amll) assertAmll(present.lyrics, present.amll);
  return { present, past: [...state.past.slice(-255), state.present], future: [] };
}
export function undoProjectCommand(state: ProjectEditorState): ProjectEditorState {
  return !state.past.length ? state : { present: state.past.at(-1)!, past: state.past.slice(0, -1), future: [state.present, ...state.future] };
}
export function redoProjectCommand(state: ProjectEditorState): ProjectEditorState {
  return !state.future.length ? state : { present: state.future[0], past: [...state.past, state.present], future: state.future.slice(1) };
}

/** A source replacement keeps lyric history but removes every old acoustic state. */
export function clearAcousticHistory(state: ProjectEditorState): ProjectEditorState {
  const clean = (project: ProjectDocument): ProjectDocument => {
    const next = {...project, acoustics:{analysisId:null,segments:[],backingAnalysisId:null,backingSegments:[]}};
    delete next.beatGrid;
    return next;
  };
  const present = clean(state.present);
  const compact = (items: ProjectDocument[], anchor: ProjectDocument, reverse: boolean) => {
    const result: ProjectDocument[] = []; let previous=JSON.stringify(anchor);
    for(const item of reverse?[...items].reverse():items) {
      const next=clean(item), identity=JSON.stringify(next);
      if(identity!==previous){result.push(next);previous=identity;}
    }
    return reverse?result.reverse():result;
  };
  return {present,past:compact(state.past,present,true),future:compact(state.future,present,false)};
}
