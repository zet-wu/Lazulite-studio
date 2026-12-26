import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { inspectSugFile, buildSugDocument, importSugFile } from '../src/adapters/sug-import';
import * as sugTiming from '../src/adapters/sug-timing';
import type { MeasureSugText } from '../src/adapters/sug-timing';
import { LyricAcquisition } from '../src/features/LyricAcquisition';
import { AcquisitionStore } from '../src/acquisition-store';
import { createLyricDocument } from '../src/domain/lyric-document';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const measure: MeasureSugText = text => ({
  advance: [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].length,
  ink: /^\s*$/u.test(text) ? 0 : 1,
});
const char = (text: string, timestamps: number[] = [], extra: object = {}) => ({ char: text, check_count: 1, timestamps, ...extra });
const row = (id: string, characters: object[], extra: object = {}) => ({ id, characters, ...extra });

function multitrackPayload(extra: object = {}) {
  return JSON.stringify({
    version: '0.4.0',
    id: 'proj-1',
    metadata: { title: 'Test Song', artist: 'Artist', language: 'ja' },
    audio_duration_ms: 10000,
    global_offset_ms: 0,
    singers: [
      { id: 's0', name: '未指定', is_default: true },
      { id: 's1', name: '主唱', is_default: false },
    ],
    primary_track_id: 'track-main',
    tracks: [
      {
        id: 'track-main',
        name: '主歌词 · 正文',
        sentences: [
          row('m1', [char('朝', [1000], { is_sentence_end: true, sentence_end_ts: 2000 })], { singer_id: 's1' }),
          row('m2', [char('夜', [4000], { is_sentence_end: true, sentence_end_ts: 5000 })], { singer_id: 's1' }),
        ],
      },
      {
        id: 'track-bg',
        name: '背景歌词 · 正文',
        sentences: [
          row('b1', [char('声', [2500], { is_sentence_end: true, sentence_end_ts: 3500 })], { singer_id: 's1' }),
        ],
      },
      {
        id: 'track-tr',
        name: '主歌词 · 翻译 1 · zh-Hans',
        sentences: [
          row('t1', [char('早晨', [], { check_count: 0 })]),
          row('t2', [char('夜晚', [], { check_count: 0 })]),
        ],
      },
      {
        id: 'track-ro',
        name: '主歌词 · 音译 1 · ja-Latn',
        sentences: [
          row('r1', [char('asa', [1100], { is_sentence_end: true, sentence_end_ts: 1900 })]),
        ],
      },
      {
        id: 'track-empty',
        name: '空轨道',
        sentences: [],
      },
    ],
    ...extra,
  });
}

it('inspects 0.4.0 multitrack files, allows empty tracks, sets defaults and rejects invalid track structures', () => {
  const inspected = inspectSugFile(multitrackPayload(), measure);
  expect(inspected.isMultitrack).toBe(true);
  expect(inspected.primaryTrackId).toBe('track-main');
  expect(inspected.tracks.map(t => [t.id, t.previewLines.length])).toEqual([
    ['track-main', 2],
    ['track-bg', 1],
    ['track-tr', 2],
    ['track-ro', 1],
    ['track-empty', 0],
  ]);
  expect(inspected.defaultRoles).toEqual({
    'track-main': 'main',
    'track-bg': 'ignore',
    'track-tr': 'ignore',
    'track-ro': 'ignore',
    'track-empty': 'ignore',
  });

  // importSugFile imports primary track by default and ignores secondary tracks.
  const quick = importSugFile(multitrackPayload(), measure);
  expect(quick.document.lines).toHaveLength(2);
  expect(quick.document.translationTracks).toHaveLength(0);

  // Rejects duplicate track IDs, empty track IDs, unknown primary_track_id, invalid version, and non-array tracks.
  expect(() => inspectSugFile(multitrackPayload({ tracks: [{ id: 'dup', sentences: [] }, { id: 'dup', sentences: [] }] }), measure)).toThrow();
  expect(() => inspectSugFile(multitrackPayload({ tracks: [{ id: '', sentences: [] }, { id: 'b', sentences: [] }] }), measure)).toThrow();
  expect(() => inspectSugFile(multitrackPayload({ primary_track_id: 'missing' }), measure)).toThrow();
  expect(() => inspectSugFile(multitrackPayload({ version: '0.5.0' }), measure)).toThrow();
  expect(() => inspectSugFile(multitrackPayload({ tracks: 'broken' }), measure)).toThrow();
});

it('supports 0.4.0 single-track compatibility with aux_role and aux_parent_id', () => {
  const single04 = JSON.stringify({
    version: '0.4.0',
    primary_track_id: 'only',
    tracks: [
      {
        id: 'only',
        name: '主轴',
        sentences: [
          row('m', [char('歌', [1000], { is_sentence_end: true, sentence_end_ts: 2000 })]),
          row('bg', [char('声', [1200], { is_sentence_end: true, sentence_end_ts: 1800 })], { aux_role: 'x-bg', aux_parent_id: 'm' }),
          row('tr', [char('song', [], { check_count: 0 })], { aux_role: 'x-translation', aux_parent_id: 'm', aux_lang: 'en' }),
        ],
      },
    ],
  });
  const inspected = inspectSugFile(single04, measure);
  expect(inspected.isMultitrack).toBe(false);
  const { document } = importSugFile(single04, measure);
  expect(document.lines).toHaveLength(2);
  expect(document.lines[1].backgroundOf).toBe(document.lines[0].id);
  expect(document.translationTracks[0].contents[0]).toMatchObject({ kind: 'plain', text: 'song', lineId: document.lines[0].id });
});

it('merges multiple main tracks, standalone background tracks, 1:1 and overlap attachments, and tracks unmatched counts', () => {
  const inspected = inspectSugFile(multitrackPayload(), measure);
  const built = buildSugDocument(inspected, {
    'track-main': 'main',
    'track-bg': 'background',
    'track-tr': 'translation',
    'track-ro': 'romanization',
    'track-empty': 'ignore',
  });
  expect(built.unmatchedAttachments).toBe(0);
  // Lines sorted by time: m1 (1000..2000), b1 (2500..3500, isBackground: true, backgroundOf: null), m2 (4000..5000).
  expect(built.document.lines.map(l => [l.words.map(w => w.text).join(''), l.beginMs, !!l.isBackground, l.backgroundOf])).toEqual([
    ['朝', 1000, false, null],
    ['声', 2500, true, null],
    ['夜', 4000, false, null],
  ]);
  const m1 = built.document.lines[0], m2 = built.document.lines[2];
  // Equal-count translation track attaches 1:1 by order even when untimed.
  expect(built.document.translationTracks).toHaveLength(1);
  expect(built.document.translationTracks[0].contents).toMatchObject([
    { lineId: m1.id, kind: 'plain', text: '早晨' },
    { lineId: m2.id, kind: 'plain', text: '夜晚' },
  ]);
  // Unequal-count romanization track attaches timed row by overlap/nearest beginMs.
  expect(built.document.romanizationTracks).toHaveLength(1);
  expect(built.document.romanizationTracks[0].contents).toMatchObject([
    { lineId: m1.id, kind: 'timed', units: [{ text: 'asa', beginMs: 1100, endMs: 1900 }] },
  ]);

  // Multiple main tracks force time-based matching; untimed translation rows cannot attach and are counted in unmatchedAttachments.
  const twoMains = buildSugDocument(inspected, {
    'track-main': 'main',
    'track-bg': 'main',
    'track-tr': 'translation',
    'track-ro': 'romanization',
    'track-empty': 'ignore',
  });
  expect(twoMains.unmatchedAttachments).toBe(2);
  expect(twoMains.document.translationTracks[0].contents).toHaveLength(0);
  expect(twoMains.document.lines.map(l => l.words[0].text)).toEqual(['朝', '声', '夜']);

  // Incomplete checkpoints only count non-ignored tracks.
  const incompletePayload = multitrackPayload({
    tracks: [
      { id: 'main', name: 'Main', sentences: [row('a', [char('歌', [1000], { is_sentence_end: true, sentence_end_ts: 2000 })])] },
      { id: 'extra', name: 'Extra', sentences: [row('b', [char('未', [], { check_count: 1, is_sentence_end: true })])] },
    ],
    primary_track_id: 'main',
  });
  const incInspected = inspectSugFile(incompletePayload, measure);
  expect(buildSugDocument(incInspected, { main: 'main', extra: 'ignore' }).incompleteCheckpoints).toBe(0);
  expect(buildSugDocument(incInspected, { main: 'main', extra: 'background' }).incompleteCheckpoints).toBe(2);
});

it('renders multitrack SUG preview in LyricAcquisition, collapses ignored tracks, and blocks confirm without main lyric lines', () => {
  vi.spyOn(sugTiming, 'measureSugText').mockReturnValue(measure);
  const store = new AcquisitionStore();
  store.setTab('text');
  const apply = vi.fn();
  const onImported = vi.fn();
  const view = render(
    <LyricAcquisition
      store={store}
      searchConditions={{} as any}
      document={createLyricDocument('原')}
      apply={apply}
      onImported={onImported}
    />,
  );

  fireEvent.change(screen.getByLabelText('文本格式'), { target: { value: 'sug' } });
  fireEvent.change(screen.getByLabelText('待导入歌词文本'), { target: { value: multitrackPayload() } });
  fireEvent.click(screen.getByRole('button', { name: '预览文本' }));

  // Primary track is main (expanded), secondary tracks default to ignore (collapsed).
  expect(screen.getByText('track-main')).toBeTruthy();
  expect(screen.getByText('朝')).toBeTruthy();
  expect(screen.queryByText('早晨')).toBeNull();

  // Switch translation track from ignore to translation -> preview expands & 1:1 attaches cleanly.
  const previewPane = view.container.querySelectorAll('section')[1];
  const roleSelects = previewPane.querySelectorAll('select');
  expect(roleSelects).toHaveLength(5);
  fireEvent.change(roleSelects[2], { target: { value: 'translation' } });
  expect(screen.getByText('早晨')).toBeTruthy();
  const confirmButton = screen.getByRole('button', { name: '确认导入并替换歌词' }) as HTMLButtonElement;
  expect(confirmButton.disabled).toBe(false);

  // Switch main track to ignore while translation is still selected -> confirm disabled + blocking hint shown.
  fireEvent.change(roleSelects[0], { target: { value: 'ignore' } });
  expect(screen.queryByText('朝')).toBeNull();
  expect(confirmButton.disabled).toBe(true);
  expect(screen.getByText(/acquire\.sugNeedMainForAttachments|主歌词轴/)).toBeTruthy();

  // Switch main track back to main and import -> calls apply with replace-document containing translation track.
  fireEvent.change(roleSelects[0], { target: { value: 'main' } });
  expect(confirmButton.disabled).toBe(false);
  fireEvent.click(confirmButton);
  expect(apply).toHaveBeenCalledTimes(1);
  const cmd = apply.mock.calls[0][0];
  expect(cmd.type).toBe('replace-document');
  expect(cmd.document.lines).toHaveLength(2);
  expect(cmd.document.translationTracks).toHaveLength(1);
  expect(onImported).toHaveBeenCalledTimes(1);
});
