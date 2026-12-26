import {act,renderHook,cleanup,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {DEFAULT_SNAP_TOLERANCE_PX,useTimelineSnapTolerance,useTimelineVisibility,useStagingIgnoredCharacters} from '../src/adapters/timeline-preferences';
import {loadPreferences} from '../src/adapters/preferences';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen} from '@testing-library/react';
import {StudioSettings} from '../src/features/editor/StudioSettings';
afterEach(()=>{cleanup();vi.unstubAllGlobals();localStorage.clear();});
it('shares actual visibility and literal characters between independently mounted consumers and remounts',()=>{
 const first=renderHook(()=>[useTimelineVisibility(),useStagingIgnoredCharacters()] as const);
 const second=renderHook(()=>[useTimelineVisibility(),useStagingIgnoredCharacters()] as const);
 expect(first.result.current[0][0]).toMatchObject({spectrum:false,staging:true,word:true});
 act(()=>first.result.current[0][1]('staging',false));
 expect(second.result.current[0][0]).toMatchObject({staging:false,word:true});
 act(()=>second.result.current[0][1]('spectrum',true));
 expect(first.result.current[0][0].spectrum).toBe(true);
 act(()=>first.result.current[1][1]('  😀\t'));
 expect(second.result.current[1][0]).toBe('  😀\t');
 first.unmount();second.unmount();
 const reopened=renderHook(()=>[useTimelineVisibility(),useStagingIgnoredCharacters()] as const);
 expect(reopened.result.current[0][0]).toMatchObject({staging:false,spectrum:true});
 expect(reopened.result.current[1][0]).toBe('  😀\t');
 act(()=>reopened.result.current[1][1](''));expect(reopened.result.current[1][0]).toBe('');
});
it('stores pixel snap tolerance under the px preference key and validates 0-32 px in settings',()=>{
 const hook=renderHook(()=>useTimelineSnapTolerance());
 expect(hook.result.current[0]).toBe(DEFAULT_SNAP_TOLERANCE_PX);
 act(()=>hook.result.current[1](12));
 expect(localStorage.getItem('studio:timeline-snap-tolerance-px')).toBe('12');
 hook.unmount();

 render(<QueryClientProvider client={new QueryClient()}><StudioSettings initial="timeline" close={()=>{}}/></QueryClientProvider>);
 const input=screen.getByRole('spinbutton',{name:'吸附容差'}) as HTMLInputElement;
 expect(input.name).toBe('snap-tolerance-px');
 expect(input.min).toBe('0');
 expect(input.max).toBe('32');
 expect(input.value).toBe('12');
 expect(input.nextElementSibling?.textContent).toBe('px');

 fireEvent.change(input,{target:{value:'33'}});
 fireEvent.blur(input);
 expect(input.getAttribute('aria-invalid')).toBe('true');
 expect(localStorage.getItem('studio:timeline-snap-tolerance-px')).toBe('12');

 fireEvent.change(input,{target:{value:'0'}});
 fireEvent.blur(input);
 expect(input.getAttribute('aria-invalid')).toBe('false');
 expect(localStorage.getItem('studio:timeline-snap-tolerance-px')).toBe('0');
});
it('broadcasts a portable preference failure and rolls back both mounted consumers',async()=>{
 vi.stubGlobal('fetch',vi.fn(async(_url,options?:RequestInit)=>options?.method==='PATCH'?new Response('{}',{status:503}):Response.json({version:1,revision:0,library_id:'a'.repeat(32),values:{}})));
 await loadPreferences();
 const first=renderHook(()=>useTimelineVisibility()),second=renderHook(()=>useTimelineVisibility());
 const report=vi.fn();window.addEventListener('studio-preference-error',report);
 try{
  act(()=>first.result.current[1]('word',false));expect(second.result.current[0].word).toBe(false);
  await waitFor(()=>expect(report).toHaveBeenCalledTimes(1));
  expect(first.result.current[0].word).toBe(true);expect(second.result.current[0].word).toBe(true);
 }finally{window.removeEventListener('studio-preference-error',report);}
});
