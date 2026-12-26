import {cleanup,render,screen,waitFor,fireEvent} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PackagingPanel} from './PackagingPanel';
import {createProjectDocument} from '../domain/project-document';
import {createLine,createWord} from '../domain/lyric-document';
import {outputId} from '../domain/karaoke';
import {prepareSug} from '../adapters/sug';
import {prepareNicokara} from '../adapters/nicokara';
import {issueLocation} from './output-messages';
import * as downloadModule from '../shared/download';

afterEach(()=>{cleanup();vi.restoreAllMocks();});

it('uses a neutral zero-line state, validates a blank line, and keeps explicit karaoke export blocked',async()=>{
 const project=createProjectDocument();project.lyrics.lines=[];
 const props={project,document:project.lyrics,locateIssue:vi.fn()};
 const view=render(<PackagingPanel {...props}/>);
 await screen.findByText('暂无歌词可校验');
 expect(screen.queryByText('所有格式通过')).toBeNull();
 for(const result of [prepareSug(project,'empty'),prepareNicokara(project,'empty')]) {
  expect(result.files).toHaveLength(0);
  expect(result.issues).toContainEqual(expect.objectContaining({code:'output-configuration',karaokeSettings:true}));
  expect(issueLocation(result.issues[0])).toBe('卡拉 OK 输出设置');
 }
 const next={...project,karaoke:{...project.karaoke,outputs:[]},lyrics:{...project.lyrics,lines:[createLine('')]}};
 view.rerender(<PackagingPanel {...props} project={next} document={next.lyrics}/>);
 await waitFor(()=>expect(screen.queryByText('暂无歌词可校验')).toBeNull());
 fireEvent.change(screen.getByLabelText('校验格式筛选'),{target:{value:'all'}});
 await waitFor(()=>expect(screen.getAllByText(/输出配置/).length).toBeGreaterThan(0));
 view.rerender(<PackagingPanel {...props}/>);
 await screen.findByText('暂无歌词可校验');
 expect(view.container.querySelector('#validation-panel-lyrics')!.textContent).not.toMatch(/输出配置/);
});

it('downloads SUG directly as a single .sug file without multi-file summary while keeping NicoKara as zip',()=>{
 const downloadSpy=vi.spyOn(downloadModule,'downloadBlob').mockImplementation(()=>{});
 const project=createProjectDocument();
 const line=project.lyrics.lines[0];
 line.words=[{...createWord('歌'),beginMs:1000,endMs:2000}];
 line.beginMs=1000;line.endMs=2000;
 project.lyrics.translationTracks=[{id:'tr',language:'zh-Hans',purpose:'subtitle',contents:[{id:'c1',lineId:line.id,kind:'plain',text:'song'}]}];
 project.karaoke.outputs=[outputId('main'),outputId('main','translation','tr')];
 const props={project,document:project.lyrics,title:'测试曲',projectId:'proj-42',applyProject:vi.fn(),locateIssue:vi.fn()};

 const view=render(<PackagingPanel {...props} downloadFormat="sug"/>);
 expect(screen.queryByText(/将导出 \d+ 个文件/)).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'导出 SUG'}));
 expect(downloadSpy).toHaveBeenCalledTimes(1);
 const [payload,filename,mime]=downloadSpy.mock.calls[0];
 expect(filename).toBe('测试曲.sug');
 expect(mime).toBe('application/json;charset=utf-8');
 const parsed=JSON.parse(String(payload));
 expect(parsed.version).toBe('0.4.0');
 expect(parsed.id).toBe('proj-42');
 expect(parsed.tracks).toHaveLength(2);

 downloadSpy.mockClear();
 view.rerender(<PackagingPanel {...props} downloadFormat="nicokara"/>);
 expect(screen.getByText('将导出 2 个文件')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'导出 NicoKara'}));
 expect(downloadSpy).toHaveBeenCalledTimes(1);
 expect(downloadSpy.mock.calls[0][1]).toBe('测试曲-nicokara.zip');
 expect(downloadSpy.mock.calls[0][2]).toBe('application/zip');
});
