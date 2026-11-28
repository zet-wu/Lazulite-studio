import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {ProjectList} from './ProjectList';
import {FloatingTrayProvider} from './FloatingTray';
import {studioApi} from '../adapters/http/client';
vi.mock('../adapters/http/client',()=>({studioApi:{listProjects:vi.fn().mockResolvedValue({items:[]}),importProject:vi.fn().mockRejectedValue(new Error('文件不是有效的工程 ZIP 包'))}}));
afterEach(cleanup);
it('shows archive errors in a dismissible floating notice above an empty project list',async()=>{
 const view=render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter><FloatingTrayProvider><ProjectList/></FloatingTrayProvider></MemoryRouter></QueryClientProvider>);
 await screen.findByRole('button',{name:'导入项目'});
 const input=view.container.querySelector('input[accept=".lazp"]')!;
 fireEvent.change(input,{target:{files:[new File(['broken'],'broken.lazp')]}});
 const alert=await screen.findByRole('alert');expect(alert.closest('[data-floating-tray]')).not.toBeNull();expect(alert).toHaveTextContent('ZIP');
 expect(view.container.querySelector('main [role=alert]')).toBeNull();
 fireEvent.click(within(view.container.querySelector('[data-floating-tray]') as HTMLElement).getByRole('button',{name:'关闭提示'}));expect(screen.queryByRole('alert')).toBeNull();expect(studioApi.importProject).toHaveBeenCalledOnce();
 fireEvent.change(input,{target:{files:[new File(['broken'],'broken.lazp')]}});expect(await screen.findByRole('alert')).toBeVisible();
});
