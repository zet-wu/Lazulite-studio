import { expect, it } from 'vitest';
import { bindingError, captureBinding, defaultBindings, formatBinding, matchesBinding } from '../src/features/shortcuts';

it('allows disjoint arrow scopes but rejects global and fixed conflicts with exact modifiers', () => {
  expect(bindingError('previous', defaultBindings.previous, defaultBindings)).toBeNull();
  expect((bindingError('play', defaultBindings.previous, defaultBindings))?.key).toBe('shortcuts.conflict');
  expect((bindingError('start', { ...defaultBindings.start, ctrl: true }, defaultBindings))?.key).toBe('shortcuts.conflict');
  expect(matchesBinding(new KeyboardEvent('keydown', { code: 'KeyS', shiftKey: true }), defaultBindings.start)).toBe(false);
  const custom = captureBinding(new KeyboardEvent('keydown', { code: 'KeyG', altKey: true, shiftKey: true }));
  expect(bindingError('start', custom, defaultBindings)).toBeNull();
  expect(bindingError('start', { ...custom, alt: false, meta: true }, defaultBindings)).toBeNull();
  expect(formatBinding(custom, true)).toBe('⌥ + ⇧ + G');
  expect(formatBinding(custom, false)).toBe('Alt + Shift + G');
});

it('reserves plain Space for playback even when playback has an custom binding', () => {
  const bindings = {...defaultBindings, play: {...defaultBindings.play, code: 'KeyP'}};
  expect(bindingError('start', defaultBindings.play, bindings)?.key).toBe('shortcuts.reserved');
  expect(bindingError('play', bindings.play, bindings)).toBeNull();
});

it('recovers an invalid entry without discarding other custom actions or missing new defaults',async()=>{
 const {readBindings}=await import('../src/features/shortcuts');
 localStorage.setItem('lazulite-shortcuts',JSON.stringify({start:{...defaultBindings.start,code:'KeyJ'},end:{...defaultBindings.end,code:'F5'}}));
 const values=readBindings();expect(values.start.code).toBe('KeyJ');expect(values.end).toEqual(defaultBindings.end);expect(values.faster).toEqual(defaultBindings.faster);
 localStorage.clear();
});

it('keeps a valid swap between two saved action bindings',async()=>{
 const {readBindings}=await import('../src/features/shortcuts');
 localStorage.setItem('lazulite-shortcuts',JSON.stringify({...defaultBindings,merge:defaultBindings.split,split:defaultBindings.merge}));
 const result=readBindings();expect(result.merge).toEqual(defaultBindings.split);expect(result.split).toEqual(defaultBindings.merge);localStorage.clear();
});

it('shares text, overlay and native navigation isolation across shortcuts',async()=>{
 const {shortcutInput}=await import('../src/features/shortcuts');
 for(const type of ['checkbox','radio','range','color','file']){
  const input=document.createElement('input');input.type=type;
  for(const code of ['KeyQ','KeyE','KeyS','KeyD','KeyF','KeyT','KeyG'])expect(shortcutInput(input,code)).toBe(false);
  expect(shortcutInput(input,'ArrowRight')).toBe(type==='range');
 }
 const textbox=document.createElement('div');textbox.setAttribute('role','textbox');expect(shortcutInput(textbox,'KeyT')).toBe(true);
 for(const role of ['dialog','menu','listbox']){const overlay=document.createElement('div');overlay.setAttribute('role',role);document.body.append(overlay);expect(shortcutInput(null,'KeyQ')).toBe(true);overlay.remove();}
 expect(defaultBindings.merge.code).toBe('KeyT');expect(defaultBindings.split.code).toBe('KeyG');
});

it('fills the new reading action while preserving saved merge/split keys and resolving R conflicts',async()=>{
 const {readBindings}=await import('../src/features/shortcuts');
 const {wrapRuby:_,...stored}=defaultBindings;
 localStorage.setItem('lazulite-shortcuts',JSON.stringify({...stored,merge:{...stored.merge,code:'KeyM'},split:{...stored.split,code:'KeyK'}}));
 const result=readBindings();expect(result.merge.code).toBe('KeyM');expect(result.split.code).toBe('KeyK');expect(result.wrapRuby.code).toBe('KeyR');
 localStorage.setItem('lazulite-shortcuts',JSON.stringify({...stored,slower:{...stored.slower,code:'KeyR'}}));
 const conflict=readBindings();expect(conflict.slower).toEqual(defaultBindings.slower);expect(conflict.wrapRuby.code).toBe('KeyR');localStorage.clear();
});
