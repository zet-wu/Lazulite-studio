import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pitchApi } from '../adapters/http/pitch';
import * as preferencesModule from '../adapters/preferences';
import { PitchModels } from './PitchModels';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithQuery(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('PitchModels', () => {
  it('displays CC BY-NC-SA 4.0 license, release link, recommended model, and updates directory via preferences', async () => {
    const modelsSpy = vi.spyOn(pitchApi, 'models').mockResolvedValue({
      schema_version: 'studio-pitch-models-v1',
      directory: '/portable/pitch-models',
      editable: true,
      recommended_model_id: 'GAME-1.0-medium',
      device: { actual: 'cuda', preferred: 'auto', label: 'CUDA' },
      items: [
        {
          id: 'GAME-1.0-small',
          name: 'GAME-1.0-small',
          type: 'game',
          size: 'small',
          license: 'CC-BY-NC-SA-4.0',
          release_url: 'https://github.com/openvpi/GAME/releases/tag/v1.0.0',
          download_bytes: 46886125,
          status: 'ready',
          languages: ['ja', 'en'],
        },
        {
          id: 'GAME-1.0-medium',
          name: 'GAME-1.0-medium',
          type: 'game',
          size: 'medium',
          license: 'CC-BY-NC-SA-4.0',
          release_url: 'https://github.com/openvpi/GAME/releases/tag/v1.0.0',
          download_bytes: 184550485,
          status: 'missing',
          languages: [],
          reason: '缺少模型文件：model.pt',
        },
      ],
    });
    const saveSpy = vi.spyOn(preferencesModule, 'savePreference').mockResolvedValue();

    renderWithQuery(<PitchModels />);

    await waitFor(() => {
      expect(screen.getByText('GAME-1.0-small')).toBeInTheDocument();
    });
    expect(screen.getByText(/CC BY-NC-SA 4\.0/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '官方权重发布页' })).toHaveAttribute(
      'href',
      'https://github.com/openvpi/GAME/releases/tag/v1.0.0',
    );
    expect(screen.getByText(/当前设备推荐/)).toBeInTheDocument();

    const input = screen.getByDisplayValue('/portable/pitch-models');
    fireEvent.change(input, { target: { value: '/opt/game-models' } });
    fireEvent.click(screen.getByRole('button', { name: '应用目录' }));

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith('pitch.models_dir', '/opt/game-models');
    });
    expect(modelsSpy).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '恢复默认目录' }));
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith('pitch.models_dir', null);
    });
  });
});
