import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {ApiError} from '../adapters/http/client';
import {pitchApi} from '../adapters/http/pitch';
import {usePitchTrack, EMPTY_NOTES} from './usePitchTrack';
import {PitchTrack} from './PitchTrack';

beforeEach(()=>vi.stubGlobal('ResizeObserver',class {observe(){} unobserve(){} disconnect(){}}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
function Connected({view='collapsed'}:{view?:'collapsed'|'expanded'}) {
 const track=usePitchTrack('p','a','v');
 return <PitchTrack assetId="a" vocalResultId="v" startMs={0} endMs={4000} track={track} view={view}/>;
}
function show(node: React.ReactElement) {
 return render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>{node}</QueryClientProvider>);
}
it('keeps the same empty notes reference across cache misses and rerenders',async()=>{
 vi.spyOn(pitchApi,'getTrack').mockRejectedValue(new ApiError(404,{code:'pitch_not_available',message:'missing',retryable:false,request_id:''}));
 const seen:unknown[]=[];
 function Probe(){const track=usePitchTrack('p','a','v');seen.push(track.notes);return <span>{track.isSuccess?'ready':'loading'}</span>;}
 show(<Probe/>);
 await screen.findByText('ready');
 expect(seen.length).toBeGreaterThan(1);
 expect(seen.every(notes=>notes===EMPTY_NOTES)).toBe(true);
});
it.each(['collapsed','expanded'] as const)('renders precise note details in %s view without task controls',async view=>{
 vi.spyOn(pitchApi,'getTrack').mockResolvedValue({schema_version:'studio-pitch-v1',job_id:'j',model_id:'GAME-1.0-small',binding:{project_id:'p',asset_id:'a',vocal_result_id:'v'},frame_ms:10,language:null,notes:[{onset_ms:1000,offset_ms:1500,pitch:69.25}],presence_ranges:[]});
 show(<Connected view={view}/>);
 await waitFor(()=>expect(screen.getByLabelText('A4 (69.25) · 1000–1500 ms')).toHaveAttribute('tabindex','0'));
 expect(screen.queryByRole('button')).toBeNull();
});
