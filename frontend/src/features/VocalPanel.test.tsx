import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { vocalApi } from '../adapters/http/client';
import { jobsApi, type Job } from '../adapters/http/jobs';
import { scopedSessionKey } from '../adapters/preferences';
import { createLyricDocument } from '../domain/lyric-document';
import { createProjectDocument, type ProjectCommand } from '../domain/project-document';
import { AudioReviewProvider } from './AudioReviewContext';
import { FloatingTrayProvider } from './FloatingTray';
import { VocalPanel } from './VocalPanel';

function makeVocalJob(overrides: Partial<Job> = {}): Job {
  return {
    schema_version: 'studio-job-v1',
    id: 'job-vocal-panel-1',
    project_id: 'p1',
    kind: 'vocal',
    status: 'succeeded',
    stage: 'done',
    acknowledged_state: null,
    request: { asset_id: 'a1' },
    result_available: true,
    error: null,
    ...overrides,
  };
}

beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

describe('VocalPanel', () => {
  it('waits for document save before acknowledging applied vocal result and retries after save failure', async () => {
    const initial = createProjectDocument(createLyricDocument(''));
    sessionStorage.setItem(
      scopedSessionKey('studio-vocal-intent-v1:p1'),
      JSON.stringify({ id: 'job-vocal-panel-1', baseline: JSON.stringify(initial.acoustics) }),
    );

    vi.spyOn(jobsApi, 'list').mockResolvedValue({ schema_version: 'studio-job-list-v1', items: [makeVocalJob()] });
    vi.spyOn(vocalApi, 'jobResult').mockResolvedValue({ kind: 'vocal', analysis_id: 'voc-1' });
    vi.spyOn(vocalApi, 'list').mockResolvedValue({
      items: [
        {
          id: 'voc-1',
          project_id: 'p1',
          source_asset_id: 'a1',
          audio_state: 'current',
          source_kind: 'separated',
          status: 'ready',
          segments: [{ id: 's1', beginMs: 100, endMs: 2000, confidence: 0.9 }],
        },
      ],
    } as never);
    const ackSpy = vi.spyOn(jobsApi, 'acknowledge').mockResolvedValue(makeVocalJob({ acknowledged_state: 'applied' }));
    const save = vi.fn().mockRejectedValueOnce(Object.assign(new Error('保存冲突'),{status:412})).mockResolvedValueOnce({ revision: 'r2' });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Harness() {
      const [project, setProject] = useState(initial);
      const apply = (cmd: ProjectCommand) => {
        if (cmd.type === 'acoustics') setProject((prev) => ({ ...prev, acoustics: cmd.acoustics }));
      };
      return (
        <QueryClientProvider client={client}>
          <AudioReviewProvider>
            <FloatingTrayProvider>
              <VocalPanel activeMenuId={null} onMenuChange={()=>undefined}
                projectId="p1"
                project={project}
                sourceAssetId="a1"
                apply={apply}
                save={save}
                durationMs={10000}
                visible={true}
              />
            </FloatingTrayProvider>
          </AudioReviewProvider>
        </QueryClientProvider>
      );
    }

    render(<Harness />);

    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
    });
    expect(ackSpy).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(scopedSessionKey('studio-vocal-intent-v1:p1'))).toBeTruthy();

    const retryBtn = await screen.findByRole('button', { name: '重试人声处理' });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(ackSpy).toHaveBeenCalledWith('job-vocal-panel-1', 'applied');
    });
    await waitFor(() => {
      expect(sessionStorage.getItem(scopedSessionKey('studio-vocal-intent-v1:p1'))).toBeNull();
    });
  });
});

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
function adoptionHarness(initial=createProjectDocument(),save=vi.fn().mockResolvedValue({revision:'saved'})) {
 sessionStorage.setItem(scopedSessionKey('studio-vocal-intent-v1:p1'),JSON.stringify({id:'cascade',baseline:JSON.stringify(initial.acoustics)}));
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}}),applied=vi.fn();
 let current=initial;
 function Harness(){const [project,setProject]=useState(initial);current=project;
  return <QueryClientProvider client={client}><AudioReviewProvider><FloatingTrayProvider><VocalPanel activeMenuId={null} onMenuChange={()=>undefined} projectId="p1" project={project} sourceAssetId="a1" durationMs={10000} visible apply={command=>{if(command.type==='acoustics'){applied(command);setProject({...project,acoustics:command.acoustics});}}} save={save}/></FloatingTrayProvider></AudioReviewProvider></QueryClientProvider>;
 }
 render(<Harness/>);return {client,applied,save,project:()=>current};
}

it.each(['cascade','cached-lead'])('waits for task details and every ready result, then saves both before acknowledgement: %s',async leadId=>{
 const detail=deferred<Awaited<ReturnType<typeof vocalApi.jobResult>>>(),saving=deferred<{revision:string}>();
 const initial=createProjectDocument();if(leadId==='cached-lead'){initial.acoustics.analysisId=leadId;initial.acoustics.segments=[{id:'manual',beginMs:100,endMs:200}];}
 const lead={id:leadId,status:'ready',source_asset_id:'a1',segments:[]},backing={id:'bg',status:'ready',source_asset_id:'a1',segments:[{id:'s',beginMs:300,endMs:600}]};
 vi.spyOn(jobsApi,'list').mockResolvedValue({schema_version:'studio-job-list-v1',items:[makeVocalJob({id:'cascade'})]});
 vi.spyOn(vocalApi,'jobResult').mockReturnValue(detail.promise);
 vi.spyOn(vocalApi,'list').mockResolvedValue({items:[lead]} as never);
 const ack=vi.spyOn(jobsApi,'acknowledge').mockResolvedValue(makeVocalJob());
 const save=vi.fn(()=>saving.promise),h=adoptionHarness(initial,save);
 await waitFor(()=>expect(vocalApi.jobResult).toHaveBeenCalled());
 expect(h.applied).not.toHaveBeenCalled();expect(ack).not.toHaveBeenCalled();
 await act(async()=>detail.resolve({kind:'vocal',analysis_id:leadId,backing_analysis_id:'bg'}));
 expect(h.applied).not.toHaveBeenCalled();
 await act(async()=>h.client.setQueryData(['vocals','p1'],{items:[lead,backing]}));
 await waitFor(()=>expect(save).toHaveBeenCalledTimes(1));
 expect(h.applied).toHaveBeenCalledTimes(1);expect(h.project().acoustics).toMatchObject({analysisId:leadId,backingAnalysisId:'bg',backingSegments:backing.segments});
 if(leadId==='cached-lead')expect(h.project().acoustics.segments).toBe(initial.acoustics.segments);
 expect(ack).not.toHaveBeenCalled();
 await act(async()=>saving.resolve({revision:'saved'}));
 await waitFor(()=>expect(ack).toHaveBeenCalledWith('cascade','applied'));
});

it('retains intent on failed details and adopts a single uploaded backing only after retry',async()=>{
 const initial=createProjectDocument();initial.acoustics.analysisId='lead';initial.acoustics.segments=[{id:'keep',beginMs:0,endMs:200}];
 vi.spyOn(jobsApi,'list').mockResolvedValue({schema_version:'studio-job-list-v1',items:[makeVocalJob({id:'cascade'})]});
 vi.spyOn(vocalApi,'jobResult').mockRejectedValueOnce(new Error('details unavailable')).mockResolvedValue({kind:'vocal',analysis_id:null,backing_analysis_id:'uploaded-bg'});
 vi.spyOn(vocalApi,'list').mockResolvedValue({items:[{id:'uploaded-bg',source_asset_id:'a1',status:'ready',segments:[{id:'bg',beginMs:300,endMs:600}]}]} as never);
 const ack=vi.spyOn(jobsApi,'acknowledge').mockResolvedValue(makeVocalJob()),h=adoptionHarness(initial);
 await screen.findByRole('alert');expect(h.applied).not.toHaveBeenCalled();expect(ack).not.toHaveBeenCalled();
 expect(sessionStorage.getItem(scopedSessionKey('studio-vocal-intent-v1:p1'))).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'重试读取人声任务和结果'}));
 await waitFor(()=>expect(ack).toHaveBeenCalledWith('cascade','applied'));
 expect(h.project().acoustics.analysisId).toBe('lead');expect(h.project().acoustics.segments).toBe(initial.acoustics.segments);expect(h.project().acoustics.backingAnalysisId).toBe('uploaded-bg');
});
