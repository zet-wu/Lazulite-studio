import {message,MessageError,type Message} from './messages';
import { isBackgroundLine, lineText, type LyricDocument, type LyricLine, type LyricWord } from './lyric-document';
export const amllLabels = {
  simplified: 'amll.simplified', noMultipleBackgrounds: 'amll.noMultipleBackgrounds', noChorus: 'amll.noChorus', noWordAgents: 'amll.noWordAgents', noIndependentBackground: 'amll.noIndependentBackground', noStandaloneBackground: 'amll.noStandaloneBackground',
} as const;
export type AmllRule = keyof typeof amllLabels;
export type AmllSettings = Record<AmllRule, boolean>;
export const createAmllSettings = (): AmllSettings => ({ simplified: false, noMultipleBackgrounds: true, noChorus: false, noWordAgents: true, noIndependentBackground: false, noStandaloneBackground: false });
export const amllDependencies: AmllRule[] = ['noChorus', 'noWordAgents', 'noIndependentBackground', 'noStandaloneBackground'];
export const sameAgents = (a: string[], b: string[]) => a.length === b.length && a.every(id => b.includes(id));
export const lineAgents = (doc: LyricDocument, line: LyricLine, byId?: Map<string, LyricLine>): string[] => line.agentRefs.length ? line.agentRefs : line.backgroundOf ? (byId ? byId.get(line.backgroundOf) : doc.lines.find(item => item.id === line.backgroundOf))!.agentRefs : [];
export const wordAgents = (doc: LyricDocument, line: LyricLine, word: LyricWord, byId?: Map<string, LyricLine>) => word.agentRefs ?? lineAgents(doc, line, byId);
export type AmllIssue = { id: string; lineId?: string; wordId?: string; agentId?: string; message: string; detail?:Message };
export type AmllResults = Record<AmllRule, AmllIssue[]>;
export function checkAmll(doc: LyricDocument): AmllResults {
  const result: AmllResults = { simplified: [], noMultipleBackgrounds: [], noChorus: [], noWordAgents: [], noIndependentBackground: [], noStandaloneBackground: [] };
  for (const agent of doc.agents) if (!['v1','v2'].includes(agent.id) || agent.type !== 'person' || agent.name !== null || agent.actorRef) result.simplified.push({id:agent.id,agentId:agent.id,message:'自定义歌手不符合简化歌手模型',detail:message('amll.customSinger')});
  const byId = new Map(doc.lines.map(line => [line.id, line]));
  const backgrounds = new Map<string, LyricLine[]>();
  for (const line of doc.lines) {
    const base = { id:line.id, lineId:line.id, message:lineText(line) };
    if (line.backgroundOf) { const group=backgrounds.get(line.backgroundOf)??[]; group.push(line);backgrounds.set(line.backgroundOf,group); }
    else if (isBackgroundLine(line)) result.noStandaloneBackground.push(base);
    if (line.agentRefs.length>1) result.noChorus.push(base);
    const parent = line.backgroundOf ? byId.get(line.backgroundOf) ?? null : null;
    if (parent && (!sameAgents(lineAgents(doc,line,byId),parent.agentRefs) || line.words.some(word=>!sameAgents(wordAgents(doc,line,word,byId),parent.agentRefs)))) result.noIndependentBackground.push(base);
    for (const word of line.words) {
      const item = {id:word.id,lineId:line.id,wordId:word.id,message:word.text};
      if (word.agentRefs?.length) result.noWordAgents.push(item);
      if ((word.agentRefs?.length??0)>1) result.noChorus.push(item);
    }
  }
  for (const [id,group] of backgrounds) if(group.length>1) result.noMultipleBackgrounds.push({id,lineId:id,message:`${group.length} 条背景，${group.length-1} 条多余背景`,detail:message('amll.extraBackgrounds',{count:group.length,extra:group.length-1})});
  return result;
}
export function ruleCount(result: AmllResults, rule: AmllRule) { return result[rule].length + (rule==='simplified' ? amllDependencies.reduce((n,key)=>n+result[key].length,0) : 0); }
export function validateAmllSettings(settings: AmllSettings) {
  if (!settings || Object.keys(settings).length!==6 || Object.keys(amllLabels).some(key=>typeof settings[key as AmllRule]!=='boolean')) throw new MessageError(message('amll.invalidSettings'));
  if (settings.simplified && amllDependencies.some(key=>!settings[key])) throw new MessageError(message('amll.dependenciesRequired'));
}
export function assertAmll(doc: LyricDocument, settings: AmllSettings) {
  validateAmllSettings(settings);
  const results=checkAmll(doc);
  for (const key of Object.keys(amllLabels) as AmllRule[]) if(settings[key] && ruleCount(results,key)) throw new MessageError(message(`amll.conflict.${key}`));
}
export function validateAgents(doc: LyricDocument) {
  const ids=new Set(doc.agents.map(agent=>agent.id));
  if(ids.size!==doc.agents.length)throw new MessageError(message('amll.duplicateSinger'));
  for(const line of doc.lines) for(const refs of [line.agentRefs,...line.words.map(word=>word.agentRefs)]) if(refs!==undefined && (!Array.isArray(refs)||new Set(refs).size!==refs.length||refs.some(id=>!ids.has(id)))) throw new MessageError(message('amll.invalidSingerReference'));
  for(const line of doc.lines) for(const word of line.words) if(word.agentRefs && !word.agentRefs.length) throw new MessageError(message('amll.clearSingerField'));
}
export function preserveWordAgents(doc: LyricDocument, from: LyricLine, to: LyricLine, word: LyricWord): LyricWord {
  if (word.agentRefs) return word;
  const effective=wordAgents(doc,from,word);
  if(sameAgents(effective,lineAgents(doc,to))) return word;
  if(!effective.length) throw new MessageError(message('amll.unassignedWord'));
  return {...word,agentRefs:[...effective]};
}
export function displayLines(doc: LyricDocument, order: string[]) {
  const byId=new Map(doc.lines.map(line=>[line.id,line]));
  const included=new Set(order);
  return [...order.flatMap(id=>byId.has(id)?[byId.get(id)!]:[]),...doc.lines.filter(line=>!included.has(line.id))];
}
export function groupDisplayLines(doc: LyricDocument, before: string[]) {
  const beforeSet = new Set(before);
  const bgByParent = new Map<string, LyricLine[]>();
  for (const item of doc.lines) {
    if (!item.backgroundOf) continue;
    let group = bgByParent.get(item.backgroundOf);
    if (!group) { group = []; bgByParent.set(item.backgroundOf, group); }
    group.push(item);
  }
  return doc.lines.filter(line=>!line.backgroundOf).flatMap(line=>{
    const bg = bgByParent.get(line.id) ?? [];
    return [...bg.filter(item=>beforeSet.has(item.id)),line,...bg.filter(item=>!beforeSet.has(item.id))];
  });
}
