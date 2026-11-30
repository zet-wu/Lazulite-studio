import {cleanup, render, screen} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import {afterEach, expect, it, vi} from 'vitest';
import App from '../src/app/App';
import {ProjectList} from '../src/features/ProjectList';

const queries=vi.hoisted(()=>({useQuery:vi.fn(),session:{} as object}));
vi.mock('@tanstack/react-query',async importOriginal=>({...await importOriginal<typeof import('@tanstack/react-query')>(),useQuery:(options:{queryKey:string[]})=>queries.useQuery(options)}));
vi.mock('../src/features/editor/EditorMenu',()=>({EditorMenu:()=>null}));
vi.mock('../src/features/Workspace',()=>({Workspace:()=>null}));
vi.mock('../src/features/CreateProject',()=>({CreateProject:()=>null}));
const pending={isPending:true,isLoading:false,isFetching:false,status:'pending',fetchStatus:'idle',data:undefined};
afterEach(()=>{cleanup();vi.clearAllMocks();history.replaceState(null,'','/');});
it('keeps the session gate closed for pending idle and does not load preferences',()=>{
  queries.useQuery.mockReturnValue(pending);
  history.replaceState(null,'','/projects');render(<App/>);
  expect(screen.getByText('正在检查会话…')).toBeVisible();
  expect(queries.useQuery.mock.calls.every(([options])=>options.queryKey[0]==='session')).toBe(true);
  expect(screen.queryByText('正在读取偏好…')).toBeNull();
});
it('does not enter protected content without session data',()=>{
  queries.useQuery.mockImplementation(({queryKey})=>queryKey[0]==='session'?{isPending:false,data:undefined}:{isPending:false,isSuccess:true});
  history.replaceState(null,'','/projects');render(<App/>);
  expect(screen.getByText('服务暂时不可用')).toBeVisible();
  expect(queries.useQuery.mock.calls.every(([options])=>options.queryKey[0]==='session')).toBe(true);
});
it('keeps pending idle project lists in loading state instead of showing empty projects',()=>{
  queries.useQuery.mockReturnValue(pending);
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><ProjectList/></MemoryRouter></QueryClientProvider>);
  expect(screen.getByText('正在加载项目…')).toBeVisible();
  expect(screen.queryByText('暂无项目')).toBeNull();
});
