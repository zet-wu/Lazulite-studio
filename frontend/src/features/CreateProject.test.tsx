import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CreateProject } from './CreateProject';
import { ApiError, studioApi } from '../adapters/http/client';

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
