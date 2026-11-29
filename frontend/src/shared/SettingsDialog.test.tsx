import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SettingsDialog, SettingsPanel } from './SettingsDialog';
import { useNotice } from './MessageBar';

afterEach(() => cleanup());

it('renders top feedback slot between header and body, supports dismissible and non-dismissible items, and returns focus inside dialog', () => {
  function Harness() {
    const [notice, publish] = useNotice();
    return (
      <SettingsDialog
        title="测试弹窗"
        close={() => undefined}
        feedback={[
          { id: 'blocking', text: '源数据已变更', dismissible: false },
          notice,
        ]}
        actions={<button data-role="primary">确认</button>}
      >
        <input data-initial-focus aria-label="偏移" />
        <button data-role="secondary" onClick={() => publish('计算失败')}>触发错误</button>
      </SettingsDialog>
    );
  }
  render(<Harness />);
  const dialog = screen.getByRole('dialog', { name: '测试弹窗' });
  const input = screen.getByRole('textbox', { name: '偏移' });
  expect(input).toHaveFocus();

  const feedback = dialog.querySelector('[data-dialog-feedback]')!;
  const body = dialog.querySelector('[data-dialog-body]')!;
  expect(feedback).not.toBeNull();
  expect(feedback.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText('源数据已变更')).toBeVisible();
  expect(screen.queryByRole('button', { name: '关闭提示' })).toBeNull();

  const trigger = screen.getByRole('button', { name: '触发错误' });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByText('计算失败')).toBeVisible();

  const dismiss = screen.getByRole('button', { name: '关闭提示' });
  dismiss.focus();
  fireEvent.click(dismiss);
  expect(screen.queryByText('计算失败')).toBeNull();
  expect(trigger).toHaveFocus();
});

it('blocks backdrop click, Escape, and header close button when closeDisabled is true', () => {
  const close = vi.fn();
  render(
    <SettingsDialog title="创建中" closeDisabled close={close}>
      <input data-initial-focus aria-label="名称" />
    </SettingsDialog>
  );
  const dialog = screen.getByRole('dialog', { name: '创建中' });
  const closeButton = screen.getByRole('button', { name: '关闭创建中' });
  expect(closeButton).toBeDisabled();
  fireEvent.click(closeButton);
  fireEvent.keyDown(dialog, { key: 'Escape' });
  fireEvent.mouseDown(dialog.parentElement!);
  expect(close).not.toHaveBeenCalled();
});

it('renders feedback slot in embedded SettingsPanel', () => {
  const dismiss = vi.fn();
  render(
    <SettingsPanel embedded title="模型" close={() => undefined} feedback={{ text: '加载失败', onDismiss: dismiss }}>
      <p>正文</p>
    </SettingsPanel>
  );
  expect(screen.getByRole('alert')).toHaveTextContent('加载失败');
  fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
  expect(dismiss).toHaveBeenCalledTimes(1);
});

it('returns focus inside dialog when dismissing feedback containing an action link or when body inputs are disabled', () => {
  function ActionLinkHarness({ disableBody = false }: { disableBody?: boolean }) {
    const [error, setError] = useState('登录状态已失效');
    return (
      <SettingsDialog
        title="新建项目"
        close={() => undefined}
        feedback={[
          { id: 'keep', text: '附加提示', dismissible: false },
          error && {
            id: 'auth',
            text: error,
            onDismiss: () => setError(''),
            actions: <a href="/login">重新登录</a>,
          },
        ]}
        actions={<button data-role="secondary">取消</button>}
      >
        <input data-initial-focus aria-label="项目名称" disabled={disableBody} />
      </SettingsDialog>
    );
  }

  const view = render(<ActionLinkHarness />);
  const dialog = screen.getByRole('dialog', { name: '新建项目' });
  const dismiss = screen.getByRole('button', { name: '关闭提示' });
  dismiss.focus();
  fireEvent.click(dismiss);
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(screen.getByRole('textbox', { name: '项目名称' })).toHaveFocus();

  view.unmount();
  render(<ActionLinkHarness disableBody />);
  const lockedDialog = screen.getByRole('dialog', { name: '新建项目' });
  const lockedDismiss = screen.getByRole('button', { name: '关闭提示' });
  lockedDismiss.focus();
  fireEvent.click(lockedDismiss);
  expect(lockedDialog.contains(document.activeElement)).toBe(true);
  expect(screen.getByRole('button', { name: '取消' })).toHaveFocus();
});
