import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {pitchApi,type PitchModels} from '../adapters/http/pitch';
import type {VocalResult} from '../adapters/http/client';
import {PitchAnalysisDialog} from './PitchAnalysisDialog';
afterEach(()=>{cleanup();vi.restoreAllMocks();localStorage.clear();});
it('submits selected vocal tracks with a ready explicit model when recommendation is absent',async()=>{
 vi.spyOn(pitchApi,'models').mockResolvedValue({recommended_model_id:'GAME-1.0-medium',items:[{id:'GAME-1.0-small',name:'GAME-1.0-small',status:'ready',languages:['ja']}]} as PitchModels);
 const create=vi.spyOn(pitchApi,'createJob').mockResolvedValue({id:'j',kind:'pitch',status:'queued'});
 const close=vi.fn();
 render(<QueryClientProvider client={new QueryClient()}><PitchAnalysisDialog projectId="p" assetId="a" tracks={[{id:'v',track_role:'vocal'},{id:'b',track_role:'backing'}] as VocalResult[]} close={close}/></QueryClientProvider>);
 const submit=screen.getByRole('button',{name:'提取音符'});
 await waitFor(()=>expect(submit).toBeEnabled());fireEvent.click(submit);
 await waitFor(()=>expect(create).toHaveBeenCalledWith('p',expect.objectContaining({asset_id:'a',vocal_result_ids:['v','b'],model_id:'GAME-1.0-small'})));
 expect(close).toHaveBeenCalled();
});
