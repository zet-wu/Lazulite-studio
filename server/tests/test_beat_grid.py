import io
import wave

import numpy as np
import pytest

from server.beat_grid import estimate_beats, fit_phase
from server.tests.test_project_resources import HEADERS, binding, client_for, upload


def clicks(tempos):
    peaks = np.zeros(3000 * len(tempos))
    for index, bpm in enumerate(tempos):
        times = np.arange(197.5, 30000, 60000 / bpm) + 30000 * index
        peaks[(times / 10).astype(int)] = .9
    return peaks


def test_precision_phase_and_sliding_drift():
    peaks = clicks([142.01])
    result = estimate_beats(-peaks, peaks, 10)
    first = result['candidates'][0]
    assert first['bpm'] == pytest.approx(142.01, abs=.03)
    assert first['grid_offset_ms'] == pytest.approx(197.5, abs=4)
    assert first['half_bpm'] == pytest.approx(71.005, abs=.02)
    assert first['double_bpm'] == pytest.approx(284.02, abs=.06)
    assert result['stability']['status'] == 'stable'

    peaks = clicks([105, 120])
    assert estimate_beats(-peaks, peaks, 10)['stability']['status'] == 'drifting'
    assert estimate_beats(np.zeros(500), np.zeros(500), 10)['candidates'] == []
    assert fit_phase(142.01, [100, 250]) is None


def test_audio_estimate_and_saved_grid_share_the_source_axis(tmp_path):
    samples = np.repeat(clicks([142.01]) * 24000, 80).astype('<i2')
    output = io.BytesIO()
    with wave.open(output, 'wb') as wav:
        wav.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        wav.writeframes(samples.tobytes())

    with client_for(tmp_path) as client:
        asset = client.post('/api/v1/uploads', files={'file': ('clicks.wav', output.getvalue(), 'audio/wav')}, headers=HEADERS).json()['id']
        pid = client.post('/api/v1/projects', json={'name': 'Click test', 'upload_id': asset}, headers=HEADERS).json()['id']
        base = '/api/v1/projects/' + pid
        estimate = client.get(base + '/beat-grid/estimate', params={'asset_id': asset})
        assert estimate.status_code == 200, estimate.text
        assert estimate.json()['asset_id'] == asset
        assert estimate.json()['candidates'][0]['bpm'] == pytest.approx(142.01, abs=.03)
        assert client.get(base + '/beat-grid/estimate', params={'asset_id': 'stale'}).status_code == 409
        original = client.get(base + '/document').json()
        assert 'beatGrid' not in original['document']
        document = original['document']
        document['beatGrid'] = {'bpm': 142.01, 'gridOffsetMs': -222.35, 'subdivision': '1/16'}
        document['lyrics']['draftTtml'] = ('<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
            ''.join(f'<p begin="{t - 40}ms" end="{t + 250}ms"><span begin="40ms" end="240ms">唱</span></p>'
                    for t in [198, 620, 1043, 1465, 1888]) + '</div></body></tt>')
        saved = client.put(base + '/document', json=original, headers={**HEADERS, 'if-match': original['revision']})
        assert saved.status_code == 200, saved.text
        current = client.get(base + '/document').json()
        assert current['document']['beatGrid'] == document['beatGrid']
        assert client.get(base + '/beat-grid/fit', params={'revision': original['revision'], 'bpm': 142.01}).status_code == 412
        fit = client.get(base + '/beat-grid/fit', params={'revision': current['revision'], 'bpm': 142.01})
        assert fit.status_code == 200, fit.text
        assert fit.json()['phase']['grid_offset_ms'] == pytest.approx(198, abs=1)
        assert fit.json()['onset_count'] == 5
        assert client.get(base + '/document').json() == current

        invalid_grid = {**current['document']['beatGrid'], 'subdivision': '1/32'}
        invalid = {**current, 'document': {**current['document'], 'beatGrid': invalid_grid}}
        assert client.put(base + '/document', json=invalid, headers={**HEADERS, 'if-match': current['revision']}).status_code == 422

        new = upload(client)
        assert client.post(base + '/music', json=binding(client, pid, new), headers=HEADERS).status_code == 200
        replaced = client.get(base + '/document').json()['document']
        assert 'beatGrid' not in replaced and replaced['lyrics'] == current['document']['lyrics']
