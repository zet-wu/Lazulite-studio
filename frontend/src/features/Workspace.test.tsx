import {act, cleanup, render, screen, waitFor} from '@testing-library/react';
import {QueryClient, QueryClientProvider, onlineManager} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import {afterEach, expect, it, vi} from 'vitest';
import {Workspace} from './Workspace';
import {sampleProject, document as envelope} from '../mocks/data';
import {studioApi} from '../adapters/http/client';

vi.mock('./editor/EditorWorkspace',()=>({EditorWorkspace:({sourceAssetId}:{sourceAssetId?:string})=><div data-testid="editor" data-source={sourceAssetId}>editor</div>}));
vi.mock('./MediaTransport',()=>({MediaTransport:()=>null}));
vi.mock('./MusicUpload',()=>({MusicUpload:()=>null}));
vi.mock('./useProjectJobs',()=>({useProjectJobs:()=>({data:{items:[]}})}));
vi.mock('./useBackgroundJobRecovery',()=>({useBackgroundJobRecovery:()=>({})}));
vi.mock('../adapters/http/events',()=>({subscribeProjectEvents:()=>()=>{}}));
vi.mock('../adapters/recovery',()=>({createRecoveryAdapter:()=>({readCheckpoint:async()=>null})}));
afterEach(()=>{cleanup();onlineManager.setOnline(true);vi.restoreAllMocks();});
function mount(client:QueryClient, id='one') {
  const view=(id:string)=><QueryClientProvider client={client}><MemoryRouter><Workspace projectId={id}/></MemoryRouter></QueryClientProvider>;
  return {...render(view(id)),view};
}
it.each([false,true])('waits for project data while pending with no fetch (offline=%s)',async offline=>{
  onlineManager.setOnline(!offline);
  const client=new QueryClient({defaultOptions:{queries:{enabled:offline,retry:false}}});
  client.setQueryData(['document-envelope','one'],envelope);
  vi.spyOn(studioApi,'getProject').mockImplementation(()=>new Promise(()=>{}));
  vi.spyOn(studioApi,'getDocumentEnvelope').mockImplementation(()=>new Promise(()=>{}));
  mount(client);
  expect(client.getQueryState(['project','one'])).toMatchObject({status:'pending',fetchStatus:offline?'paused':'idle'});
  expect(screen.getByText('正在加载歌词…')).toBeVisible();
  expect(screen.queryByTestId('editor')).toBeNull();
  await act(async()=>{client.setQueryData(['project','one'],sampleProject);});
  await waitFor(()=>expect(screen.getByTestId('editor')).toHaveAttribute('data-source','sample-asset'));
});
it('pairs each project before its editor mounts after route parameter changes',async()=>{
  const client=new QueryClient({defaultOptions:{queries:{enabled:false,retry:false}}});
  client.setQueryData(['document-envelope','one'],envelope);
  client.setQueryData(['project','one'],sampleProject);
  client.setQueryData(['document-envelope','two'],{...envelope,source_asset_id:'old'});
  client.setQueryData(['project','two'],{...sampleProject,id:'two',asset:{...sampleProject.asset,id:'new'}});
  const getProject=vi.spyOn(studioApi,'getProject').mockImplementation(()=>new Promise(()=>{}));
  const getDocument=vi.spyOn(studioApi,'getDocumentEnvelope').mockImplementation(()=>new Promise(()=>{}));
  const {rerender,view}=mount(client);
  await waitFor(()=>expect(screen.getByTestId('editor')).toHaveAttribute('data-source','sample-asset'));
  rerender(view('two'));
  expect(screen.queryByTestId('editor')).toBeNull();
  expect(screen.getByText('音源正在改变，正在重新读取项目…')).toBeVisible();
  await waitFor(()=>expect(getProject).toHaveBeenCalledWith('two',expect.any(AbortSignal)));
  expect(getDocument).toHaveBeenCalledWith('two');
  await act(async()=>client.setQueryData(['document-envelope','two'],{...envelope,source_asset_id:'new'}));
  await waitFor(()=>expect(screen.getByTestId('editor')).toHaveAttribute('data-source','new'));
});
it('rechecks pairing when returning from a project that never finished pairing',async()=>{
  const client=new QueryClient({defaultOptions:{queries:{enabled:false,retry:false}}});
  client.setQueryData(['document-envelope','one'],envelope);
  client.setQueryData(['project','one'],sampleProject);
  client.setQueryData(['document-envelope','two'],{...envelope,source_asset_id:'old'});
  client.setQueryData(['project','two'],{...sampleProject,asset:{...sampleProject.asset,id:'new'}});
  vi.spyOn(studioApi,'getProject').mockImplementation(()=>new Promise(()=>{}));
  vi.spyOn(studioApi,'getDocumentEnvelope').mockImplementation(()=>new Promise(()=>{}));
  const {rerender,view}=mount(client);
  await waitFor(()=>expect(screen.getByTestId('editor')).toBeVisible());
  rerender(view('two'));
  expect(screen.queryByTestId('editor')).toBeNull();
  await act(async()=>client.setQueryData(['document-envelope','one'],{...envelope,source_asset_id:'replacement'}));
  rerender(view('one'));
  expect(screen.queryByTestId('editor')).toBeNull();
  expect(screen.getByText('音源正在改变，正在重新读取项目…')).toBeVisible();
});
