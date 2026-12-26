import { message, MessageError } from '../domain/messages';
import {
  AGENT_TYPES,
  createLine,
  createLyricDocument,
  createWord,
  type LyricAgent,
  type LyricDocument,
  type LyricLine,
  type RomanizationTrack,
  type TimeMs,
  type TranslationContent,
  type TranslationTrack,
} from '../domain/lyric-document';
import { allocateSugTimes, measureSugText, sugRubyUnits, type MeasureSugText, type SugCharacter } from './sug-timing';

export type SugTrackRole = 'main' | 'background' | 'translation' | 'romanization' | 'ignore';

type RecordValue = Record<string, unknown>;
const invalid = (): never => { throw new MessageError(message('parse.sugInvalid')); };
const object = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : invalid();
const string = (value: unknown, fallback = ''): string => value === undefined ? fallback : typeof value === 'string' ? value : invalid();
const integer = (value: unknown, fallback = 0): number => value === undefined ? fallback : typeof value === 'number' && Number.isSafeInteger(value) ? value : invalid();
const time = (value: unknown): TimeMs => value === undefined || value === null ? null : integer(value) >= 0 ? integer(value) : invalid();
const flag = (value: unknown): boolean => value === undefined ? false : typeof value === 'boolean' ? value : invalid();
const array = (value: unknown): unknown[] => value === undefined ? [] : Array.isArray(value) ? value : invalid();

type Sentence = {
  sourceId: string;
  singerId: string;
  chars: SugCharacter[];
  role: string;
  parent: string;
  language: string;
  agent: string;
  order: number;
  begin: TimeMs;
  end: TimeMs;
  songPart: string;
};

type ParsedTrack = {
  id: string;
  name: string;
  incompleteCheckpoints: number;
  sentences: Sentence[];
  previewLines: LyricLine[];
};

export type SugTrackPreview = {
  id: string;
  name: string;
  incompleteCheckpoints: number;
  previewLines: LyricLine[];
};

export type InspectedSugFile = {
  version: '0.3.0' | '0.4.0';
  isMultitrack: boolean;
  primaryTrackId: string;
  tracks: SugTrackPreview[];
  defaultRoles: Record<string, SugTrackRole>;
  duration: TimeMs;
  agents: LyricAgent[];
  agentMap: Map<string, string>;
  metadata: Record<string, string[]>;
  language: string | null;
  parsedTracks: ParsedTrack[];
  measureText: MeasureSugText;
};

function boundary(sentences: Sentence[], index: number, direction: -1 | 1, duration: TimeMs): TimeMs {
  for (let i = index + direction; i >= 0 && i < sentences.length; i += direction) {
    const chars = sentences[i].chars;
    if (chars.some(char => char.checkCount > char.timestamps.length || char.stop && char.release === null)) return null;
    const stamps = chars.flatMap(char => [...char.timestamps, ...(char.stop && char.release !== null ? [char.release] : [])]);
    if (stamps.length) return direction === 1 ? stamps[0] : Math.max(...stamps);
  }
  return direction === 1 ? duration : null;
}

function buildLineFromSentence(
  row: Sentence,
  sequence: Sentence[],
  duration: TimeMs,
  measureText: MeasureSugText,
  agentMap: Map<string, string>,
): LyricLine {
  const index = sequence.indexOf(row);
  const allocation = allocateSugTimes(row.chars, boundary(sequence, index, -1, null), boundary(sequence, index, 1, duration && duration > 0 ? duration : null), measureText);
  const line = createLine('');
  line.agentRefs = row.singerId ? [agentMap.get(row.singerId)!] : [];
  line.songPart = row.songPart || null;
  const groups: { chars: SugCharacter[]; indices: number[] }[] = [];
  row.chars.forEach((char, i) => {
    const previous = row.chars[i - 1];
    // A singer change needs a word boundary because Studio stores overrides on words.
    if (i > 0 && previous.linked && (previous.singerId || row.singerId) === (char.singerId || row.singerId)) {
      groups.at(-1)!.chars.push(char);
      groups.at(-1)!.indices.push(i);
    } else {
      groups.push({ chars: [char], indices: [i] });
    }
  });
  line.words = groups.map(group => {
    const word = createWord(group.chars.map(char => char.text).join(''));
    word.rubyUnits = group.indices.flatMap(i => sugRubyUnits(row.chars[i], allocation[i], measureText));
    const intervals = [...group.indices.map(i => allocation[i]), ...word.rubyUnits];
    const envelope = (key: 'beginMs' | 'endMs'): TimeMs =>
      intervals.some(item => item[key] === null) ? null : intervals.length ? (key === 'beginMs' ? Math.min : Math.max)(...intervals.map(item => item[key]!)) : null;
    word.beginMs = envelope('beginMs');
    word.endMs = envelope('endMs');
    const singerId = group.chars[0].singerId;
    if (singerId && singerId !== row.singerId) word.agentRefs = [agentMap.get(singerId)!];
    return word;
  });
  const ends = (key: 'beginMs' | 'endMs'): TimeMs =>
    line.words.some(word => word[key] === null) ? null : line.words.length ? (key === 'beginMs' ? Math.min : Math.max)(...line.words.map(word => word[key]!)) : null;
  line.beginMs = ends('beginMs');
  line.endMs = ends('endMs');
  return line;
}

function resolveAuxRelations(sentences: Sentence[]) {
  const bySource = new Map(sentences.map(row => [row.sourceId, row]));
  const relations = new Map<string, Sentence>();
  for (const row of sentences) {
    const parent = bySource.get(row.parent);
    if (!parent || parent === row || !['x-bg', 'x-translation', 'x-roman'].includes(row.role)) continue;
    // Backgrounds attach to main lyrics; translations and romanizations may also attach to backgrounds.
    const parentHasRelation = parent.parent && bySource.has(parent.parent) && ['x-bg', 'x-translation', 'x-roman'].includes(parent.role);
    if (parentHasRelation && (parent.role !== 'x-bg' || row.role === 'x-bg' || parent.parent === row.sourceId)) continue;
    relations.set(row.sourceId, parent);
  }
  const sequenceKey = (row: Sentence) => relations.has(row.sourceId) ? JSON.stringify([row.role, row.language, row.agent || row.singerId]) : 'main';
  const sequences = new Map<string, Sentence[]>();
  for (const row of sentences) {
    const key = sequenceKey(row);
    sequences.set(key, [...(sequences.get(key) ?? []), row]);
  }
  return { relations, sequences, sequenceKey };
}

function buildAttachmentContent(row: Sentence, line: LyricLine, parentId: string): TranslationContent {
  const text = row.chars.map(char => char.text).join('');
  const timed = row.chars.some(char => char.timestamps.length || char.stop && char.release !== null);
  return timed
    ? { id: crypto.randomUUID(), lineId: parentId, kind: 'timed', units: line.words.map(word => ({ id: crypto.randomUUID(), text: word.text, beginMs: word.beginMs, endMs: word.endMs })) }
    : row.begin !== null || row.end !== null
      ? { id: crypto.randomUUID(), lineId: parentId, kind: 'timed', units: [{ id: crypto.randomUUID(), text, beginMs: row.begin, endMs: row.end }] }
      : { id: crypto.randomUUID(), lineId: parentId, kind: 'plain', text };
}

function parseSentences(
  rawSentences: unknown,
  shifted: (value: unknown) => TimeMs,
  reference: (value: unknown) => string,
): { sentences: Sentence[]; incompleteCheckpoints: number; totalCharacters: number } {
  const sourceIds = new Set<string>();
  let incompleteCheckpoints = 0, totalCharacters = 0;
  const sentences = array(rawSentences).map((value): Sentence => {
    const row = object(value), sourceId = string(row.id);
    if (!sourceId || sourceIds.has(sourceId)) invalid();
    sourceIds.add(sourceId);
    const chars = array(row.characters).map((value): SugCharacter => {
      const char = object(value), text = string(char.char), checkCount = integer(char.check_count, 1);
      if (checkCount < 0 || checkCount > 1024) invalid();
      const timestamps = array(char.timestamps).map(value => shifted(value)!);
      if (timestamps.some((value, index) => value === null || index > 0 && value < timestamps[index - 1]) || timestamps.length > checkCount) invalid();
      const stop = flag(char.is_sentence_end), release = shifted(char.sentence_end_ts);
      if (stop && release !== null && timestamps.length && release < timestamps.at(-1)!) invalid();
      incompleteCheckpoints += checkCount - timestamps.length + (stop && release === null ? 1 : 0);
      const parts = char.ruby === undefined || char.ruby === null ? [] : array(object(char.ruby).parts).map(value => { const part = object(value); integer(part.offset_ms); return string(part.text); });
      // Source guide characters remain ordinary text; the guide intent is not imported.
      return { text, checkCount, timestamps, stop, release, linked: flag(char.linked_to_next), singerId: reference(char.singer_id), parts };
    });
    totalCharacters += chars.length;
    return { sourceId, singerId: reference(row.singer_id), chars, role: string(row.aux_role), parent: string(row.aux_parent_id), language: string(row.aux_lang), agent: string(row.aux_agent), order: integer(row.aux_order), begin: shifted(row.aux_begin), end: shifted(row.aux_end), songPart: string(row.song_part) };
  });
  return { sentences, incompleteCheckpoints, totalCharacters };
}

export function inspectSugFile(content: string, measure?: MeasureSugText): InspectedSugFile {
  const data = ((): RecordValue => {
    try { return object(JSON.parse(content.replace(/^\uFEFF/, ''))); }
    catch (cause) { if (cause instanceof MessageError) throw cause; return invalid(); }
  })();
  if (data.version !== '0.3.0' && data.version !== '0.4.0') throw new MessageError(message('parse.sugVersion'));
  const offset = integer(data.global_offset_ms ?? 0), duration = time(data.audio_duration_ms);
  const shifted = (value: unknown): TimeMs => { const raw = time(value); if (raw === null) return null; const sum = raw + offset; if (!Number.isSafeInteger(sum)) invalid(); return Math.max(0, sum); };
  const singers = array(data.singers).map(object), agentMap = new Map<string, string>();
  const agents: LyricAgent[] = singers.map((singer, index) => {
    const sourceId = string(singer.id); if (!sourceId || agentMap.has(sourceId)) invalid();
    const id = `v${index + 1}`; agentMap.set(sourceId, id);
    const sourceType = singer.ttml_agent_type ?? singer.type; const type = typeof sourceType === 'string' ? sourceType : '';
    return { id, name: string(singer.name) || null, type: AGENT_TYPES.some(value => value === type) ? type : 'person' };
  });
  // Resolve only explicit, unambiguous source references. Names never imply membership or actors.
  const sourceAliases = new Map<string, string[]>();
  for (const singer of singers) { const alias = string(singer.ttml_agent_id); if (alias) sourceAliases.set(alias, [...(sourceAliases.get(alias) ?? []), agentMap.get(string(singer.id))!]); }
  singers.forEach((singer, index) => {
    const ref = string(singer.actorRef ?? singer.actor_ref);
    const target = agentMap.get(ref) ?? (sourceAliases.get(ref)?.length === 1 ? sourceAliases.get(ref)![0] : undefined);
    if (target) agents[index].actorRef = target;
  });
  const reference = (value: unknown) => { const id = string(value); if (id && !agentMap.has(id)) invalid(); return id; };

  if (data.editor_state !== undefined && data.editor_state !== null) object(data.editor_state);

  const measureText = measure ?? measureSugText();
  const hasTracks = 'tracks' in data;
  const parsedTracks: ParsedTrack[] = [];
  let totalSentences = 0, totalCharacters = 0;

  if (hasTracks) {
    const rawTracks = data.tracks;
    if (!Array.isArray(rawTracks) || !rawTracks.length) return invalid();
    const trackIds = new Set<string>();
    for (const rawTrack of rawTracks) {
      const trackObj = object(rawTrack);
      const id = string(trackObj.id);
      if (!id.trim() || trackIds.has(id)) invalid();
      trackIds.add(id);
      const name = string(trackObj.name) || id;
      const parsed = parseSentences(trackObj.sentences, shifted, reference);
      totalSentences += parsed.sentences.length;
      totalCharacters += parsed.totalCharacters;
      const { sequences, sequenceKey } = resolveAuxRelations(parsed.sentences);
      const previewLines = parsed.sentences.map(row => buildLineFromSentence(row, sequences.get(sequenceKey(row))!, duration, measureText, agentMap));
      parsedTracks.push({ id, name, incompleteCheckpoints: parsed.incompleteCheckpoints, sentences: parsed.sentences, previewLines });
    }
    if (totalSentences > 20000 || totalCharacters > 500000) invalid();
    if (parsedTracks.length === 1 && !totalSentences) invalid();
  } else {
    const id = string(data.track_id) || 'track-0';
    const name = string(data.track_name) || id;
    const parsed = parseSentences(data.sentences, shifted, reference);
    if (!parsed.sentences.length || parsed.sentences.length > 20000 || parsed.totalCharacters > 500000) invalid();
    const { sequences, sequenceKey } = resolveAuxRelations(parsed.sentences);
    const previewLines = parsed.sentences.map(row => buildLineFromSentence(row, sequences.get(sequenceKey(row))!, duration, measureText, agentMap));
    parsedTracks.push({ id, name, incompleteCheckpoints: parsed.incompleteCheckpoints, sentences: parsed.sentences, previewLines });
  }

  const rawPrimary = hasTracks ? string(data.primary_track_id) : '';
  if (rawPrimary && !parsedTracks.some(track => track.id === rawPrimary)) invalid();
  const primaryTrackId = rawPrimary || parsedTracks[0].id;
  const isMultitrack = parsedTracks.length > 1;
  const defaultRoles = Object.fromEntries(parsedTracks.map(track => [track.id, track.id === primaryTrackId ? 'main' : 'ignore'])) as Record<string, SugTrackRole>;

  const rawMetadata = data.metadata === undefined ? {} : object(data.metadata);
  const rawTags = data.nicokara_tags === undefined ? {} : object(data.nicokara_tags);
  const metadata: Record<string, string[]> = {};
  for (const key of ['title', 'artist', 'album', 'composer', 'lyricist', 'arranger', 'year']) {
    const value = rawMetadata[key] ?? rawTags[key];
    if (value !== undefined) { const text = string(value); if (text.length) metadata[key] = [text]; }
  }
  const extra = rawMetadata.extra === undefined ? {} : object(rawMetadata.extra);
  for (const [key, value] of Object.entries(extra)) {
    if (!metadata[key] && typeof value === 'string' && value.length) metadata[key] = [value];
  }
  const language = string(rawMetadata.language) || null;

  return {
    version: data.version,
    isMultitrack,
    primaryTrackId,
    tracks: parsedTracks.map(({ id, name, incompleteCheckpoints, previewLines }) => ({ id, name, incompleteCheckpoints, previewLines })),
    defaultRoles,
    duration,
    agents,
    agentMap,
    metadata,
    language,
    parsedTracks,
    measureText,
  };
}

function parseMainTrack(
  track: ParsedTrack,
  duration: TimeMs,
  measureText: MeasureSugText,
  agentMap: Map<string, string>,
): { lines: LyricLine[]; attachableMainLines: LyricLine[]; translations: TranslationTrack[]; romanizations: RomanizationTrack[] } {
  const { relations, sequences, sequenceKey } = resolveAuxRelations(track.sentences);
  const lineMap = new Map<string, LyricLine>();
  for (const row of track.sentences) {
    lineMap.set(row.sourceId, buildLineFromSentence(row, sequences.get(sequenceKey(row))!, duration, measureText, agentMap));
  }
  const lines: LyricLine[] = [];
  const attachableMainLines: LyricLine[] = [];
  const translations = new Map<string, TranslationTrack>(), romanizations = new Map<string, RomanizationTrack>();
  for (const row of track.sentences) {
    const line = lineMap.get(row.sourceId)!, parent = relations.get(row.sourceId);
    if (parent && (row.role === 'x-translation' || row.role === 'x-roman')) {
      const key = JSON.stringify([row.language, row.agent || row.singerId]);
      const tracks = row.role === 'x-translation' ? translations : romanizations;
      let auxTrack = tracks.get(key);
      if (!auxTrack) {
        auxTrack = { id: crypto.randomUUID(), language: row.language || null, contents: [], ...(row.role === 'x-translation' ? { purpose: 'subtitle' as const } : {}) };
        tracks.set(key, auxTrack as TranslationTrack);
      }
      const parentId = lineMap.get(parent.sourceId)!.id;
      auxTrack.contents.push(buildAttachmentContent(row, line, parentId));
    } else {
      if (parent && row.role === 'x-bg') line.backgroundOf = lineMap.get(parent.sourceId)!.id;
      lines.push(line);
      if (!line.backgroundOf && line.words.some(word => word.text.length > 0)) attachableMainLines.push(line);
    }
  }
  return { lines, attachableMainLines, translations: [...translations.values()], romanizations: [...romanizations.values()] };
}

function bestMainLineMatch(row: Sentence, line: LyricLine, candidates: LyricLine[]): LyricLine | null {
  const timed = row.chars.some(char => char.timestamps.length || char.stop && char.release !== null);
  const attBegin = timed ? line.beginMs : row.begin;
  const attEnd = timed ? line.endMs : row.end;
  if (attBegin === null && attEnd === null) return null;
  const timedCandidates = candidates.filter(candidate => candidate.beginMs !== null || candidate.endMs !== null);
  if (!timedCandidates.length) return null;

  const attAnchor = attBegin ?? attEnd!;
  let best: LyricLine | null = null;
  let bestOverlap = -1;
  let bestDistance = Infinity;
  for (const candidate of timedCandidates) {
    const overlap = attBegin !== null && attEnd !== null && candidate.beginMs !== null && candidate.endMs !== null
      ? Math.max(0, Math.min(attEnd, candidate.endMs) - Math.max(attBegin, candidate.beginMs))
      : 0;
    const candidateAnchor = candidate.beginMs ?? candidate.endMs!;
    const distance = Math.abs(attAnchor - candidateAnchor);
    if (overlap > bestOverlap || (overlap === bestOverlap && distance < bestDistance)) {
      best = candidate;
      bestOverlap = overlap;
      bestDistance = distance;
    }
  }
  return best;
}

export function buildSugDocument(
  inspected: InspectedSugFile,
  roles: Record<string, SugTrackRole>,
  measure?: MeasureSugText,
): { document: LyricDocument; incompleteCheckpoints: number; unmatchedAttachments: number } {
  const measureText = measure ?? inspected.measureText;
  const document = createLyricDocument();
  document.lines = [];
  document.agents = inspected.agents.map(agent => ({ ...agent }));
  document.metadata = Object.fromEntries(Object.entries(inspected.metadata).map(([key, values]) => [key, [...values]]));
  document.language = inspected.language;

  let incompleteCheckpoints = 0;
  let unmatchedAttachments = 0;

  const mainResults: ReturnType<typeof parseMainTrack>[] = [];
  const backgroundLines: LyricLine[] = [];
  const attachmentTracks: { track: ParsedTrack; role: 'translation' | 'romanization' }[] = [];

  for (const track of inspected.parsedTracks) {
    const role = roles[track.id] ?? 'ignore';
    if (role === 'ignore') continue;
    incompleteCheckpoints += track.incompleteCheckpoints;
    if (role === 'main') {
      mainResults.push(parseMainTrack(track, inspected.duration, measureText, inspected.agentMap));
    } else if (role === 'background') {
      for (const row of track.sentences) {
        const line = buildLineFromSentence(row, track.sentences, inspected.duration, measureText, inspected.agentMap);
        line.isBackground = true;
        line.backgroundOf = null;
        backgroundLines.push(line);
      }
    } else {
      attachmentTracks.push({ track, role });
    }
  }

  const allLines = [...mainResults.flatMap(result => result.lines), ...backgroundLines];
  if (mainResults.length > 1 || backgroundLines.length > 0) {
    allLines.sort((a, b) => {
      const aPrimary = a.beginMs ?? a.endMs ?? Infinity;
      const bPrimary = b.beginMs ?? b.endMs ?? Infinity;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      const aEnd = a.endMs ?? Infinity;
      const bEnd = b.endMs ?? Infinity;
      if (aEnd !== bEnd) return aEnd - bEnd;
      return 0;
    });
  }
  document.lines = allLines;

  for (const result of mainResults) {
    document.translationTracks.push(...result.translations);
    document.romanizationTracks.push(...result.romanizations);
  }

  const attachableIds = new Set(mainResults.flatMap(result => result.attachableMainLines.map(line => line.id)));
  const attachableMainLines = mainResults.length <= 1
    ? (mainResults[0]?.attachableMainLines ?? [])
    : allLines.filter(line => attachableIds.has(line.id));

  for (const { track, role } of attachmentTracks) {
    const nonEmptyRows = track.sentences
      .filter(row => row.chars.some(char => char.text.length > 0))
      .map(row => ({ row, line: buildLineFromSentence(row, track.sentences, inspected.duration, measureText, inspected.agentMap) }));
    const langs = [...new Set(nonEmptyRows.map(({ row }) => row.language).filter(Boolean))];
    const language = langs.length === 1 ? langs[0] : null;
    const contents: TranslationContent[] = [];

    const useOrder = mainResults.length === 1 && attachableMainLines.length > 0 && nonEmptyRows.length === attachableMainLines.length;
    if (useOrder) {
      nonEmptyRows.forEach(({ row, line }, index) => {
        contents.push(buildAttachmentContent(row, line, attachableMainLines[index].id));
      });
    } else {
      for (const { row, line } of nonEmptyRows) {
        const match = bestMainLineMatch(row, line, attachableMainLines);
        if (!match) {
          unmatchedAttachments++;
          continue;
        }
        contents.push(buildAttachmentContent(row, line, match.id));
      }
    }

    if (role === 'translation') {
      document.translationTracks.push({ id: crypto.randomUUID(), language, purpose: 'subtitle', contents });
    } else {
      document.romanizationTracks.push({ id: crypto.randomUUID(), language, contents });
    }
  }

  return { document, incompleteCheckpoints, unmatchedAttachments };
}

export function importSugFile(content: string, measure?: MeasureSugText): { document: LyricDocument; incompleteCheckpoints: number } {
  const inspected = inspectSugFile(content, measure);
  const { document, incompleteCheckpoints } = buildSugDocument(inspected, inspected.defaultRoles, measure);
  return { document, incompleteCheckpoints };
}
