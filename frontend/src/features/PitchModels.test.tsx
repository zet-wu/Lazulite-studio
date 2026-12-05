import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pitchApi } from '../adapters/http/pitch';
import {savePreference, preferences} from '../adapters/preferences';
import { PitchModels } from './PitchModels';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

function renderWithQuery(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('PitchModels', () => {
  it('keeps keyboard entry when the selected model disappears after a directory change', async () => {
    await savePreference('studio:pitch-model','medium');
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
          status: 'ready',
          languages: [],
        },
      ],
    });
    const directorySpy = vi.spyOn(pitchApi, 'directory').mockImplementation(async () => {
      const catalog=await pitchApi.models();
      return {...catalog,items:catalog.items.map(item=>item.size==='medium'?{...item,status:'missing' as const}:item)};
    });

    renderWithQuery(<PitchModels />);

    await waitFor(() => {
      expect(screen.getByText('GAME-1.0-small')).toBeInTheDocument();
    });
    const medium=screen.getByRole('radio',{name:/GAME-1.0-medium/});
    expect(medium).toHaveAttribute('tabindex','0');
    const input = screen.getByDisplayValue('/portable/pitch-models');
    fireEvent.change(input, { target: { value: '/opt/game-models' } });
    fireEvent.click(screen.getByRole('button', { name: '应用目录' }));

    await waitFor(() => {
      expect(directorySpy).toHaveBeenCalledWith('/opt/game-models');
    });
    expect(modelsSpy).toHaveBeenCalledTimes(2);
    await waitFor(()=>expect(medium).toBeDisabled());
    expect(medium).toHaveAttribute('tabindex','-1');
    const auto=screen.getByRole('radio',{name:/自动/});
    expect(auto).toHaveAttribute('tabindex','0');
    expect(preferences.getItem('studio:pitch-model')).toBe('medium');
    fireEvent.keyDown(auto,{key:'ArrowRight'});
    const small=screen.getByRole('radio',{name:/GAME-1.0-small/});
    expect(small).toHaveFocus();
    expect(small).toHaveAttribute('aria-checked','true');
    expect(preferences.getItem('studio:pitch-model')).toBe('GAME-1.0-small');

    fireEvent.click(screen.getByRole('button', { name: '恢复默认目录' }));
    await waitFor(() => {
      expect(directorySpy).toHaveBeenCalledWith(null);
    });
  });
});
