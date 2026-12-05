import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {afterEach, expect, it, vi} from 'vitest';
import {loadPreferences, preferences, savePreference, writeLibraryPreference, PreferenceSaveError} from '../src/adapters/preferences';
import {formatMessage} from '../src/i18n';
import {StudioSettings} from '../src/features/editor/StudioSettings';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function library() {
  let state={version:1,revision:0,library_id:'e'.repeat(32),values:{} as Record<string,string>};
  const fetcher=vi.fn(async(_url:unknown, init?:RequestInit)=>{
    if(String(_url).includes('-models'))return Response.json({items:[],directory:'',editable:false});
    if(init?.method==='PATCH')state={...state,revision:state.revision+1,values:{...state.values,...JSON.parse(init.body as string).changes}};
    return Response.json(state);
  });
  vi.stubGlobal('fetch',fetcher);
  return {fetcher,values:()=>state.values};
}
it('saves quick split and alignment choices, strips task scope and keeps choices after library reload',async()=>{
  const store=library();await loadPreferences();
  const mount=()=>render(<QueryClientProvider client={new QueryClient()}><StudioSettings initial="editing" close={()=>{}}/></QueryClientProvider>);
  const first=mount();
  fireEvent.click(screen.getByRole('switch',{name:'按日语音拍合并小假名'}));
  await waitFor(()=>expect(JSON.parse(store.values()['studio:quick-split']).japaneseMora).toBe(true));
  fireEvent.click(screen.getByRole('button',{name:'计算与分析'}));
  const gap=screen.getByRole('spinbutton',{name:/行内空隙阈值/});
  fireEvent.change(gap,{target:{value:'321'}});fireEvent.blur(gap);
  await waitFor(()=>expect(JSON.parse(store.values()['studio:alignment-defaults']).gap_threshold_ms).toBe(321));
  const defaults=JSON.parse(store.values()['studio:alignment-defaults']);
  for(const key of ['scope_ids','scope_envelope_ids','model_preview','convert_particles'])expect(defaults).not.toHaveProperty(key);
  first.unmount();await loadPreferences();mount();
  expect(screen.getByRole('switch',{name:'按日语音拍合并小假名'})).toBeChecked();
  fireEvent.click(screen.getByRole('button',{name:'计算与分析'}));
  expect(screen.getByRole('spinbutton',{name:/行内空隙阈值/})).toHaveValue(321);
});
it.each([savePreference,writeLibraryPreference])('surfaces 422 detail and retains fallback for malformed errors (%#)',async save=>{
  const store=library();await loadPreferences();
  for(const [body,status,text,refresh] of [
    [JSON.stringify({detail:'标点权重必须为非负有限数值'}),422,'标点权重必须为非负有限数值',false],
    ['invalid',422,'偏好保存失败，请重试',false],
    [JSON.stringify({detail:[{msg:'bad'}]}),422,'偏好保存失败，请重试',false],
    ['{}',503,'偏好保存失败，请重试',false],
    ['{}',409,'冲突',true],
  ] as const) {
    store.fetcher.mockImplementation(async(_url,init)=>init?.method==='PATCH'?new Response(body,{status}):Response.json({version:1,revision:0,library_id:'e'.repeat(32),values:{}}));
    const error=await save('studio:quick-split','{}').catch(e=>e);
    expect(error).toBeInstanceOf(PreferenceSaveError);
    expect(formatMessage(error.detail)).toContain(text);expect(error.requiresRefresh).toBe(refresh);
    expect(preferences.getItem('studio:quick-split')).toBeNull();
  }
});
