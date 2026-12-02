import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLine, createLyricDocument, createWord } from '../../domain/lyric-document';
import { createProjectDocument } from '../../domain/project-document';
import { loadPreferences } from '../../adapters/preferences';
import type { TransportHandle } from '../MediaTransport';
import { EditorWorkspace } from './EditorWorkspace';
import { StudioSettings } from './StudioSettings';
import { useKaraokePreview } from './useKaraokePreview';
import styles from './semantic-editor.module.css';

let position = 0, playing = false, serial = 0;
const frames = new Map<number, FrameRequestCallback>();
const transport = { current: {
  getPositionMs: () => position, getPlaybackRate: () => 1, isPlaying: () => playing,
  seekMs: (value: number) => { position = value; }, play: () => { playing = true; },
  pause: () => { playing = false; }, audition: vi.fn(),
} satisfies TransportHandle };
function step() {
  act(() => { const pending = [...frames.values()]; frames.clear(); pending.forEach(cb => cb(0)); });
}
beforeEach(() => {
  position = 0; playing = false; frames.clear();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++serial, cb); return serial; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  HTMLElement.prototype.scrollTo = vi.fn();
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

it('updates independent body, cross-word ruby and cue clocks while paused, stays editable and resets per project', () => {
  const lyric = createLyricDocument('歌'), line = lyric.lines[0], word = line.words[0];
  word.beginMs = 100; word.endMs = 500;
  word.rubyUnits = [{ id: 'r1', reading: 'う', beginMs: 500, endMs: 100 }];
  const nextWord = createWord('た');
  nextWord.rubyUnits = [{ id: 'r2', reading: 'た', beginMs: null, endMs: null }];
  line.words.push(nextWord);
  const project = createProjectDocument(lyric);
  project.karaoke.cues = [{ id: 'cue', text: '●', beginMs: 0, endMs: 100, anchor: { kind: 'before', lineId: line.id } }];
  project.karaoke.offsets = { '["main","body",""]': 9999 };
  const apply = vi.fn(), applyProject = vi.fn();
  const view = (projectId: string) => <MemoryRouter><EditorWorkspace title="测试" projectId={projectId} document={lyric} project={project} apply={apply} applyProject={applyProject}
    undo={() => {}} redo={() => {}} canUndo={false} canRedo={false} dirty={false} onSave={() => {}} transport={transport}/></MemoryRouter>;
  const { container, rerender } = render(view('one'));
  fireEvent.click(screen.getByRole('button', { name: '卡拉 OK', exact: true }));
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!;
  expect(toggle).toHaveTextContent('预览');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const body = () => container.querySelector<HTMLElement>(`main [data-word-id="${word.id}"] .${styles.syncBody} .${styles.syncText} > span`)!;
  const ruby = (id: string) => container.querySelector<HTMLElement>(`main [data-ruby-id="${id}"] .${styles.syncText} > span`)!;
  position = 300; step();
  expect(body().style.getPropertyValue('--karaoke-wipe')).toBe('50%');
  expect(ruby('r1').style.getPropertyValue('--karaoke-wipe')).toBe('50%');
  expect(ruby('r2').style.getPropertyValue('--karaoke-wipe')).toBe('0%');
  expect(container.querySelector('main [data-cue-id] > span')).toHaveStyle('--karaoke-wipe: 100%');
  position = 500; step();
  expect(ruby('r1')).toHaveStyle('--karaoke-wipe: 0%');
  expect(ruby('r2')).toHaveStyle('--karaoke-wipe: 100%');
  fireEvent.doubleClick(body());
  const input = screen.getByRole('textbox', { name: '词 歌', exact: true });
  expect(input.style.getPropertyValue('--karaoke-wipe')).toBe('');
  fireEvent.change(input, { target: { value: '新歌' } }); fireEvent.keyDown(input, { key: 'Enter' });
  expect(apply).toHaveBeenCalledWith({ type: 'edit-word', lineId: line.id, wordId: word.id, text: '新歌' });
  const cue = container.querySelector<HTMLElement>('main [data-cue-id]')!;
  fireEvent.doubleClick(cue);
  const cueInput = container.querySelector<HTMLInputElement>('main [data-cue-id] input')!;
  fireEvent.change(cueInput, { target: { value: '●●' } }); fireEvent.keyDown(cueInput, { key: 'Enter' });
  expect(applyProject).toHaveBeenCalledWith(expect.objectContaining({ type: 'karaoke', command: expect.objectContaining({ kind: 'cue', text: '●●' }) }));
  fireEvent.click(toggle);
  expect(body().style.getPropertyValue('--karaoke-wipe')).toBe('');
  fireEvent.click(toggle);
  rerender(view('two'));
  fireEvent.click(screen.getByRole('button', { name: '卡拉 OK', exact: true }));
  expect(container.querySelector('main')).not.toHaveAttribute('data-karaoke-preview');
});

it('follows active background rows once, waits for interaction, and respects playback and the preference', () => {
  const lyric = createLyricDocument();
  lyric.lines = [createLine('主'), createLine('背景')];
  lyric.lines[0].beginMs = 0; lyric.lines[0].endMs = 100;
  lyric.lines[1].beginMs = 100; lyric.lines[1].endMs = 200; lyric.lines[1].backgroundOf = lyric.lines[0].id;
  let busy = false;
  const locate = vi.fn();
  const root = document.createElement('main');
  const base = { enabled: true, autoScroll: true, document: lyric, mainRef: { current: root }, transport, interactionActive: () => busy, locate };
  const { rerender } = renderHook(({ autoScroll, enabled }) => useKaraokePreview({ ...base, autoScroll, enabled }), { initialProps: { autoScroll: true, enabled: true } });
  expect(locate).not.toHaveBeenCalled();
  playing = true; step(); step();
  expect(locate).toHaveBeenCalledExactlyOnceWith(lyric.lines[0].id);
  position = 150; busy = true; step();
  expect(locate).toHaveBeenCalledTimes(1);
  busy = false; step();
  expect(locate).toHaveBeenLastCalledWith(lyric.lines[1].id);
  rerender({ autoScroll: false, enabled: true }); position = 0; step();
  expect(locate).toHaveBeenCalledTimes(2);
  rerender({ autoScroll: true, enabled: false }); step();
  expect(frames.size).toBe(0);
});

it('persists auto-scroll across reopening and rolls back a failed save in the settings dialog', async () => {
  let revision = 1, fail = false;
  const values: Record<string, string> = {};
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    if (init?.method === 'PATCH') {
      if (fail) return new Response('', { status: 500 });
      Object.assign(values, JSON.parse(init.body).changes); revision++;
    }
    return Response.json({ version: 1, revision, library_id: 'c'.repeat(32), values });
  }));
  await loadPreferences();
  const mount = () => render(<StudioSettings initial="preview" close={() => {}}/>);
  const view = mount();
  const toggle = screen.getByRole('switch', { name: '播放时自动滚动' });
  expect(toggle).toBeChecked(); fireEvent.click(toggle);
  await waitFor(() => expect(values['studio:karaoke-preview-auto-scroll']).toBe('false'));
  view.unmount(); mount();
  expect(screen.getByRole('switch', { name: '播放时自动滚动' })).not.toBeChecked();
  fail = true; fireEvent.click(screen.getByRole('switch', { name: '播放时自动滚动' }));
  await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
  expect(screen.getByRole('switch', { name: '播放时自动滚动' })).not.toBeChecked();
});
