import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { DeviceSettings } from './DeviceSettings';
const mock = vi.hoisted(() => ({ session: vi.fn(), save: vi.fn() }));
vi.mock('../adapters/http/client', () => ({ studioApi: { getSession: mock.session }, requestHeaders: () => ({}) }));
vi.mock('../adapters/preferences', async importOriginal => {const actual=await importOriginal<typeof import('../adapters/preferences')>();return {...actual,savePreference:mock.save.mockImplementation(actual.savePreference)};});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
function show(target: string, mode = 'local') {
  mock.session.mockResolvedValue({ mode });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ target }) }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DeviceSettings /></QueryClientProvider>);
}
it('shows CPU-only controls and remote service configuration', async () => {
  show('windows-x64-cpu');
  expect(await screen.findByRole('switch', {name:'启用 GPU 加速'})).toBeDisabled();
  expect(screen.getByRole('switch')).not.toBeChecked();
  cleanup(); show('', 'remote');
  expect(await screen.findByText('计算设备由服务配置。')).toBeVisible();
  expect(screen.queryByRole('combobox')).toBeNull();
});
it.each(['windows-x64-cuda', 'macos-arm64'])('saves shared preference and retains the value after failure: %s', async target => {
  show(target);
  const vocal = await screen.findByRole('switch', {name:'启用 GPU 加速'});
  mock.save.mockRejectedValueOnce(new Error('偏好发生冲突'));
  fireEvent.click(vocal);
  expect(await screen.findByRole('alert')).toHaveTextContent('偏好发生冲突');
  expect(vocal).toBeChecked();
  fireEvent.click(vocal);
  await waitFor(() => expect(vocal).not.toBeChecked());
  expect(mock.save).toHaveBeenLastCalledWith('device.compute', 'cpu');
  expect(screen.getAllByRole('switch')).toHaveLength(1);
});
