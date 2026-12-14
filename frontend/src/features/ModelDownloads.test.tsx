import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alignmentApi } from '../adapters/http/alignment';
import * as httpClient from '../adapters/http/client';
import { modelDownloadsApi, type ModelDownloadCatalog } from '../adapters/http/model-downloads';
import { pitchApi } from '../adapters/http/pitch';
import { ModelDownloadMonitor, ModelDownloads } from './ModelDownloads';
import { StudioSettings } from './editor/StudioSettings';

function makeDownloadCatalog(overrides: Partial<ModelDownloadCatalog> = {}): ModelDownloadCatalog {
  return {
    can_install: true,
    reason: null,
    default_package_ids: ['karatimer-romajiasr'],
    recommended_pitch_package_id: 'game-small',
    tasks: [],
    groups: [
      {
        id: 'alignment',
        editable: true,
        directory: '/models/alignment',
        target_directory: '/models/alignment',
        busy: false,
        packages: [
          {
            id: 'karatimer-romajiasr',
            name: 'Karatimer RomajiASR',
            category: 'alignment',
            directory: 'Karatimer-RomajiASR-v2.2.1',
            status: 'missing',
            version: '2.2.1',
            reason: null,
            size: 1048576,
            unpacked_size: 2097152,
            url: 'https://example.test/kara.zip',
            source: 'fixture',
            license: 'fixture',
          },
          {
            id: 'nextfire',
            name: 'NextFire',
            category: 'alignment',
            directory: 'NextFire',
            status: 'installed',
            version: '2.0',
            reason: null,
            size: 1048576,
            unpacked_size: 2097152,
            url: 'https://example.test/nextfire.zip',
            source: 'fixture',
            license: 'fixture',
          },
        ],
      },
    ],
    ...overrides,
  };
}

function renderWithQuery(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    ...render(<QueryClientProvider client={client}>{node}</QueryClientProvider>),
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ModelDownloads', () => {
  it('renders an indeterminate progressbar without max={0} or 0.0 MB / 0.0 MB when total_bytes is 0', () => {
    const catalog = makeDownloadCatalog({
      tasks: [
        {
          id: 'task-queued',
          package_id: 'karatimer-romajiasr',
          category: 'alignment',
          directory: '/models/alignment',
          status: 'queued',
          received_bytes: 0,
          total_bytes: 0,
          can_cancel: true,
          retryable: false,
          error: null,
        },
      ],
    });

    renderWithQuery(<ModelDownloads catalog={catalog} returnToModels={() => {}} />);

    const progress = screen.getByRole('progressbar', { name: 'Karatimer RomajiASR 下载进度' });
    expect(progress).not.toHaveAttribute('max');
    expect(progress).not.toHaveAttribute('value');
    expect(screen.getByText('排队中')).toBeInTheDocument();
    expect(screen.queryByText(/0\.0\s*MB\s*\/\s*0\.0\s*MB/)).toBeNull();
  });

  it('hides stale task error messages once a package is installed', () => {
    const catalog = makeDownloadCatalog({
      tasks: [
        {
          id: 'task-nextfire-failed',
          package_id: 'nextfire',
          category: 'alignment',
          directory: '/models/alignment',
          status: 'failed',
          received_bytes: 0,
          total_bytes: 1048576,
          can_cancel: false,
          retryable: true,
          error: { code: 'network_error', message: '旧的下载失败信息' },
        },
        {
          id: 'task-kara-failed',
          package_id: 'karatimer-romajiasr',
          category: 'alignment',
          directory: '/models/alignment',
          status: 'failed',
          received_bytes: 0,
          total_bytes: 1048576,
          can_cancel: false,
          retryable: true,
          error: { code: 'network_error', message: '当前失败需要重试' },
        },
      ],
    });

    renderWithQuery(<ModelDownloads catalog={catalog} returnToModels={() => {}} />);

    expect(screen.queryByText('旧的下载失败信息')).toBeNull();
    expect(screen.getByText('当前失败需要重试')).toBeInTheDocument();
  });

  it('hides directory path, copy button, and directory settings button when group is not editable', () => {
    const catalog = makeDownloadCatalog({
      can_install: false,
      reason: '此服务的模型目录由部署管理，请联系管理员或手动安装',
      groups: [
        {
          id: 'alignment',
          editable: false,
          directory: '',
          target_directory: '',
          busy: false,
          packages: makeDownloadCatalog().groups[0].packages,
        },
      ],
    });

    renderWithQuery(<ModelDownloads catalog={catalog} returnToModels={() => {}} />);

    expect(screen.getByText('模型总目录由服务端部署配置管理。')).toBeInTheDocument();
    expect(screen.queryByText('尚未配置目录')).toBeNull();
    expect(screen.queryByRole('button', { name: '复制目录路径' })).toBeNull();
    expect(screen.queryByRole('button', { name: '目录设置' })).toBeNull();
  });

  it('shows compact recommended badge, bundled missing status with tooltip, active byte progress, and error only on invalid or failed packages', () => {
    const base = makeDownloadCatalog();
    const catalog = makeDownloadCatalog({
      recommended_pitch_package_id: 'game-small',
      groups: [
        base.groups[0],
        {
          id: 'vocal',
          editable: true,
          directory: '/models/vocal',
          target_directory: '/models/vocal',
          busy: false,
          packages: [
            {
              id: 'demucs',
              name: 'Demucs',
              category: 'vocal',
              directory: 'demucs',
              status: 'missing',
              version: '4.0',
              reason: null,
              size: 0,
              unpacked_size: 0,
              bundled: true,
              source: 'fixture',
              license: 'fixture',
            },
            {
              id: 'bs-karaoke',
              name: 'BS Karaoke',
              category: 'vocal',
              directory: 'bs-karaoke',
              status: 'invalid',
              version: '1.0',
              reason: '缺少权重文件',
              size: 1048576,
              unpacked_size: 2097152,
              url: 'https://example.test/bs.zip',
              source: 'fixture',
              license: 'fixture',
            },
          ],
        },
        {
          id: 'pitch',
          editable: true,
          directory: '/models/pitch',
          target_directory: '/models/pitch',
          busy: false,
          packages: [
            {
              id: 'game-small',
              name: 'GAME 1.0 small',
              category: 'pitch',
              directory: 'GAME-1.0-small',
              status: 'missing',
              version: '1.0.0',
              reason: null,
              size: 1048576,
              unpacked_size: 2097152,
              url: 'https://example.test/game-small.zip',
              source: 'fixture',
              license: 'fixture',
            },
            {
              id: 'game-medium',
              name: 'GAME 1.0 medium',
              category: 'pitch',
              directory: 'GAME-1.0-medium',
              status: 'missing',
              version: '1.0.0',
              reason: '非错误状态不应显示原因',
              size: 2097152,
              unpacked_size: 4194304,
              url: 'https://example.test/game-medium.zip',
              source: 'fixture',
              license: 'fixture',
            },
          ],
        },
      ],
      tasks: [
        {
          id: 'task-kara-dl',
          package_id: 'karatimer-romajiasr',
          category: 'alignment',
          directory: '/models/alignment',
          status: 'downloading',
          received_bytes: 524288,
          total_bytes: 1048576,
          can_cancel: true,
          retryable: false,
          error: null,
        },
      ],
    });

    renderWithQuery(<ModelDownloads catalog={catalog} returnToModels={() => {}} />);

    const badge = screen.getByText('推荐');
    expect(badge).toHaveAttribute('title', '适合当前计算设备');
    expect(screen.queryByText('适合当前计算设备')).toBeNull();

    const bundledMissing = screen.getByText('随主包提供但缺失');
    expect(bundledMissing).toHaveAttribute('title', '请在模型与资源中恢复默认目录，或手动导入主包中的模型。');

    expect(screen.getByText(/0\.5\s*MB\s*\/\s*1\.0\s*MB/)).toBeInTheDocument();
    expect(screen.getByText('缺少权重文件')).toBeInTheDocument();
    expect(screen.queryByText('非错误状态不应显示原因')).toBeNull();
  });

  it('does not show checkingModels text on the downloads page when catalog fetch fails', async () => {
    vi.spyOn(modelDownloadsApi, 'catalog').mockRejectedValue(new Error('目录服务不可用'));

    renderWithQuery(<StudioSettings initial="downloads" close={() => {}} />);

    await waitFor(() => expect(screen.getByText('目录服务不可用')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.queryByText('正在检查模型能力')).toBeNull();
  });

  it('auto-refreshes alignment, vocal, and pitch model lists when a background download completes', async () => {
    let completed = false;
    vi.spyOn(modelDownloadsApi, 'catalog').mockImplementation(async () =>
      makeDownloadCatalog({
        tasks: [
          {
            id: 'task-1',
            package_id: 'karatimer-romajiasr',
            category: 'alignment',
            directory: '/models/alignment',
            status: completed ? 'completed' : 'downloading',
            received_bytes: completed ? 1048576 : 524288,
            total_bytes: 1048576,
            can_cancel: !completed,
            retryable: false,
            error: null,
          },
        ],
      }),
    );

    vi.spyOn(alignmentApi, 'models').mockImplementation(async () => ({
      directory: '/models/alignment',
      source: 'portable',
      editable: false,
      error: null,
      default_fusion_model_ids: [],
      items: completed
        ? [{ id: 'kara', name: 'Karatimer RomajiASR', type: 'karatimer-romajiasr', status: 'ready' }]
        : [],
    }));

    vi.spyOn(pitchApi, 'models').mockImplementation(async () => ({
      schema_version: 'studio-pitch-models-v1',
      directory: '/models/pitch',
      editable: false,
      recommended_model_id: 'GAME-1.0-small',
      device: { actual: 'cpu', preferred: 'auto', label: 'CPU' },
      items: [
        {
          id: 'GAME-1.0-small',
          name: 'GAME-1.0-small',
          type: 'game',
          size: 'small',
          license: 'CC-BY-NC-SA-4.0',
          release_url: 'https://example.test/game',
          download_bytes: 100,
          status: completed ? 'ready' : 'missing',
          languages: ['ja'],
        },
      ],
    }));

    const originalApiJson = httpClient.apiJson;
    vi.spyOn(httpClient, 'apiJson').mockImplementation(async (path, init) => {
      if (typeof path === 'string' && path.startsWith('/vocal-models')) {
        return {
          directory: '/models/vocal',
          source: 'portable',
          editable: false,
          error: null,
          default_fusion_model_ids: [],
          items: [
            {
              id: 'bs-karaoke',
              name: 'BS Karaoke',
              type: 'bs-karaoke',
              status: completed ? 'ready' : 'missing',
            },
          ],
        } as never;
      }
      if (typeof path === 'string' && path.startsWith('/dictionaries')) {
        return { directory: '/dicts', editable: false, items: [] } as never;
      }
      return originalApiJson(path, init);
    });

    renderWithQuery(
      <>
        <ModelDownloadMonitor />
        <StudioSettings initial="models" close={() => {}} />
      </>,
    );

    await waitFor(() => expect(screen.getByText('没有可用模型，请配置目录并刷新。')).toBeInTheDocument());
    expect(screen.getByRole('radio', { name: /BS Karaoke/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /GAME-1.0-small/ })).toBeDisabled();

    completed = true;

    await waitFor(
      () => {
        expect(screen.getByText('Karatimer RomajiASR')).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: /BS Karaoke/ })).toBeEnabled();
        expect(screen.getByRole('radio', { name: /GAME-1.0-small/ })).toBeEnabled();
      },
      { timeout: 3000 },
    );
  });
});
