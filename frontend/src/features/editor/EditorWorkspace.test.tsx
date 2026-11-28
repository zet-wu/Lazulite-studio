import {createProjectDocument} from '../../domain/project-document';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { createLine, createLyricDocument } from '../../domain/lyric-document';
import { EditorWorkspace } from './EditorWorkspace';

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
vi.stubGlobal('matchMedia', () => ({ matches: false }));
HTMLElement.prototype.scrollTo = vi.fn();
Object.defineProperties(HTMLElement.prototype, { offsetHeight: { configurable: true, get: () => 800 }, offsetWidth: { configurable: true, get: () => 1200 } });
Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() });

afterEach(() => { cleanup(); localStorage.clear(); });

it('selects 注音 independently and opens its card menu while leaving input context native', () => {
  const lyric = createLyricDocument('歌');
  const line = lyric.lines[0], word = line.words[0];
  word.rubyUnits = [
    { id: 'r1', reading: 'う', beginMs: null, endMs: null },
    { id: 'r2', reading: 'た', beginMs: null, endMs: null },
  ];
  const apply = vi.fn();
  const { container } = render(<MemoryRouter><EditorWorkspace title="测试" document={lyric} project={createProjectDocument(lyric)} apply={apply}
    undo={() => {}} redo={() => {}} canUndo={false} canRedo={false} dirty={false}
    onSave={() => {}} /></MemoryRouter>);
  const tile = container.querySelector<HTMLElement>('[data-ruby-id="r1"]')!;
  fireEvent.click(tile);
  expect(screen.getAllByText('注音已选 1')[0]).toBeVisible();
  fireEvent.contextMenu(tile, { clientX: 20, clientY: 30 });
  fireEvent.click(screen.getByRole('menuitem', { name: '添加读音' }));
  expect(screen.getByRole('textbox', { name: '新增读音 歌' })).toBeVisible();
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.contextMenu(screen.getAllByRole('textbox', { name: '读音 歌' })[0]);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('routes desktop history shortcuts only outside inputs, dialogs and IME composition', () => {
  const lyric = createLyricDocument('歌');
  const undo = vi.fn(), redo = vi.fn(), onSave = vi.fn();
  const { container } = render(<MemoryRouter><EditorWorkspace title="测试" document={lyric} project={createProjectDocument(lyric)} apply={() => {}}
    undo={undo} redo={redo} canUndo canRedo dirty onSave={onSave}
    /></MemoryRouter>);
  const line = container.querySelector<HTMLElement>('[data-line-id]')!;
  const word = screen.getByRole('textbox', { name: '词 歌' });
  fireEvent.keyDown(line, { key: 'z', code:'KeyZ', ctrlKey: true });
  fireEvent.keyDown(line, { key: 'Z', code:'KeyZ', ctrlKey: true, shiftKey: true });
  expect(undo).toHaveBeenCalledOnce();
  expect(redo).toHaveBeenCalledOnce();
  fireEvent.keyDown(word, { key: 'z', code:'KeyZ', ctrlKey: true });
  fireEvent.keyDown(word, { key: 'Z', code:'KeyZ', ctrlKey: true, shiftKey: true });
  fireEvent.keyDown(line, { key: 'z', code:'KeyZ', ctrlKey: true, isComposing: true });
  expect(undo).toHaveBeenCalledOnce();
  expect(redo).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('歌词设置'));
  fireEvent.click(screen.getByRole('button', { name: '歌词元数据' }));
  fireEvent.keyDown(screen.getByRole('dialog', { name: '歌词元数据' }), { key: 'z', code:'KeyZ', ctrlKey: true });
  expect(undo).toHaveBeenCalledOnce();
  fireEvent.keyDown(line, { key: 's', code:'KeyS', ctrlKey: true });
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('dialog', {name:'歌词元数据'}), {key:'Escape'});
  fireEvent.keyDown(line, { key: 's', code:'KeyS', ctrlKey: true });
  expect(onSave).toHaveBeenCalledOnce();
});

it('rejects an occupied preceding main row without searching farther back or changing selection', () => {
  const lyric = createLyricDocument();
  lyric.lines = ['未占用', '前主行', '背景', '源行'].map(text => createLine(text));
  lyric.lines[2].backgroundOf = lyric.lines[1].id;
  const apply = vi.fn();
  render(<MemoryRouter><EditorWorkspace title="背景" document={lyric} project={createProjectDocument(lyric)} selectedLineId={lyric.lines[3].id} apply={apply}
    undo={() => {}} redo={() => {}} canUndo={false} canRedo={false} dirty={false}
    onSave={() => {}} /></MemoryRouter>);
  fireEvent.click(window.document.querySelector(`[data-line-id="${lyric.lines[3].id}"] > [data-outline-drag]`)!);
  expect(screen.getByLabelText('所属主行')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('背景歌词'));
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('前一主行已有背景');
  expect(screen.getByLabelText('背景歌词')).not.toBeChecked();
  expect(screen.getByText('已选行：L3')).toBeVisible();
});

it('dispatches exactly one attachment to the nearest main row, skipping background rows', () => {
  const lyric = createLyricDocument();
  lyric.lines = ['前行', '背景', '最近主行', '源行'].map(text => createLine(text));
  lyric.lines[1].backgroundOf = lyric.lines[0].id;
  const apply = vi.fn();
  render(<MemoryRouter><EditorWorkspace title="背景" document={lyric} project={createProjectDocument(lyric)} selectedLineId={lyric.lines[3].id} apply={apply}
    undo={() => {}} redo={() => {}} canUndo={false} canRedo={false} dirty={false}
    onSave={() => {}} /></MemoryRouter>);
  fireEvent.click(window.document.querySelector(`[data-line-id="${lyric.lines[3].id}"] > [data-outline-drag]`)!);
  fireEvent.click(screen.getByLabelText('背景歌词'));
  expect(apply).toHaveBeenCalledExactlyOnceWith({ type: 'set-background-of', lineId: lyric.lines[3].id, parentLineId: lyric.lines[2].id });
});

it('splits from the word menu with default graphemes and preserved spaces, confirming boundaries for a long word', () => {
  const lyric = createLyricDocument('中文 I  still e\u0301'), word = lyric.lines[0].words[0];
  word.beginMs = 0; word.endMs = 1000;
  const apply = vi.fn();
  const { container, rerender } = render(<MemoryRouter><EditorWorkspace title="分词" document={lyric} project={createProjectDocument(lyric)} apply={apply}
    undo={() => {}} redo={() => {}} canUndo={false} canRedo={false} dirty={false}
    onSave={() => {}} /></MemoryRouter>);
  fireEvent.contextMenu(container.querySelector('[data-word-id]')!);
  fireEvent.click(screen.getByRole('menuitem', { name: '拆分词' }));
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', {name:'应用'}));
  expect(apply.mock.calls[0][0]).toMatchObject({ type: 'segment-words', changes: [{ words: [
    { text: '中', beginMs: 0 }, { text: '文' }, { text: ' ' }, { text: 'I' }, { text: '  ' }, { text: 'still' }, { text: ' ' }, { text: 'e\u0301', endMs: 1000 },
  ] }] });
  word.text = 'internationalization';
  rerender(<MemoryRouter><EditorWorkspace title="分词" document={{ ...lyric }} apply={apply}
    undo={() => {}} redo={() => {}} canUndo={false} canRedo={false} dirty={false}
    onSave={() => {}} /></MemoryRouter>);
  fireEvent.contextMenu(container.querySelector('[data-word-id]')!);
  fireEvent.click(screen.getByRole('menuitem', { name: '拆分词' }));
  expect(screen.getByRole('dialog', { name: '拆分词' })).toBeVisible();
  expect(screen.getByRole('button',{name:'应用'})).toBeDisabled();
  expect(apply).toHaveBeenCalledOnce();
});

it('keeps the selected object and real focus when deletion is rejected', () => {
  const lyric = createLyricDocument('歌');
  const apply = vi.fn(() => { throw new Error('删除被拒绝'); });
  const { container } = render(<MemoryRouter><EditorWorkspace title="测试" document={lyric} apply={apply}
    undo={() => {}} redo={() => {}} canUndo={false} canRedo={false} dirty={false} onSave={() => {}} /></MemoryRouter>);
  const word = container.querySelector<HTMLElement>('[data-word-id]')!;
  fireEvent.click(word); word.focus();
  fireEvent.keyDown(word, { key: 'Delete', code:'Delete' });
  expect(apply).toHaveBeenCalledOnce();
  expect(screen.getByRole('alert')).toHaveTextContent('删除被拒绝');
  expect(word).toHaveFocus();
});

it('keeps project dialog writes locked while close remains available during alignment', () => {
  const lyric = createLyricDocument('歌'), apply = vi.fn();
  const props = {title:'锁定', document:lyric, project:createProjectDocument(lyric), apply, undo:vi.fn(), redo:vi.fn(), canUndo:false, canRedo:false, dirty:false, onSave:vi.fn()};
  const view = render(<MemoryRouter><EditorWorkspace {...props}/></MemoryRouter>);
  fireEvent.click(screen.getByText('歌词设置'));
  fireEvent.click(screen.getByRole('button', {name:'歌词元数据'}));
  const alignment = {locked:true} as import('../AlignmentPanel').AlignmentControl;
  view.rerender(<MemoryRouter><EditorWorkspace {...props} alignment={alignment}/></MemoryRouter>);
  const dialog = screen.getByRole('dialog', {name:'歌词元数据'});
  expect(dialog.querySelector('input')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', {name:'关闭歌词元数据'}));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(apply).not.toHaveBeenCalled();
});

it('falls back to manual word splitting when automatic segmentation leaves one part', async()=>{
  const apply=vi.fn();
  const lyric=createLyricDocument('hello');
  const view=render(<MemoryRouter><EditorWorkspace title="测试" document={lyric} project={createProjectDocument(lyric)} apply={apply} undo={()=>{}} redo={()=>{}} canUndo={false} canRedo={false} dirty={false} onSave={()=>{}}/></MemoryRouter>);
  const word=view.container.querySelector<HTMLElement>('main [data-word-id]')!;fireEvent.click(word);fireEvent.keyDown(word,{key:'g',code:'KeyG'});
  expect(await screen.findByRole('dialog',{name:'拆分词'})).toBeVisible();expect(apply).not.toHaveBeenCalled();
});

it.each([['きょう','batch'],['abc','split-ruby']])('routes G from the reading %s to %s', (reading,type)=>{
  const lyric=createLyricDocument('字');lyric.lines[0].words[0].rubyUnits=[{id:'reading',reading,beginMs:null,endMs:null}];
  const apply=vi.fn();const view=render(<MemoryRouter><EditorWorkspace title="测试" document={lyric} project={createProjectDocument(lyric)} apply={apply} undo={()=>{}} redo={()=>{}} canUndo={false} canRedo={false} dirty={false} onSave={()=>{}}/></MemoryRouter>);
  const unit=view.container.querySelector<HTMLElement>('[data-ruby-id="reading"]')!;fireEvent.click(unit);fireEvent.keyDown(unit,{key:'g',code:'KeyG'});
  expect(apply).toHaveBeenCalledOnce();expect(apply.mock.calls[0][0].type).toBe(type);
});

it.each(['advanced','simple'])('previews body words as readings in %s view; cancellation stays outside history and commit is atomic', async display=>{
 const {createWord}=await import('../../domain/lyric-document');
 localStorage.setItem('studio:editor-display',display);
 const lyric=createLyricDocument(),line=lyric.lines[0];line.words=['my',' ','patient'].map((text,i)=>({...createWord(text,`wrap-${i}`),beginMs:text.trim()?i*100:null,endMs:text.trim()?i*100+80:null}));
 const apply=vi.fn();const view=render(<MemoryRouter><EditorWorkspace title="转注音" document={lyric} project={createProjectDocument(lyric)} apply={apply} undo={()=>{}} redo={()=>{}} canUndo={false} canRedo={false} dirty={false} onSave={()=>{}}/></MemoryRouter>);
 const words=()=>view.container.querySelectorAll<HTMLElement>('main [data-word-id]');
 fireEvent.click(words()[0]);fireEvent.click(words()[2],{shiftKey:true});fireEvent.keyDown(words()[0],{code:'KeyR'});
 let input=screen.getByRole('textbox',{name:'请输入新词正文'});expect(input).toHaveFocus();expect(view.container.querySelectorAll('[data-ruby-wrap-draft]')).toHaveLength(1);expect(words()).toHaveLength(1);
 expect(screen.getByRole('textbox',{name:'读音 my 开始秒数'})).toHaveValue('0');
 expect(screen.getByRole('textbox',{name:'读音 patient结束秒数'})).toHaveValue('0.28');
 fireEvent.keyDown(input,{key:'Escape'});expect(apply).not.toHaveBeenCalled();expect(words()).toHaveLength(3);
 fireEvent.keyDown(words()[0],{code:'KeyR'});input=screen.getByRole('textbox',{name:'请输入新词正文'});fireEvent.change(input,{target:{value:'忍耐'}});fireEvent.keyDown(input,{key:'Enter'});
 expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({type:'wrap-words-ruby',wordIds:['wrap-0','wrap-1','wrap-2'],text:'忍耐'}));
});

it('offers wrapping only on the canvas and explains invalid ruby selections',()=>{
 const lyric=createLyricDocument('歌'),word=lyric.lines[0].words[0];word.rubyUnits=[{id:'existing',reading:'うた',beginMs:null,endMs:null}];
 const view=render(<MemoryRouter><EditorWorkspace title="菜单" document={lyric} project={createProjectDocument(lyric)} apply={vi.fn()} undo={()=>{}} redo={()=>{}} canUndo={false} canRedo={false} dirty={false} onSave={()=>{}}/></MemoryRouter>);
 fireEvent.contextMenu(view.container.querySelector('main [data-word-id]')!);const item=screen.getByRole('menuitem',{name:'转为新建词注音'});expect(item).toBeDisabled();expect(item).toHaveAttribute('title','选中的正文词已含注音');
 fireEvent.keyDown(screen.getByRole('menu'),{key:'Escape'});fireEvent.contextMenu(view.container.querySelector('[data-outline-drag]')!);expect(screen.queryByRole('menuitem',{name:'转为新建词注音'})).toBeNull();
});

it('commits wrapping through real project history, focuses the new word and restores originals with one undo',async()=>{
 const {useState}=await import('react');const {createWord}=await import('../../domain/lyric-document');
 const {createProjectEditorState,executeProjectCommand,undoProjectCommand,redoProjectCommand}=await import('../../domain/project-document');
 const doc=createLyricDocument();doc.lines[0].words=['my',' ','patient'].map((text,i)=>createWord(text,`live-${i}`));
 function Live(){const [state,set]=useState(()=>createProjectEditorState(createProjectDocument(doc)));return <EditorWorkspace title="历史" project={state.present} document={state.present.lyrics} apply={command=>set(current=>executeProjectCommand(current,{type:'lyrics',command}))} undo={()=>set(undoProjectCommand)} redo={()=>set(redoProjectCommand)} canUndo={!!state.past.length} canRedo={!!state.future.length} dirty={!!state.past.length} onSave={()=>{}}/>;}
 const view=render(<MemoryRouter><Live/></MemoryRouter>);const words=()=>view.container.querySelectorAll<HTMLElement>('main [data-word-id]');
 fireEvent.click(words()[0]);fireEvent.click(words()[2],{shiftKey:true});fireEvent.keyDown(words()[0],{code:'KeyR'});
 let input=screen.getByRole('textbox',{name:'请输入新词正文'});fireEvent.blur(input);expect(words()).toHaveLength(3);expect(screen.getByRole('button',{name:'撤销'})).toBeDisabled();
 fireEvent.keyDown(words()[0],{code:'KeyR'});input=screen.getByRole('textbox',{name:'请输入新词正文'});fireEvent.change(input,{target:{value:'忍耐'}});fireEvent.keyDown(input,{key:'Enter'});
 expect(words()).toHaveLength(1);expect(view.container.querySelectorAll('main [data-ruby-id]')).toHaveLength(2);
 fireEvent.click(screen.getByRole('button',{name:'撤销'}));expect(words()).toHaveLength(3);expect(screen.getByRole('button',{name:'撤销'})).toBeDisabled();
 fireEvent.click(screen.getByRole('button',{name:'重做'}));expect(words()).toHaveLength(1);
});
