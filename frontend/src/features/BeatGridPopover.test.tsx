import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beatGridApi } from '../adapters/http/beat-grid';
import { BeatGridPopover } from './BeatGridPopover';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('BeatGridPopover', () => {
  it('applies fractional BPM, signed offset, subdivision, and clears cleanly without mutating on cancel', () => {
    const onApply = vi.fn();
    const { rerender } = render(
      <BeatGridPopover
        projectId="p1"
        assetId="a1"
        getPlayheadMs={() => 197.5}
        onApply={onApply}
      />,
    );

    const capsule = screen.getByRole('button', { name: /节拍/ });
    fireEvent.click(capsule);

    const bpmInput = screen.getByLabelText('BPM');
    fireEvent.change(bpmInput, { target: { value: '142.01' } });
    fireEvent.click(screen.getByRole('button', { name: '设为播放头' }));
    fireEvent.click(screen.getByRole('radio', { name: '1/16' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onApply).not.toHaveBeenCalled();

    fireEvent.click(capsule);
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '142.01' } });
    fireEvent.change(screen.getByLabelText('相位偏移'), { target: { value: '-24.5' } });
    fireEvent.click(screen.getByRole('radio', { name: '1/16' }));
    fireEvent.click(screen.getByRole('button', { name: '应用' }));

    expect(onApply).toHaveBeenCalledWith({
      bpm: 142.01,
      gridOffsetMs: -24.5,
      subdivision: '1/16',
    });

    rerender(
      <BeatGridPopover
        projectId="p1"
        assetId="a1"
        beatGrid={{ bpm: 142.01, gridOffsetMs: -24.5, subdivision: '1/16' }}
        getPlayheadMs={() => 0}
        onApply={onApply}
      />,
    );
    const activeCapsule = screen.getByRole('button', { name: /142\.01 BPM · 1\/16 · -24\.5ms/ });
    fireEvent.click(activeCapsule);
    fireEvent.click(screen.getByRole('button', { name: '清除' }));
    expect(onApply).toHaveBeenLastCalledWith(null);
  });

  it('shows auto-estimate candidates and drifting notice, and fits phase using saved revision', async () => {
    vi.spyOn(beatGridApi, 'estimate').mockResolvedValue({
      schema_version: 'studio-beat-estimate-v1',
      asset_id: 'a1',
      candidates: [
        { bpm: 128.5, strength: 0.91, grid_offset_ms: 82.4, half_bpm: 64.25, double_bpm: 257 },
      ],
      stability: { status: 'drifting', windows: [] },
    });
    const fitSpy = vi.spyOn(beatGridApi, 'fit').mockResolvedValue({
      schema_version: 'studio-beat-fit-v1',
      asset_id: 'a1',
      revision: 'rev-2',
      bpm: 128.5,
      onset_count: 12,
      phase: { grid_offset_ms: 112.3, strength: 0.88 },
    });
    const onPrepareFit = vi.fn().mockResolvedValue('rev-2');
    const onApply = vi.fn();

    render(
      <BeatGridPopover
        projectId="p1"
        assetId="a1"
        getPlayheadMs={() => 0}
        onApply={onApply}
        onPrepareFit={onPrepareFit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /节拍/ }));
    fireEvent.click(screen.getByRole('button', { name: '自动 BPM' }));

    await waitFor(() => {
      expect(screen.getByText(/曲速存在漂移/)).toBeInTheDocument();
    });
    expect((screen.getByLabelText('BPM') as HTMLInputElement).value).toBe('128.5');
    expect((screen.getByLabelText('相位偏移') as HTMLInputElement).value).toBe('82.4');

    fireEvent.click(screen.getByRole('button', { name: '按起唱拟合' }));
    await waitFor(() => {
      expect(fitSpy).toHaveBeenCalledWith('p1', 'rev-2', 128.5, expect.any(AbortSignal));
    });
    expect(onPrepareFit).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('相位偏移') as HTMLInputElement).value).toBe('112.3');
  });

  it('closes and aborts in-flight estimate when source asset changes', async () => {
    let aborted = false;
    vi.spyOn(beatGridApi, 'estimate').mockImplementation(
      (_projectId, _assetId, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );

    const { rerender } = render(
      <BeatGridPopover projectId="p1" assetId="a1" getPlayheadMs={() => 0} onApply={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /节拍/ }));
    fireEvent.click(screen.getByRole('button', { name: '自动 BPM' }));

    rerender(
      <BeatGridPopover projectId="p1" assetId="a2" getPlayheadMs={() => 0} onApply={vi.fn()} />,
    );

    expect(aborted).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('discards a late fit after editing and supports arrow navigation', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof beatGridApi.fit>>) => void;
    const fit = vi.spyOn(beatGridApi, 'fit').mockImplementation(() => new Promise(done => { resolve = done; }));
    render(<BeatGridPopover projectId="p1" assetId="a1" getPlayheadMs={() => 0} onApply={vi.fn()} onPrepareFit={async () => 'rev'} />);
    fireEvent.click(screen.getByRole('button', { name: /节拍/ }));
    fireEvent.click(screen.getByRole('button', { name: '按起唱拟合' }));
    await waitFor(() => expect(fit).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('相位偏移'), { target: { value: '99' } });
    resolve({ schema_version: 'studio-beat-fit-v1', asset_id: 'a1', revision: 'rev', bpm: 120, onset_count: 10, phase: { grid_offset_ms: 4, strength: .9 } });
    await waitFor(() => expect(screen.getByLabelText('相位偏移')).toHaveValue(99));
    const quarter = screen.getByRole('radio', { name: '1/4' });
    fireEvent.keyDown(quarter, { key: 'ArrowRight' });
    expect(screen.getByRole('radio', { name: '1/8' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '1/8' })).toHaveFocus();
  });

});
