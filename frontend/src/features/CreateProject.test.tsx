import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CreateProject } from './CreateProject';
import { FloatingTrayProvider } from './FloatingTray';
import { ApiError, studioApi, uploadMusic } from '../adapters/http/client';

vi.mock('../adapters/http/client', () => {
  class MockApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  return {
    ApiError: MockApiError,
    studioApi: {
      createProject: vi.fn(),
      discardUpload: vi.fn().mockResolvedValue({}),
    },
    uploadMusic: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('uses SettingsDialog, focuses project name, shows top feedback with login link on 401, and blocks close while creating', async () => {
  const onCreated = vi.fn();
  render(<CreateProject onCreated={onCreated} />);

  fireEvent.click(screen.getByRole('button', { name: '新建项目' }));
  const dialog = screen.getByRole('dialog', { name: '新建项目' });
  const nameInput = within(dialog).getByRole('textbox', { name: '项目名称' });
  expect(nameInput).toHaveFocus();

  // Submitting empty name displays error in top feedback bar
  fireEvent.submit(nameInput.closest('form')!);
  expect(within(dialog).getByRole('alert')).toHaveTextContent('项目名称');
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭提示' }));
  expect(within(dialog).queryByRole('alert')).toBeNull();

  // 401 error displays session expired message + login link in top feedback bar
  vi.mocked(studioApi.createProject).mockRejectedValueOnce(new ApiError(401, { code: 'unauthorized', message: 'Unauthorized', request_id: 'r1', retryable: false }));
  fireEvent.change(nameInput, { target: { value: 'Test Song' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '创建项目' }));
  expect(await within(dialog).findByRole('alert')).toBeVisible();
  expect(within(dialog).getByRole('link', { name: '重新登录' })).toHaveAttribute('href', '/login');
  const dismiss401 = within(dialog).getByRole('button', { name: '关闭提示' });
  dismiss401.focus();
  fireEvent.click(dismiss401);
  expect(dialog.contains(document.activeElement)).toBe(true);

  // While creating, Escape and close button cannot close the dialog
  let resolveCreate!: (project: { id: string }) => void;
  vi.mocked(studioApi.createProject).mockImplementationOnce(() => new Promise(resolve => { resolveCreate = resolve as never; }));
  fireEvent.click(within(dialog).getByRole('button', { name: '创建项目' }));
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '关闭新建项目' })).toBeDisabled());
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.getByRole('dialog', { name: '新建项目' })).toBeVisible();

  await act(async () => resolveCreate({ id: 'p-1' }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith('p-1'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('routes post-cancel discardUpload failure to FloatingTray without polluting a reopened dialog', async () => {
  let rejectDiscard!: (reason: Error) => void;
  vi.mocked(uploadMusic).mockResolvedValueOnce({ id: 'asset-1' } as never);
  vi.mocked(studioApi.createProject).mockRejectedValueOnce(new Error('创建失败'));
  vi.mocked(studioApi.discardUpload).mockImplementationOnce(() => new Promise((_, reject) => { rejectDiscard = reject; }));

  render(<FloatingTrayProvider><CreateProject onCreated={vi.fn()} /></FloatingTrayProvider>);
  fireEvent.click(screen.getByRole('button', { name: '新建项目' }));
  const dialog = screen.getByRole('dialog', { name: '新建项目' });
  const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(fileInput, { target: { files: [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })] } });
  fireEvent.click(within(dialog).getByRole('button', { name: '上传并创建' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('创建失败');

  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog')).toBeNull();

  // Reopen a fresh dialog before the previous async discard fails
  fireEvent.click(screen.getByRole('button', { name: '新建项目' }));
  const reopened = screen.getByRole('dialog', { name: '新建项目' });

  await act(async () => rejectDiscard(new Error('清理临时音频失败')));
  expect(within(reopened).queryByRole('alert')).toBeNull();
  const tray = await screen.findByRole('complementary', { name: '消息与处理队列' });
  expect(within(tray).getByRole('alert')).toHaveTextContent('清理临时音频失败');
});
