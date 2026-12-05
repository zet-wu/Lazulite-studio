import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {FloatingTrayProvider} from './FloatingTray';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {VocalUpload} from './VocalUpload';
import {studioApi,uploadMusic,vocalApi} from '../adapters/http/client';
vi.mock('./usePitchModels',()=>({usePitchModels:()=>({model:undefined})}));
vi.mock('../adapters/http/client',()=>({studioApi:{discardUpload:vi.fn().mockResolvedValue({})},uploadMusic:vi.fn(),vocalApi:{offset:vi.fn()}}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
function mount(duration=120000){
 vi.mocked(uploadMusic).mockResolvedValue({id:'upload',duration_ms:duration} as never);
 const submit=vi.fn().mockResolvedValue(true);
 const view=render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><FloatingTrayProvider><VocalUpload projectId="p" sourceAssetId="source" durationMs={120000} available={{vocal:false,backing:false}} disabled={false} submit={submit}/></FloatingTrayProvider></QueryClientProvider>);
 fireEvent.change(view.container.querySelector('input[type=file]')!,{target:{files:[new File(['audio'],'external.wav')]}});
 return {submit,view};
}
it.each([120000,118763])('always opens offset dialog for duration %s, applies zero and releases staging',async duration=>{
 const {submit}=mount(duration);const field=await screen.findByRole('spinbutton');expect(field).toHaveValue(0);expect(vocalApi.offset).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'应用'}));await waitFor(()=>expect(submit).toHaveBeenCalledWith('upload',0,'vocal',false));await waitFor(()=>expect(studioApi.discardUpload).toHaveBeenCalledWith('upload'));
});
it('keeps manual input when an estimate arrives late or cannot determine a uniform offset',async()=>{
 let finish!:(value:{offset_ms:number|null})=>void;vi.mocked(vocalApi.offset).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
 mount();const field=await screen.findByRole('spinbutton');fireEvent.click(screen.getByRole('button',{name:'自动计算偏移'}));fireEvent.change(field,{target:{value:'-3451'}});
 await act(async()=>finish({offset_ms:1237}));expect(field).toHaveValue(-3451);
 fireEvent.click(screen.getByRole('button',{name:'自动计算偏移'}));await act(async()=>finish({offset_ms:null}));expect(field).toHaveValue(-3451);
 const dialog=screen.getByRole('dialog');
 expect(within(dialog).getByRole('alert')).toHaveTextContent('无法确定统一偏移，请手动调整');
 expect(screen.queryByRole('region',{name:'通知与后台任务'})).toBeNull();
 fireEvent.click(within(dialog).getByRole('button',{name:'关闭提示'}));
 expect(within(dialog).queryByRole('alert')).toBeNull();
 fireEvent.keyDown(dialog,{key:'Escape'});expect(screen.queryByRole('dialog')).toBeNull();
});
it('routes dialog calculation/apply errors to top feedback bar and closed-dialog upload/discard errors to FloatingTray',async()=>{
 vi.mocked(vocalApi.offset).mockRejectedValueOnce(new Error('计算接口异常'));
 const {submit}=mount();
 const dialog=await screen.findByRole('dialog');
 fireEvent.click(within(dialog).getByRole('button',{name:'自动计算偏移'}));
 expect(await within(dialog).findByRole('alert')).toHaveTextContent('计算接口异常');
 fireEvent.change(within(dialog).getByRole('spinbutton'),{target:{value:'120'}});
 expect(within(dialog).queryByRole('alert')).toBeNull();

 submit.mockRejectedValueOnce(new Error('应用保存失败'));
 fireEvent.click(within(dialog).getByRole('button',{name:'应用'}));
 expect(await within(dialog).findByRole('alert')).toHaveTextContent('应用保存失败');

 vi.mocked(studioApi.discardUpload).mockRejectedValueOnce(new Error('清理临时文件失败'));
 fireEvent.click(within(dialog).getByRole('button',{name:'取消'}));
 expect(screen.queryByRole('dialog')).toBeNull();
 expect(await screen.findByRole('alert')).toHaveTextContent('清理临时文件失败');
});
