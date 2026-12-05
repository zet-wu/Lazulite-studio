import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../adapters/http/client';
import { pitchApi } from '../adapters/http/pitch';
import { PitchTrack as PitchTrackView } from './PitchTrack';
import { usePitchTrack } from './usePitchTrack';

function PitchTrack(props: Omit<React.ComponentProps<typeof PitchTrackView>, 'track'>) {
  const track = usePitchTrack(props.projectId, props.assetId, props.vocalResultId);
  return <PitchTrackView {...props} track={track} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithQuery(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  return {
    ...view,
    client,
    rerender: (next: React.ReactElement) =>
      view.rerender(<QueryClientProvider client={client}>{next}</QueryClientProvider>),
  };
}

const readyCatalog = {
  schema_version: 'studio-pitch-models-v1' as const,
  directory: '/portable/pitch-models',
  editable: true,
  recommended_model_id: 'GAME-1.0-small' as const,
  device: { actual: 'cpu', preferred: 'cpu', label: 'CPU' },
  items: [
    {
      id: 'GAME-1.0-small' as const,
      name: 'GAME-1.0-small',
      type: 'game' as const,
      size: 'small' as const,
      license: 'CC-BY-NC-SA-4.0' as const,
      release_url: 'https://github.com/openvpi/GAME/releases/tag/v1.0.0',
      download_bytes: 46886125,
      status: 'ready' as const,
      languages: ['ja' as const, 'en' as const],
    },
  ],
};

describe('PitchTrack', () => {
  it('shows distinct states for missing audio, missing vocal, missing model, and empty notes', async () => {
    vi.spyOn(pitchApi, 'models').mockResolvedValue({
      ...readyCatalog,
      items: [{ ...readyCatalog.items[0], status: 'missing', languages: [], reason: '缺少模型文件' }],
    });
    vi.spyOn(pitchApi, 'getTrack').mockRejectedValue(
      new ApiError(404, { code: 'pitch_not_available', message: 'not available', request_id: '', retryable: false }),
    );
    const { rerender } = renderWithQuery(
      <PitchTrack projectId="p1" assetId={null} vocalResultId={null} startMs={0} endMs={4000} />,
    );
    expect(screen.getByText(/上传音频后可使用/)).toBeInTheDocument();

    rerender(<PitchTrack projectId="p1" assetId="a1" vocalResultId={null} startMs={0} endMs={4000} />);
    expect(screen.getByText(/暂无可用人声结果/)).toBeInTheDocument();

    rerender(<PitchTrack projectId="p1" assetId="a1" vocalResultId="v1" startMs={0} endMs={4000} />);
    await waitFor(() => {
      expect(screen.getByText(/未检测到就绪的 GAME 模型/)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: '提取音符' })).toBeDisabled();
  });

  it('renders cached notes, reports hovered MIDI/ms, and handles cancel and CPU retry while preserving cached notes', async () => {
    vi.spyOn(pitchApi, 'models').mockResolvedValue(readyCatalog);
    vi.spyOn(pitchApi, 'getTrack').mockResolvedValue({
      schema_version: 'studio-pitch-v1',
      job_id: 'job-0',
      model_id: 'GAME-1.0-small',
      binding: { project_id: 'p1', asset_id: 'a1', vocal_result_id: 'v1' },
      frame_ms: 10,
      language: 'ja',
      notes: [{ onset_ms: 1000, offset_ms: 1500, pitch: 69.25 }],
      presence_ranges: [[100, 150]],
    });

    renderWithQuery(
      <PitchTrack
        projectId="p1"
        assetId="a1"
        vocalResultId="v1"
        vocalLabel="人声"
        startMs={0}
        endMs={4000}
      />,
    );

    const noteButton = await screen.findByRole('button', { name: /A4 \+25¢ \(69\.25\) · 1000–1500 ms/ });
    expect(noteButton).toBeInTheDocument();

    // Trigger re-analysis, then simulate failure with cpu_retry=true
    vi.spyOn(pitchApi, 'createJob').mockResolvedValue({
      id: 'job-1',
      kind: 'pitch',
      status: 'running',
      stage: 'pitch_transcribing',
    });
    vi.spyOn(pitchApi, 'getJob').mockResolvedValue({
      id: 'job-1',
      kind: 'pitch',
      status: 'failed',
      error: { code: 'device_failed', message: 'CUDA OOM', cpu_retry: true },
    });

    fireEvent.click(screen.getByRole('button', { name: '重新分析' }));
    await waitFor(() => {
      expect(screen.getByText(/正在提取音符与音高/)).toBeInTheDocument();
    });

    // Cached note remains rendered during/after failure
    expect(screen.getByRole('button', { name: /A4 \+25¢/ })).toBeInTheDocument();

    const retryCpuSpy = vi.spyOn(pitchApi, 'retryCpu').mockResolvedValue({
      id: 'job-2',
      kind: 'pitch',
      status: 'queued',
      stage: 'preparing',
    });
    const cancelSpy = vi.spyOn(pitchApi, 'cancel').mockResolvedValue({
      id: 'job-2',
      kind: 'pitch',
      status: 'cancelled',
      stage: null,
    });

    const cpuRetryBtn = await screen.findByRole('button', { name: '使用 CPU 重试' }, { timeout: 2500 });
    fireEvent.click(cpuRetryBtn);
    await waitFor(() => {
      expect(retryCpuSpy).toHaveBeenCalledWith('job-1');
    });

    fireEvent.click(screen.getByRole('button', { name: /取消/ }));
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith('job-2');
    });
    expect(screen.getByText(/音符分析已取消/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /A4 \+25¢/ })).toBeInTheDocument();
  });

  it('shows empty-notes message when track succeeds with zero notes', async () => {
    vi.spyOn(pitchApi, 'models').mockResolvedValue(readyCatalog);
    vi.spyOn(pitchApi, 'getTrack').mockResolvedValue({
      schema_version: 'studio-pitch-v1',
      job_id: 'job-empty',
      model_id: 'GAME-1.0-small',
      binding: { project_id: 'p1', asset_id: 'a1', vocal_result_id: 'v2' },
      frame_ms: 10,
      language: null,
      notes: [],
      presence_ranges: [],
    });

    renderWithQuery(
      <PitchTrack projectId="p1" assetId="a1" vocalResultId="v2" startMs={0} endMs={4000} />,
    );

    await waitFor(() => {
      expect(screen.getByText(/未检测到音符/)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: '重新分析' })).toBeInTheDocument();
  });
});
