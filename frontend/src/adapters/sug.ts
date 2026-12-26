import { songInformation } from './song-information';
import { message as describeMessage } from '../domain/messages';
import { karaokeOutputs, safeFilename, type KaraokeOutput } from './karaoke-output';
import { isUntimedSeparator, type ExportUnit } from './export-separators';
import { cueProblem, cueWord, type KaraokeCue } from '../domain/karaoke';
import { sugSingerSet, sugSingerName, sugOutputContent } from './sug-singers';
import type { LyricLine, LyricWord } from '../domain/lyric-document';
import type { ProjectDocument } from '../domain/project-document';
import { outputIssueKey, type OutputIssue } from './output-validation';

export type SugCharacter = { id: string; char: string; timestamps: number[]; check_count: number; linked_to_next: boolean; is_sentence_end: boolean; sentence_end_ts: number | null; is_line_end: boolean; singer_id: string; is_guide: boolean; ruby?: { parts: { text: string; offset_ms: number }[] } };
type Sentence = { id: string; singer_id: string; characters: SugCharacter[] };
type Target = Partial<OutputIssue>;
type Segment = { text: string; begin: number; end: number; target: Target; singerName: string; separator?: boolean; guide?: boolean; reading?: { text: string; begin: number; end: number }[] };
type RawChar = Omit<SugCharacter, 'singer_id'> & { singerName: string; target: Target };
type RawSentence = { id: string; singerName: string; characters: RawChar[] };
type PreparedTrack = { output: KaraokeOutput; trackId: string; offset: number; defaultName: string; sentences: RawSentence[] };

function deriveTrackId(output: KaraokeOutput, usedIds: Set<string>): string {
  const base = output.trackId
    ? `track-${output.groupId}-${output.kind}-${output.trackId}`
    : `track-${output.groupId}-${output.kind}`;
  let candidate = base;
  let index = 1;
  while (usedIds.has(candidate)) candidate = `${base}-${index++}`;
  usedIds.add(candidate);
  return candidate;
}

/** Project-format boundary: diagnostics and products always use the same snapshot. */
export function prepareSug(project: Pick<ProjectDocument, 'lyrics' | 'karaoke' | 'editing'>, title: string, now = new Date(), projectId?: string) {
  const outputs = karaokeOutputs(project);
  const issues: OutputIssue[] = [], omitted: string[] = [];
  const preparedTracks: PreparedTrack[] = [];
  const usedTrackIds = new Set<string>();
  const { lyrics, karaoke } = project;
  const add = (target: Target, message: string, outputIds: string[] = [], code: OutputIssue['code'] = 'serialization') =>
    issues.push({ kind: 'line', lineId: '', missing: [], ...target, message, detail: describeMessage(message), code, severity: 'error', formats: ['SUG'], outputIds });

  for (const line of lyrics.lines) if (!karaoke.groups.some(g => g.id === karaoke.lineGroups[line.id])) add({ lineId: line.id, karaokeSettings: true }, 'output.groupRequired');
  if (!karaoke.outputs.length) add({ karaokeSettings: true }, 'output.chooseFiles', [], 'output-configuration');

  for (const id of new Set(karaoke.outputs)) {
    const output = outputs.find(o => o.id === id);
    if (!output) { add({ karaokeSettings: true }, 'output.staleSelection', [id]); continue; }
    const issue = (target: Target, message: string, code?: OutputIssue['code']) => add(target, message, [id], code);
    const offset = karaoke.offsets[id] ?? 0;
    if (!Number.isSafeInteger(offset)) issue({ karaokeSettings: true }, 'output.integerOffset', 'invalid-range');

    const valid = (unit: ExportUnit, target: Target): unit is ExportUnit & { beginMs: number; endMs: number } => {
      const { beginMs: b, endMs: e } = unit;
      if (b === null || e === null) { issue({ ...target, missing: [...(b === null ? ['begin' as const] : []), ...(e === null ? ['end' as const] : [])] }, 'output.bothTimes', 'missing-time'); return false; }
      if (!Number.isSafeInteger(b) || !Number.isSafeInteger(e) || b < 0 || e <= b) { issue(target, 'output.positiveRange', 'invalid-range'); return false; }
      return true;
    };
    const textOk = (text: string, target: Target) => { if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(text)) issue(target, 'output.sugControl'); };
    const defaultSet = { ids: [], key: '[]', label: '未指定', missing: false };
    const defaultName = sugSingerName(project, output, defaultSet);
    const singerFor = (line: LyricLine, word: LyricWord | undefined, target: Target) => {
      const set = sugSingerSet(project, line, word);
      if (set.missing) issue(target, 'output.singerStale');
      return sugSingerName(project, output, set);
    };
    const lineSinger = (line: LyricLine, target: Target) => singerFor(line, undefined, target);
    const cueSegment = (cue: KaraokeCue): Segment | null => {
      const target = { lineId: cue.anchor.lineId, cueId: cue.id };
      const problem = cueProblem(lyrics, karaoke, cue); if (problem) issue(target, problem, 'invalid-range');
      if (!valid({ ...cue, id: cue.id }, target)) return null;
      textOk(cue.text, target);
      if (cue.anchor.kind === 'ruby' && /[\^＾]/.test(cue.text)) issue(target, 'output.sugCuePause');
      const line = lyrics.lines.find(l => l.id === cue.anchor.lineId)!, word = cueWord(lyrics, cue);
      return { text: cue.text, begin: cue.beginMs, end: cue.endMs, target, singerName: singerFor(line, word, target), guide: true };
    };

    let charIndex = 0;
    const sentences: RawSentence[] = [];
    const emit = (segments: Segment[], target: Target, line: LyricLine) => {
      if (!segments.length) return;
      let previous = -1, maxEnd = -1;
      const characters: RawChar[] = [];
      for (const segment of segments) {
        textOk(segment.text, segment.target);
        if (segment.begin < previous) issue(segment.target, 'output.sugOrder', 'unsupported-order');
        previous = segment.begin; maxEnd = Math.max(maxEnd, segment.end);
        if ([segment.begin, segment.end].some(t => !Number.isSafeInteger(t + offset) || t + offset < 0)) {
          issue(segment.target, 'output.offsetRange', 'invalid-range');
          if (!issues.some(i => i.karaokeSettings && i.outputIds?.includes(id))) issue({ karaokeSettings: true }, 'output.adjustOffset', 'invalid-range');
        }
        const chars = Array.from(segment.text);
        chars.forEach((char, index) => {
          const first = index === 0, last = index === chars.length - 1;
          const timestamps = first ? (segment.reading?.map(p => p.begin) ?? [segment.begin]) : [];
          characters.push({
            id: `char-${charIndex++}`,
            char,
            timestamps,
            check_count: timestamps.length,
            linked_to_next: !last,
            is_sentence_end: last,
            sentence_end_ts: last ? segment.end : null,
            is_line_end: false,
            singerName: segment.singerName,
            is_guide: !!segment.guide,
            target: segment.target,
            ...(first && segment.reading ? { ruby: { parts: segment.reading.map((p, i, parts) => ({ text: p.text, offset_ms: i ? p.begin - parts[0].begin : 0 })) } } : {}),
          });
        });
      }
      if (segments.at(-1)!.end < maxEnd) issue(target, 'output.sugShortEnvelope', 'unsupported-order');
      if (characters.length) { characters.at(-1)!.is_line_end = true; sentences.push({ id: `sentence-${sentences.length}`, singerName: lineSinger(line, target), characters }); }
    };

    const mapUnits = (units: ExportUnit[], targetFor: (u: ExportUnit) => Target, singer: (u: ExportUnit) => string, body = false): Segment[] => {
      const result: Segment[] = [];
      for (let i = 0; i < units.length; i++) {
        const unit = units[i], target = targetFor(unit); if (!unit.text.length) continue;
        if (isUntimedSeparator(unit, body ? project.editing : undefined)) {
          let before = i - 1, after = i + 1;
          while (before >= 0 && isUntimedSeparator(units[before], body ? project.editing : undefined)) before--;
          while (after < units.length && isUntimedSeparator(units[after], body ? project.editing : undefined)) after++;
          const host = before >= 0 ? units[before] : units[after];
          if (!host || host.beginMs === null || host.endMs === null || host.endMs <= host.beginMs) { issue(target, 'validation.unhostedSeparator', 'missing-time'); continue; }
          const t = before >= 0 ? host.endMs : host.beginMs;
          // Every separator is independent, including consecutive spaces.
          for (const text of Array.from(unit.text)) result.push({ text, begin: t, end: t, target, singerName: singer(unit), separator: true });
          continue;
        }
        if (!valid(unit, target)) continue;
        const segment: Segment = { text: unit.text, begin: unit.beginMs, end: unit.endMs, target, singerName: singer(unit) };
        if (body) {
          const word = unit as LyricWord;
          const reading: { text: string; begin: number; end: number }[] = [];
          for (const [index, ruby] of word.rubyUnits.entries()) {
            const rt = { ...target, kind: 'ruby' as const, rubyId: ruby.id }; textOk(ruby.reading, rt);
            if (!ruby.reading.length || ruby.reading.includes('^pause^') || /[\^＾]/.test(ruby.reading)) issue(rt, 'output.sugReading');
            if (!valid({ ...ruby, text: ruby.reading }, rt)) continue;
            if (ruby.beginMs! < unit.beginMs || ruby.endMs! > unit.endMs || index > 0 && ruby.beginMs! < (word.rubyUnits[index - 1].endMs ?? Infinity)) issue(rt, 'output.rubyRange', 'invalid-range');
            reading.push({ text: ruby.reading, begin: index === 0 ? unit.beginMs : ruby.beginMs!, end: index === word.rubyUnits.length - 1 ? unit.endMs : ruby.endMs! });
            for (const cue of karaoke.cues.filter(c => c.anchor.kind === 'ruby' && c.anchor.wordId === word.id && c.anchor.leftId === ruby.id)) { const s = cueSegment(cue); if (s) reading.push(s); }
          }
          if (reading.length) {
            segment.reading = [];
            for (const part of reading) { const prev = segment.reading.at(-1); if (prev && part.begin > prev.end) segment.reading.push({ text: '^pause^', begin: prev.end, end: part.begin }); segment.reading.push(part); }
          }
        }
        result.push(segment);
        if (body) for (const cue of karaoke.cues.filter(c => c.anchor.kind === 'word' && c.anchor.lineId === target.lineId && c.anchor.leftId === unit.id)) { const s = cueSegment(cue); if (s) result.push(s); }
      }
      return result;
    };

    for (const { line, contents } of sugOutputContent(project, output)) {
      const target = { lineId: line.id };
      if (output.kind === 'body') {
        for (const cue of karaoke.cues.filter(c => c.anchor.lineId === line.id)) { const problem = cueProblem(lyrics, karaoke, cue); if (problem) issue({ ...target, cueId: cue.id }, problem, 'invalid-range'); }
        const before = karaoke.cues.filter(c => c.anchor.kind === 'before' && c.anchor.lineId === line.id).sort((a, b) => a.beginMs - b.beginMs).flatMap(c => { const s = cueSegment(c); return s ? [s] : []; });
        const body = mapUnits(line.words, u => ({ ...target, kind: 'word', wordId: u.id }), u => singerFor(line, u as LyricWord, { ...target, kind: 'word', wordId: u.id }), true);
        if (!body.some(s => !s.separator)) issue(target, '该行没有可输出的定时正文', 'empty-content');
        emit([...before, ...body], target, line);
      } else {
        const track = lyrics[output.kind === 'translation' ? 'translationTracks' : 'romanizationTracks'].find(t => t.id === output.trackId)!;
        for (const content of contents) {
          const ct: Target = { ...target, kind: `${output.kind}-content`, trackId: track.id, contentId: content.id };
          if (content.kind === 'timed') emit(mapUnits(content.units, u => ({ ...ct, kind: `${output.kind}-unit` as OutputIssue['kind'], unitId: u.id }), () => lineSinger(line, ct)), ct, line);
          else if (content.text.length) {
            const words = line.words.filter(w => w.text.length && !isUntimedSeparator(w, project.editing));
            if (!words.length || words.some(w => !valid(w, { ...target, kind: 'word', wordId: w.id }))) { issue(target, 'output.attachmentEnvelope', 'missing-time'); continue; }
            emit([{ text: content.text, begin: Math.min(...words.map(w => w.beginMs!)), end: Math.max(...words.map(w => w.endMs!)), target: ct, singerName: lineSinger(line, ct) }], ct, line);
          }
        }
      }
    }

    if (!sentences.length) { omitted.push(output.label); continue; }
    preparedTracks.push({ output, trackId: deriveTrackId(output, usedTrackIds), offset, defaultName, sentences });
  }

  if (karaoke.outputs.length && !preparedTracks.length && !issues.length) add({ karaokeSettings: true }, 'output.chooseNonempty', [], 'output-configuration');

  const files: { name: string; text: string; output: KaraokeOutput }[] = [];
  if (preparedTracks.length) {
    const primaryTrack =
      preparedTracks.find(t => t.output.groupId === 'main' && t.output.kind === 'body')
      ?? preparedTracks.find(t => t.output.kind === 'body')
      ?? preparedTracks[0];

    const allSameOffset = preparedTracks.every(t => t.offset === preparedTracks[0].offset);
    const globalOffset = allSameOffset ? preparedTracks[0].offset : 0;

    const singers = [{ id: 'singer-0', name: primaryTrack.defaultName, is_default: true, color: '#FF6B6B' }];
    const roles = new Map<string, string>([[primaryTrack.defaultName, 'singer-0']]);
    const resolveSinger = (name: string) => {
      const existing = roles.get(name);
      if (existing) return existing;
      const singerId = `singer-${singers.length}`;
      roles.set(name, singerId);
      singers.push({ id: singerId, name, is_default: false, color: '#FF6B6B' });
      return singerId;
    };

    const finalizedTracks = preparedTracks.map(track => {
      const delta = track.offset - globalOffset;
      const outputId = track.output.id;
      const shiftTimestamp = (ts: number, target: Target): number => {
        if (!delta) return ts;
        const shifted = ts + delta;
        if (!Number.isSafeInteger(shifted) || shifted < 0) {
          add(target, 'output.offsetRange', [outputId], 'invalid-range');
          if (!issues.some(i => i.karaokeSettings && i.outputIds?.includes(outputId))) {
            add({ karaokeSettings: true }, 'output.adjustOffset', [outputId], 'invalid-range');
          }
        }
        return shifted;
      };
      const sentences: Sentence[] = track.sentences.map(sentence => {
        const characters = sentence.characters.map(({ singerName, target, ...rest }) => ({
          ...rest,
          timestamps: rest.timestamps.map(ts => shiftTimestamp(ts, target)),
          sentence_end_ts: rest.sentence_end_ts === null ? null : shiftTimestamp(rest.sentence_end_ts, target),
          singer_id: resolveSinger(singerName),
        }));
        return {
          id: sentence.id,
          singer_id: resolveSinger(sentence.singerName),
          characters,
        };
      });
      return { ...track, sentences };
    });

    const date = now.toISOString();
    const information = songInformation(lyrics.metadata);
    const values = Object.fromEntries(information.map(item => [item.key, item.value]));
    const standard = { title: values.title || title, artist: values.artist, album: values.album };
    const nicokara_tags = { ...standard, custom: information.filter(item => !['title', 'artist', 'album'].includes(item.key) && item.value.trim()).map(item => `@${item.tag}=${item.value}`) };
    const resolvedProjectId = projectId || 'project-0';
    const editor_state = {
      active_track_id: primaryTrack.trackId,
      visible_track_ids: finalizedTracks.map(t => t.trackId),
      cursors: {},
    };

    const data = finalizedTracks.length === 1
      ? {
          nicokara_tags,
          version: '0.3.0',
          id: resolvedProjectId,
          track_id: finalizedTracks[0].trackId,
          track_name: finalizedTracks[0].output.label,
          metadata: {
            ...standard,
            language: finalizedTracks[0].output.kind === 'body' ? (lyrics.language ?? '') : (finalizedTracks[0].output.language === 'und' ? '' : finalizedTracks[0].output.language),
            created_at: date,
            updated_at: date,
          },
          audio_duration_ms: 0,
          singers,
          sentences: finalizedTracks[0].sentences,
          global_offset_ms: globalOffset,
          editor_state,
        }
      : {
          nicokara_tags,
          version: '0.4.0',
          id: resolvedProjectId,
          metadata: {
            ...standard,
            language: lyrics.language ?? '',
            created_at: date,
            updated_at: date,
          },
          audio_duration_ms: 0,
          singers,
          primary_track_id: primaryTrack.trackId,
          tracks: finalizedTracks.map(t => ({
            id: t.trackId,
            name: t.output.label,
            sentences: t.sentences,
          })),
          global_offset_ms: globalOffset,
          editor_state,
        };

    files.push({ name: `${safeFilename(title)}.sug`, text: JSON.stringify(data, null, 2) + '\n', output: primaryTrack.output });
  }

  const merged = new Map<string, OutputIssue>();
  for (const issue of issues) {
    const key = outputIssueKey(issue) + issue.message, previous = merged.get(key);
    merged.set(key, previous ? { ...previous, outputIds: [...new Set([...(previous.outputIds ?? []), ...(issue.outputIds ?? [])])] } : issue);
  }
  return { files, issues: [...merged.values()], omitted };
}
