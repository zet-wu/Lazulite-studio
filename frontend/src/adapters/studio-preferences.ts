import { useSyncExternalStore } from 'react';
import { preferences, savePreference } from './preferences';
import { defaultAlignmentOptions, type AlignmentOptions } from './http/alignment';
import { smartExtendModes } from '../domain/alignment';

type Widen<T> = T extends boolean ? boolean : T extends number ? number : string;
export function usePreference<T extends string | boolean | number>(key: string, initial: T): [Widen<T>, (value: Widen<T>) => void] {
  const raw = useSyncExternalStore(subscribe, () => preferences.getItem(key));
  const value = raw === null ? initial : typeof initial === 'boolean' ? raw === 'true' : typeof initial === 'number' ? Number(raw) : raw;
  // savePreference broadcasts failures and rolls back the shared value.
  return [value as Widen<T>, next => { void savePreference(key, String(next)).catch(() => undefined); }];
}
function subscribe(listener: () => void) {
  window.addEventListener('studio-preference-change', listener);
  return () => window.removeEventListener('studio-preference-change', listener);
}
export const particlesEnabled = () => preferences.getItem('studio:convert-particles') !== 'false';
export function alignmentDefaults(raw = preferences.getItem('studio:alignment-defaults')) {
  const defaults = defaultAlignmentOptions();
  const stored = Object.fromEntries(Object.entries(raw ? JSON.parse(raw) : {}).filter(([key]) => Object.hasOwn(defaults, key))) as Partial<AlignmentOptions>;
  const smartExtend = stored.smart_extend && smartExtendModes.includes(stored.smart_extend) ? stored.smart_extend : defaults.smart_extend;
  return {...defaults, ...stored, normalize_input: typeof stored.normalize_input === 'boolean' ? stored.normalize_input : defaults.normalize_input,
    smart_extend: smartExtend, model_preview: '', scope_ids:null, scope_envelope_ids:null, convert_particles: particlesEnabled()};
}
export function resolveDefaultModel(items: {name:string; directory_name?:string; type:string|null; status:string; id:string|null}[], raw = preferences.getItem('studio:alignment-model')) {
  if (!raw) return {id: '', missing: false};
  const stored = JSON.parse(raw) as {name:string; type:string};
  const model = items.find(item => (item.directory_name??item.name) === stored.name && item.type === stored.type && item.status === 'ready');
  return {id:model?.id ?? '', missing:!model};
}

export const backgroundDefaults = () => ({skipAlignment: preferences.getItem('studio:background-skip-alignment') !== 'false', skipSync: preferences.getItem('studio:background-skip-sync') !== 'false'});
