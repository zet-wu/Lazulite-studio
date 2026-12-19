import { message, MessageError } from './messages';
import { timeEnvelope } from './lyric-commands';
import { intersectSegments } from './time-boundaries';
import type { Acoustics, ProjectDocument } from './project-document';
import { validateSegments } from './project-document';
import { isBackgroundLine, type TimeMs } from './lyric-document';

export const smartExtendModes = ['auto', 'on', 'off'] as const;
export type SmartExtendMode = typeof smartExtendModes[number];

export type SmartExtendMetadata = {
  applied: boolean;
  source: 'off' | 'game_chain' | 'rms_fallback';
  pitch_job_id: string | null;
  pitch_model_id: string | null;
  fallback_reason: 'original_audio' | 'pitch_not_available' | 'pitch_empty' | null;
};

type Endpoint = { time: number; source: string } | null;
export type AlignmentResult = {
  kind: 'alignment';
  smart_extend?: SmartExtendMetadata;
  selection?: string[] | null;
  line_role?: 'all' | 'main' | 'background';
  vocal_result_id?: string | null;
  vocal_segments?: Acoustics['segments'] | null;
  normalization?: { clipped: number; dropped: number };
  binding: { project_id: string; revision: string; asset_id: string };
  alignment: { schema: 'lazulite-japanese-result-v1'; units: { unit_id: string; line_id: string; proposed_timing: { start: Endpoint; end: Endpoint } }[] };
  mapping: { unit_id: string; object_id: string; word_id: string; line_id: string; kind: 'word' | 'ruby' }[];
  scope: {object_id:string; word_id:string; line_id:string; kind:'word'|'ruby'; target_ids:string[]}[];
  acoustics: Acoustics | null;
  fusion_models?: string[];
  object_timings?: Record<string, { start: Endpoint; end: Endpoint }>;
};
type Pair = { beginMs: TimeMs; endMs: TimeMs };
export function mergeAlignment(project: ProjectDocument, result: AlignmentResult, durationMs: number, clearUnmatched = false, gapThresholdMs: number | null = null) {
  if (gapThresholdMs !== null && (!Number.isSafeInteger(gapThresholdMs) || gapThresholdMs <= 0)) throw new MessageError(message('alignment.gapThreshold'));
  if (result.alignment.schema !== 'lazulite-japanese-result-v1') throw new MessageError(message('alignment.resultVersion'));
  const selection = result.selection ? new Set(result.selection) : null;
  if (selection && (selection.size < 1 || selection.size !== result.selection!.length)) throw new MessageError(message('alignment.rangeMismatch'));
  const next = structuredClone(project), skipped = new Set(selection ? [] : project.editing.skippedAlignmentLineIds);
  for (const line of project.lyrics.lines) {
    if (result.line_role === 'main' && isBackgroundLine(line) || result.line_role === 'background' && !isBackgroundLine(line)) skipped.add(line.id);
  }
  const units = new Map(result.alignment.units.map(unit => [unit.unit_id, unit]));
  if (units.size !== result.alignment.units.length) throw new MessageError(message('alignment.duplicateIds'));
  const groups = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const item of result.mapping) {
    const line = project.lyrics.lines.find(line => line.id === item.line_id);
    const word = line?.words.find(word => word.id === item.word_id);
    if (!line || !word || skipped.has(line.id) || (item.kind === 'word' ? item.object_id !== word.id : !word.rubyUnits.some(r => r.id === item.object_id)) || seen.has(item.unit_id) || units.get(item.unit_id)?.line_id !== line.id) throw new MessageError(message('alignment.sourceMismatch'));
    seen.add(item.unit_id);
    groups.set(item.object_id, [...(groups.get(item.object_id) ?? []), item.unit_id]);
  }
  if (seen.size !== units.size) throw new MessageError(message('alignment.mappingIncomplete'));
  const leaves = project.lyrics.lines.filter(l => !skipped.has(l.id)).flatMap(l => l.words.flatMap(w =>
    w.rubyUnits.length ? w.rubyUnits.map(r => ({object_id:r.id,word_id:w.id,line_id:l.id,kind:'ruby'})) : [{object_id:w.id,word_id:w.id,line_id:l.id,kind:'word'}])).filter(leaf => !selection || selection.has(leaf.object_id));
  const scope = new Map(result.scope.map(item => [item.object_id,item]));
  if ([...groups.keys()].some(id => !scope.has(id)) || scope.size !== result.scope.length || scope.size !== leaves.length || selection && leaves.length !== selection.size || leaves.some(leaf => {
    const item = scope.get(leaf.object_id);
    return !item || item.word_id !== leaf.word_id || item.line_id !== leaf.line_id || item.kind !== leaf.kind
      || JSON.stringify(item.target_ids) !== JSON.stringify(groups.get(leaf.object_id) ?? []);
  })) throw new MessageError(message('alignment.rangeMismatch'));
  const retained: { id: string; reason: string }[] = [];
  const cleared: string[] = [];
  const adoptedComplete = new Set<string>();
  let mergedGaps = 0;
  const segments = [...(result.vocal_segments ?? (result.acoustics ?? project.acoustics).segments)].sort((a,b) => a.beginMs - b.beginMs);
  function continuouslyCovered(begin: number, end: number) {
    let covered = begin;
    for (const segment of segments) {
      if (segment.endMs <= covered) continue;
      if (segment.beginMs > covered) return false;
      covered = segment.endMs;
      if (covered >= end) return true;
    }
    return false;
  }
  const endpoint = (value: Endpoint): TimeMs => value === null ? null : Math.round(value.time * 1000);
  const legal = (pair: Pair, upper = Number.MAX_SAFE_INTEGER) => [pair.beginMs, pair.endMs].every(t => t === null || Number.isSafeInteger(t) && t >= 0 && t <= upper) && (pair.beginMs === null || pair.endMs === null || pair.beginMs < pair.endMs);
  function merge(id: string, old: Pair, proposed: Pair): Pair {
    if (!legal(proposed, durationMs)) { retained.push({id, reason:'alignment.invalidEndpoint'}); return old; }
    if (proposed.beginMs !== null && proposed.endMs !== null) adoptedComplete.add(id);
    if (clearUnmatched) {
      if (old.beginMs !== null && proposed.beginMs === null || old.endMs !== null && proposed.endMs === null) cleared.push(id);
      return proposed;
    }
    if (proposed.beginMs === null && proposed.endMs === null) { retained.push({id, reason: 'alignment.noConsecutiveEndpoints'}); return old; }
    const candidate = { beginMs: proposed.beginMs ?? old.beginMs, endMs: proposed.endMs ?? old.endMs };
    if (!legal(candidate)) { retained.push({id, reason: 'alignment.quantizedInvalid'}); return old; }
    if (proposed.beginMs === null || proposed.endMs === null) retained.push({id, reason:'alignment.partialEndpoints'});
    return candidate;
  }
  function adopt(id: string, old: Pair): Pair {
    const processed = result.object_timings?.[id];
    if (result.fusion_models && processed) {
      return merge(id, old, {beginMs:endpoint(processed.start),endMs:endpoint(processed.end)});
    }
    const ids = groups.get(id);
    if (!ids?.length) return clearUnmatched ? merge(id,old,{beginMs:null,endMs:null}) : old;
    if (ids.some(uid => {const timing=units.get(uid)!.proposed_timing;return !legal({beginMs:endpoint(timing.start),endMs:endpoint(timing.end)}, durationMs);})) {
      retained.push({id,reason:'alignment.invalidEndpoint'}); return old;
    }
    const proposedPairs = ids.map((uid) => {
      const timing = units.get(uid)!.proposed_timing;
      return { beginMs: endpoint(timing.start), endMs: endpoint(timing.end) };
    });
    const proposedEnvelope = proposedPairs.length === 1 ? proposedPairs[0] : timeEnvelope(proposedPairs);
    return merge(id, old, processed ? {beginMs:endpoint(processed.start),endMs:endpoint(processed.end)} : proposedEnvelope);
  }
  function envelope(old: Pair, children: Pair[]): Pair {
    if (!children.length) return clearUnmatched ? {beginMs:null,endMs:null} : old;
    const proposed = timeEnvelope(children);
    // Parents do not count as retained/cleared leaf objects.
    const candidate = clearUnmatched ? proposed : {beginMs:proposed.beginMs ?? old.beginMs,endMs:proposed.endMs ?? old.endMs};
    return timeEnvelope([candidate, ...children]);
  }
  for (const [lineIndex, line] of next.lyrics.lines.entries()) {
    if (skipped.has(line.id)) continue;
    if (selection && !line.words.some(word => scope.has(word.id) || word.rubyUnits.some(unit => scope.has(unit.id)))) continue;
    const before = JSON.stringify(line.words);
    const lineLeaves = line.words.flatMap<Pair & {id:string}>(word => word.rubyUnits.length ? word.rubyUnits : [word]);
    for (const leaf of lineLeaves) if (scope.has(leaf.id)) Object.assign(leaf, adopt(leaf.id, leaf));
    if (gapThresholdMs !== null) {
      let previous: (Pair & {id:string}) | undefined;
      for (const leaf of lineLeaves) {
        if (!scope.has(leaf.id)) { previous = undefined; continue; }
        // Only authoritative omitted, finally untimed separators are transparent.
        if (!scope.get(leaf.id)!.target_ids.length && leaf.beginMs === null && leaf.endMs === null) continue;
        if (!adoptedComplete.has(leaf.id)) { previous = undefined; continue; }
        if (previous) {
          const end = previous.endMs!, start = leaf.beginMs!;
          if (0 < start - end && start - end < gapThresholdMs && continuouslyCovered(end, start)) {
            previous.endMs = start;
            mergedGaps++;
          }
        }
        previous = leaf;
      }
    }
    for (const [wordIndex, word] of line.words.entries()) {
      if (word.rubyUnits.length && (!selection || word.rubyUnits.some(unit => scope.has(unit.id)))) {
        const original = project.lyrics.lines[lineIndex].words[wordIndex];
        if (clearUnmatched || JSON.stringify(word) !== JSON.stringify(original)) Object.assign(word, envelope(word, word.rubyUnits.filter(r => !clearUnmatched || !scope.has(r.id) || scope.get(r.id)!.target_ids.length)));
      }
    }
    const lineChanged = JSON.stringify(line.words) !== before;
    if (clearUnmatched || lineChanged) Object.assign(line, envelope(line, line.words.filter(word => selection ? true : clearUnmatched ? (word.rubyUnits.length ? word.rubyUnits.some(r => scope.get(r.id)!.target_ids.length) : scope.get(word.id)!.target_ids.length) : word.text.trim() || word.rubyUnits.length)));
  }
  if (result.acoustics) { validateSegments(result.acoustics.segments); validateSegments(result.acoustics.backingSegments); next.acoustics = {...result.acoustics, segments:intersectSegments(result.acoustics.segments,durationMs).segments}; }
  return { project: JSON.stringify(next) === JSON.stringify(project) ? project : next, retained, cleared, mergedGaps };
}


export function localAlignmentTargets(document: ProjectDocument['lyrics'], kind: 'lines' | 'words', ids: string[]) {
  const selected = new Set(ids);
  const lines = document.lines.filter(line => kind === 'lines' && selected.has(line.id));
  const words = document.lines.flatMap(line => line.words.filter(word => selected.has(kind === 'lines' ? line.id : word.id)));
  const units = words.flatMap<{id:string;beginMs:TimeMs;endMs:TimeMs}>(word =>
    word.rubyUnits.length ? word.rubyUnits.filter(unit => unit.reading.trim()) : word.text.trim() ? [word] : []);
  return { ids: units.map(unit => unit.id), envelopeIds: (kind === 'lines' ? lines : words).map(node => node.id), ...timeEnvelope([...lines, ...words, ...units]) };
}
