import { intersectSegments } from './time-boundaries';
import { message, MessageError } from './messages';
import type { LyricDocument, TimeMs } from './lyric-document';
import type { Acoustics, VocalSegment } from './project-document';
import { validateSegments } from './project-document';
export class AssignmentError extends MessageError {
  constructor(key: string, readonly lineId: string, readonly objectIds: string[]) { super(message(key)); }
}
export function assignVocalSegment(document: LyricDocument, lineId: string, segment: VocalSegment): LyricDocument {
  validateSegments([segment]);
  const line = document.lines.find(item => item.id === lineId);
  if (!line) throw new MessageError(message('vocal.chooseLine'));
  const internal = [...document.translationTracks.flatMap(track => track.contents.filter(content => content.lineId === lineId)).flatMap(item => item.kind === 'timed' ? item.units : []), ...line.words.flatMap(w => [w, ...w.rubyUnits]), ...document.romanizationTracks.flatMap(t => t.contents.flatMap(c => c.lineId === lineId && c.kind === 'timed' ? c.units : []))];
  if (line.beginMs === null && line.endMs === null && internal.some(unit => unit.beginMs !== null || unit.endMs !== null)) throw new AssignmentError('vocal.defineLineTime', lineId, [lineId]);
  const delta = line.beginMs !== null ? segment.beginMs - line.beginMs : line.endMs !== null ? segment.endMs - line.endMs : 0;
  const invalid = [line, ...internal].filter(unit => [unit.beginMs, unit.endMs].some(t => t !== null && (!Number.isSafeInteger(t + delta) || t + delta < 0)));
  if (invalid.length) throw new AssignmentError('vocal.assignmentRange', lineId, invalid.map(x => x.id));
  const shift = <T extends { beginMs: TimeMs; endMs: TimeMs }>(unit: T): T => ({ ...unit, beginMs: unit.beginMs === null ? null : unit.beginMs + delta, endMs: unit.endMs === null ? null : unit.endMs + delta });
  // Freeze all incoming ends before moving the selected row. No recursive following.
  const lines = document.lines.map(item => {
    if (item.id !== lineId) return item;
    const moved = shift(item);
    if (item.beginMs === null && item.endMs === null) { moved.beginMs = segment.beginMs; moved.endMs = segment.endMs; }
    return { ...moved, words: item.words.map(word => ({ ...shift(word), rubyUnits: word.rubyUnits.map(shift) })) };
  });
  const romanizationTracks = document.romanizationTracks.map(track => {
    const contents = track.contents.map(content => content.lineId === lineId && content.kind === 'timed' ? { ...content, units: content.units.map(shift) } : content);
    return contents.every((c,i) => c === track.contents[i]) ? track : { ...track, contents };
  });
  const translationTracks = document.translationTracks.map(track => ({ ...track, contents: track.contents.map(content => content.lineId === lineId && content.kind === 'timed' ? { ...content, units: content.units.map(shift) } : content) }));
  return { ...document, lines, romanizationTracks, translationTracks };
}
export function editSegments(acoustics: Acoustics, operation: { type: 'put'; segment: VocalSegment } | { type: 'delete' | 'merge'; ids: string[] }): Acoustics {
  let segments: VocalSegment[];
  if (operation.type === 'put') {
    const index = acoustics.segments.findIndex(s => s.id === operation.segment.id);
    segments = index < 0 ? [...acoustics.segments, operation.segment] : acoustics.segments.map(s => s.id === operation.segment.id ? operation.segment : s);
  } else {
    const sorted = [...acoustics.segments].sort((a,b) => a.beginMs-b.beginMs || a.endMs-b.endMs || a.id.localeCompare(b.id));
    const selected = sorted.filter(s => operation.ids.includes(s.id));
    if (selected.length !== new Set(operation.ids).size || !selected.length) throw new MessageError(message('vocal.chooseSegments'));
    segments = acoustics.segments.filter(s => !operation.ids.includes(s.id));
    if (operation.type === 'merge') {
      if (selected.length < 2 || sorted.indexOf(selected.at(-1)!) - sorted.indexOf(selected[0]) + 1 !== selected.length) throw new MessageError(message('vocal.mergeConsecutive'));
      segments.push({ id: selected[0].id, beginMs: Math.min(...selected.map(s => s.beginMs)), endMs: Math.max(...selected.map(s => s.endMs)) });
    }
  }
  return { ...acoustics, segments };
}

export function assignVocalSegmentCommand(project: import('./project-document').ProjectDocument, lineId: string, segment: VocalSegment): import('./lyric-commands').LyricCommand {
  const document = assignVocalSegment(project.lyrics, lineId, segment);
  return { type: 'replace-document', document };
}

/** Adopt a separation task atomically; reuse preserves manually edited segments. */
export function adoptVocalResults(acoustics: Acoustics, vocal: {id:string;segments?:VocalSegment[]}|null, backing: {id:string;segments?:VocalSegment[]}|null, durationMs:number): Acoustics {
  return {...acoustics,
    ...(vocal ? {analysisId:vocal.id,segments:acoustics.analysisId===vocal.id ? acoustics.segments : intersectSegments(vocal.segments ?? [],durationMs).segments} : {}),
    ...(backing ? {backingAnalysisId:backing.id,backingSegments:acoustics.backingAnalysisId===backing.id ? acoustics.backingSegments : intersectSegments(backing.segments ?? [],durationMs).segments} : {}),
  };
}
