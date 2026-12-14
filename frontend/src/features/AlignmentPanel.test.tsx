import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alignmentApi, type AlignmentCatalog } from '../adapters/http/alignment';
import { studioApi } from '../adapters/http/client';
import { jobsApi, type Job } from '../adapters/http/jobs';
import { savePreference } from '../adapters/preferences';
import { createLyricDocument } from '../domain/lyric-document';
import { createProjectDocument } from '../domain/project-document';
import { AlignmentPanel, type AlignmentControl } from './AlignmentPanel';
import { AudioReviewProvider, useAudioReview } from './AudioReviewContext';
import { FloatingTrayProvider } from './FloatingTray';

function makeCatalog(items: AlignmentCatalog['items']): AlignmentCatalog {
  return {
    directory: '/models',
    source: 'portable',
    editable: false,
    error: null,
    default_fusion_model_ids: items.filter((item) => item.status === 'ready' && item.id).map((item) => item.id!),
    items,
  };
}

const fullItems: AlignmentCatalog['items'] = [
  {
    id: 'mms',
    name: 'MMS_FA',
    directory_name: 'MMS_FA',
    type: 'torchaudio-mms-fa',
    status: 'ready',
    supports_smart_extend: true,
    recommended_smart_extend: true,
  },
  {
    id: 'kara',
    name: 'Karatimer RomajiASR',
    directory_name: 'Karatimer-RomajiASR',
    type: 'karatimer-romajiasr',
    status: 'ready',
    supports_smart_extend: false,
  },
  {
    id: 'nest',
    name: 'Karatimer NEST',
    directory_name: 'Karatimer-NEST',
    type: 'karatimer-nest',
    status: 'ready',
    supports_smart_extend: false,
  },
];

function renderAlignmentPanel(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const project = createProjectDocument(createLyricDocument('あ'));
  const control: AlignmentControl = {
    locked: false,
    lock: () => ({ source: project, release: () => {}, apply: () => {} }),
    save: vi.fn(async () => ({ revision: 'rev-1' })),
  };
  function Harness() {
    const ui = useAudioReview();
    return (
      <>
        <div ref={ui.setAlignmentHost} />
        <AlignmentPanel
          pid="p1"
          assetId="a1"
          durationMs={60_000}
          project={project}
          control={control}
          visible
          finishDraft={() => true}
        />
      </>
    );
  }
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <AudioReviewProvider>
          <FloatingTrayProvider>
            <Harness />
          </FloatingTrayProvider>
        </AudioReviewProvider>
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(studioApi, 'getCapabilities').mockResolvedValue({
    schema_version: 'studio-capabilities-v1',
    items: [{ id: 'job.alignment', enabled: true, reason: null }],
  });
  vi.spyOn(jobsApi, 'list').mockResolvedValue({
    schema_version: 'studio-job-list-v1',
    items: [],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('AlignmentPanel', () => {
  it('normalizes smart_extend to auto when switching to Karatimer and restores single-model preference when switching back', async () => {
    vi.spyOn(alignmentApi, 'models').mockResolvedValue(makeCatalog(fullItems));
    const previewSpy = vi.spyOn(alignmentApi, 'preview').mockResolvedValue({
      model_preview: 'snap',
      line_count: 1,
      skipped_count: 0,
      unknown_count: 0,
      hint_count: 0,
      emitting_count: 1,
    });
    const startSpy = vi.spyOn(alignmentApi, 'start').mockResolvedValue({
      schema_version: 'studio-job-v1',
      id: 'job-1',
      project_id: 'p1',
      kind: 'alignment',
      status: 'queued',
      stage: 'queued',
      acknowledged_state: null,
      request: {},
      result_available: false,
      error: null,
    } as Job);

    renderAlignmentPanel();

    const trigger = await screen.findByRole('button', { name: '自动对齐' });
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: '自动对齐' });
    const modelSelect = screen.getByRole('combobox', { name: '对齐模型' });
    fireEvent.change(modelSelect, { target: { value: 'mms' } });

    const smartExtend = screen.getByRole('combobox', { name: '智能延长结束时间' });
    fireEvent.change(smartExtend, { target: { value: 'off' } });
    await waitFor(() => expect(previewSpy.mock.calls.at(-1)?.[3].smart_extend).toBe('off'));

    // Single smart-extend model -> Karatimer: must send 'auto'.
    fireEvent.change(modelSelect, { target: { value: 'kara' } });
    await waitFor(() => {
      const last = previewSpy.mock.calls.at(-1);
      expect(last?.[2]).toBe('kara');
      expect(last?.[3].smart_extend).toBe('auto');
    });

    // Fusion -> Karatimer: still sends 'auto'.
    fireEvent.change(modelSelect, { target: { value: 'fusion' } });
    await waitFor(() => expect(previewSpy.mock.calls.at(-1)?.[2]).toBe('fusion'));
    fireEvent.change(modelSelect, { target: { value: 'kara' } });
    await waitFor(() => {
      const last = previewSpy.mock.calls.at(-1);
      expect(last?.[2]).toBe('kara');
      expect(last?.[3].smart_extend).toBe('auto');
    });

    // Karatimer -> smart-extend single model: restores 'off'.
    fireEvent.change(modelSelect, { target: { value: 'mms' } });
    await waitFor(() => {
      const last = previewSpy.mock.calls.at(-1);
      expect(last?.[2]).toBe('mms');
      expect(last?.[3].smart_extend).toBe('off');
    });
    expect(screen.getByRole('combobox', { name: '智能延长结束时间' })).toHaveValue('off');

    // Switch back to Karatimer and launch alignment job: must submit 'auto'.
    fireEvent.change(modelSelect, { target: { value: 'kara' } });
    await waitFor(() => expect(screen.getByRole('button', { name: '开始对齐' })).toBeEnabled());
    expect(dialog).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '开始对齐' }));
    await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));
    expect(startSpy.mock.calls[0]?.[2].smart_extend).toBe('auto');
  });

  it('normalizes initial smart_extend to auto when default model does not support smart extend', async () => {
    await savePreference('studio:alignment-model', JSON.stringify({ name: 'Karatimer-RomajiASR', type: 'karatimer-romajiasr' }));
    await savePreference('studio:alignment-defaults', JSON.stringify({ smart_extend: 'off' }));
    vi.spyOn(alignmentApi, 'models').mockResolvedValue(makeCatalog(fullItems));
    const previewSpy = vi.spyOn(alignmentApi, 'preview').mockResolvedValue({
      model_preview: 'snap',
      line_count: 1,
      skipped_count: 0,
      unknown_count: 0,
      hint_count: 0,
      emitting_count: 1,
    });

    renderAlignmentPanel();

    const trigger = await screen.findByRole('button', { name: '自动对齐' });
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.click(trigger);

    const modelSelect = await screen.findByRole('combobox', { name: '对齐模型' });
    expect(modelSelect).toHaveValue('kara');
    await waitFor(() => {
      const last = previewSpy.mock.calls.at(-1);
      expect(last?.[2]).toBe('kara');
      expect(last?.[3].smart_extend).toBe('auto');
    });

    fireEvent.change(modelSelect, { target: { value: 'mms' } });
    await waitFor(() => {
      const last = previewSpy.mock.calls.at(-1);
      expect(last?.[2]).toBe('mms');
      expect(last?.[3].smart_extend).toBe('off');
    });
  });

  it('keeps fusion selected with a disabled option when catalog refreshes below two ready models', async () => {
    let items = fullItems;
    const modelsSpy = vi.spyOn(alignmentApi, 'models').mockImplementation(async () => makeCatalog(items));
    vi.spyOn(alignmentApi, 'preview').mockResolvedValue({
      model_preview: 'snap',
      line_count: 1,
      skipped_count: 0,
      unknown_count: 0,
      hint_count: 0,
      emitting_count: 1,
    });

    const { client } = renderAlignmentPanel();

    const trigger = await screen.findByRole('button', { name: '自动对齐' });
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.click(trigger);

    const modelSelect = (await screen.findByRole('combobox', { name: '对齐模型' })) as HTMLSelectElement;
    fireEvent.change(modelSelect, { target: { value: 'fusion' } });
    expect(modelSelect.value).toBe('fusion');

    const callsBefore = modelsSpy.mock.calls.length;
    items = [fullItems[0]];
    await client.invalidateQueries({ queryKey: ['alignment-models'] });
    await waitFor(() => expect(modelsSpy.mock.calls.length).toBeGreaterThan(callsBefore));

    const fusionOption = (await screen.findByRole('option', { name: '多模型融合（日语）' })) as HTMLOptionElement;
    await waitFor(() => expect(fusionOption.disabled).toBe(true));
    expect(fusionOption.value).toBe('fusion');
    expect(modelSelect.value).toBe('fusion');
  });
});
