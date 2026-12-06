import io
import wave

import numpy as np
from fastapi.testclient import TestClient

from server.app import create_app
from server.auth import Settings
from server.db import Database
from server.revisions import INITIAL_TTML, RevisionStore
from server.tests.media_fixture import add_media_project


def test_spatial_views_and_metrics_share_bound_source_window(tmp_path):
    path = tmp_path / 'stereo.wav'
    sr = 16000
    t = np.arange(2 * sr) / sr
    frame = np.asarray([np.sin(2 * np.pi * 600 * t) * 16000, np.zeros_like(t)], dtype='<i2').T
    with wave.open(str(path), 'wb') as wav:
        wav.setparams((2, 2, sr, 0, 'NONE', 'not compressed'))
        wav.writeframes(frame.tobytes())
    db = Database(tmp_path / 'studio.sqlite3')
    add_media_project(tmp_path, db, RevisionStore(db, tmp_path / 'projects'), 'p', path, INITIAL_TTML)
    query = dict(start_ms=250, end_ms=1250, source_asset_id='p')
    with TestClient(create_app(tmp_path, Settings(None, True))) as client:
        for view in ('mix', 'mid', 'side', 'left', 'right'):
            response = client.get('/api/v1/projects/p/audio-excerpt', params={**query, 'channel_view': view})
            assert response.status_code == 200, response.text
            assert response.headers['x-channel-view'] == view
            with wave.open(io.BytesIO(response.content)) as wav:
                assert (wav.getnchannels(), wav.getframerate(), wav.getnframes()) == (1, 16000, 16000)
                signal = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2')
                if view in ('mid', 'right'):
                    assert np.abs(signal).max() <= 1
                else:
                    assert np.abs(signal).max() > 1000
        result = client.get('/api/v1/projects/p/spatial-acoustics', params=query)
        assert result.status_code == 200, result.text
        metrics = result.json()
        assert metrics['asset_id'] == 'p' and metrics['actual_range_ms'] == [250, 1250]
        assert metrics['stft_mid_bypassed'] is False
        assert metrics['left_right_balance'] == -1 and metrics['center_ratio'] == 0
        assert client.get('/api/v1/projects/p/spatial-acoustics', params={**query, 'source_asset_id': 'old'}).status_code == 409
        assert client.get('/api/v1/projects/p/spatial-acoustics', params={**query, 'end_ms': 40000}).status_code == 422
