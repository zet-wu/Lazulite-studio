import { message } from '../domain/messages';
import { preferences } from '../adapters/preferences';
import { useEffect, useRef, useState } from 'react';

export const shortcutActions = {
  save: ['shortcuts.fileHistory', 'menu.save', 'KeyS'], undo: ['shortcuts.fileHistory', 'menu.undo', 'KeyZ'], redo: ['shortcuts.fileHistory', 'menu.redo', 'KeyZ'],
  merge: ['shortcuts.editing', 'editor.merge', 'KeyT'], split: ['shortcuts.editing', 'editor.splitUnit', 'KeyG'],
  wrapRuby: ['shortcuts.editing', 'rubyWrap.action', 'KeyR'],
  selectAll: ['shortcuts.editing', 'shortcuts.selectAll', 'KeyA'], remove: ['shortcuts.editing', 'shortcuts.remove', 'Delete'],
  slower: ['shortcuts.playback', 'shortcuts.slower', 'KeyQ'], faster: ['shortcuts.playback', 'shortcuts.faster', 'KeyE'],
  start: ['shortcuts.timing', 'sync.start', 'KeyS'], next: ['shortcuts.timing', 'sync.step', 'KeyD'], end: ['shortcuts.timing', 'sync.end', 'KeyF'],
  previous: ['shortcuts.timing', 'sync.previousUnit', 'ArrowLeft'], following: ['shortcuts.timing', 'sync.nextUnit', 'ArrowRight'],
  previousLine: ['shortcuts.timing', 'sync.previousLine', 'ArrowUp'], followingLine: ['shortcuts.timing', 'sync.nextLine', 'ArrowDown'],
  play: ['shortcuts.playback', 'shortcuts.toggle', 'Space'],
  seekBack: ['shortcuts.seek', 'shortcuts.back', 'ArrowLeft'], seekForward: ['shortcuts.seek', 'shortcuts.forward', 'ArrowRight'],
  seekStart: ['shortcuts.seek', 'shortcuts.begin', 'Home'], seekEnd: ['shortcuts.seek', 'shortcuts.end', 'End'],
} as const;
export type ShortcutAction = keyof typeof shortcutActions;
export type Binding = { code: string; ctrl: boolean; meta: boolean; alt: boolean; shift: boolean };
export type Bindings = Record<ShortcutAction, Binding>;
const storageKey = 'lazulite-shortcuts';
const plain = (code: string): Binding => ({ code, ctrl: false, meta: false, alt: false, shift: false });
export const defaultBindings = Object.fromEntries(Object.entries(shortcutActions).map(([key, value]) => [key, {...plain(value[2]), ...(['save','undo','redo','selectAll'].includes(key) ? (/Mac/.test(navigator.platform) ? {meta:true} : {ctrl:true}) : {}), ...(key==='redo'?{shift:true}:{})}])) as Bindings;
export function captureBinding(event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): Binding {
  return { code: event.code, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey };
}
export function matchesBinding(event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, binding: Binding) {
  return event.code === binding.code && event.ctrlKey === binding.ctrl && event.metaKey === binding.meta && event.altKey === binding.alt && event.shiftKey === binding.shift;
}
const same = (a: Binding, b: Binding) => a.code === b.code && a.ctrl === b.ctrl && a.meta === b.meta && a.alt === b.alt && a.shift === b.shift;
export function bindingError(action: ShortcutAction, binding: Binding, bindings: Bindings): import('../domain/messages').Message | null {
  if (!/^(Key[A-Z]|Digit[0-9]|Arrow(Left|Right|Up|Down)|Home|End|Space|Delete|Backspace|F[1-9][0-9]?|Numpad[0-9])$/.test(binding.code)) return message('shortcuts.reserved');
  if (/^F/.test(binding.code) || (binding.alt && (/^Arrow/.test(binding.code) || binding.code === 'Space')) ||
    ((binding.ctrl || binding.meta) && /^(Key[WTNR]|Tab)$/.test(binding.code)) ||
    (binding.ctrl && binding.alt)) return message('shortcuts.system');
  if (action !== 'play' && same(binding, defaultBindings.play)) return message('shortcuts.reserved');
  const scope = shortcutActions[action][0];
  for (const other of Object.keys(shortcutActions) as ShortcutAction[]) {
    if (other === action) continue;
    const otherScope = shortcutActions[other][0];
    if ((scope === otherScope || ![scope, otherScope].every(scope => scope === 'shortcuts.timing' || scope === 'shortcuts.seek')) && same(binding, bindings[other])) return {key:'shortcuts.conflict',values:{actionKey:shortcutActions[other][1]}};
  }
  return null;
}
export function readBindings(): Bindings {
  let value: unknown;
  try { value = JSON.parse(preferences.getItem(storageKey) ?? 'null'); } catch { value = null; }
  const result = { ...defaultBindings };
  if (value && typeof value === 'object') {
    const stored = value as Partial<Bindings>;
    const actions=Object.keys(shortcutActions) as ShortcutAction[];
    for (const action of actions) {
      const binding = stored[action];
      if (binding && typeof binding.code === 'string' && ['ctrl', 'meta', 'alt', 'shift'].every(key => typeof binding[key as keyof Binding] === 'boolean')) result[action] = binding;
    }
    // Check the complete saved table so valid swaps do not collide with defaults
    // that another saved action has already moved away from.
    let changed=true;
    while(changed) {
      changed=false;
      for(const action of actions) {
        if(!same(result[action],defaultBindings[action])&&bindingError(action,result[action],result)) {
          result[action]=defaultBindings[action];changed=true;
        }
      }
    }

  }
  return result;
}
export function saveBindings(bindings: Bindings) {
  preferences.setItem(storageKey, JSON.stringify(bindings));
  window.dispatchEvent(new Event('studio-shortcuts-change'));
}
export function useShortcuts() {
  const [bindings, setBindings] = useState(readBindings);
  useEffect(() => {
    const update = () => setBindings(readBindings());
    window.addEventListener('studio-preference-change',update); window.addEventListener('storage', update); window.addEventListener('studio-shortcuts-change', update);
    return () => { window.removeEventListener('studio-preference-change',update); window.removeEventListener('storage', update); window.removeEventListener('studio-shortcuts-change', update); };
  }, []);
  return bindings;
}
export function formatBinding(binding: Binding, mac = /Mac/.test(navigator.platform)) {
  const names: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: 'Space' };
  return [binding.ctrl && (mac ? '⌃' : 'Ctrl'), binding.meta && (mac ? '⌘' : 'Win'), binding.alt && (mac ? '⌥' : 'Alt'), binding.shift && (mac ? '⇧' : 'Shift'), names[binding.code] ?? binding.code.replace(/^Key|^Digit/, '')].filter(Boolean).join(' + ');
}
export function hasBlockingOverlay() {
  return Boolean(document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], details[data-top-menu][open]'));
}
export function isEditableTextTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  if (target.closest('textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [data-top-menu]')) return true;
  const input = target.closest('input');
  return Boolean(input && !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'image', 'color', 'file'].includes(input.type));
}
export function shortcutInput(target: EventTarget | null, code?: string, playback = false) {
  if (hasBlockingOverlay() || isEditableTextTarget(target)) return true;
  if (!(target instanceof Element)) return false;
  if (target.closest('input[type="range"], select, [role="separator"]') && (!code || /^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(code))) return true;
  if (target.closest('button, a, summary, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]') && (!code || code === 'Enter' || code === 'Space' && !playback)) return true;
  return !playback && code === 'Space' && Boolean(target.closest('select, input[type="checkbox"], input[type="radio"]'));
}

/** The workspace owns playback keys even when no media is loaded. */
export function usePlaybackShortcut(toggle: () => void) {
  const keys = useShortcuts();
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  useEffect(() => {
    const pressed = new Set<string>();
    const handle = (event: KeyboardEvent) => {
      if (event.type === 'keyup' && pressed.delete(event.code)) {
        event.preventDefault(); event.stopPropagation(); return;
      }
      if (!matchesBinding(event, keys.play)) return;
      if (event.defaultPrevented || event.isComposing || shortcutInput(event.target, event.code, true)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'keydown') {
        const held = pressed.has(event.code); pressed.add(event.code);
        if (!event.repeat && !held) toggleRef.current();
      }
    };
    const release = () => pressed.clear();
    window.addEventListener('keydown', handle, true);
    window.addEventListener('keyup', handle, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', handle, true);
      window.removeEventListener('keyup', handle, true);
      window.removeEventListener('blur', release);
    };
  }, [keys.play]);
}
