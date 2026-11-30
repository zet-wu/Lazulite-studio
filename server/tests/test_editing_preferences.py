import pytest
from server.runtime_settings import RuntimeSettings


def test_background_defaults_are_independent_library_booleans(tmp_path):
    path=tmp_path/'settings.json';settings=RuntimeSettings(path)
    settings.patch({'studio:background-skip-alignment':'false','studio:background-skip-sync':'true'},0)
    reopened=RuntimeSettings(path);state=reopened.read()
    assert state['values']['studio:background-skip-alignment']=='false'
    assert state['values']['studio:background-skip-sync']=='true'
    with pytest.raises(ValueError):reopened.patch({'studio:background-skip-sync':'yes'},state['revision'])
    assert reopened.read()==state


def test_sync_style_and_audio_defaults_persist_and_reject_invalid_options(tmp_path):
    import json
    settings=RuntimeSettings(tmp_path/'settings.json')
    for style in ('sug','amll'):
        settings.patch({'studio:sync-style':style,'studio:alignment-defaults':json.dumps({'audio_source':'original','crop_vocals':False})},settings.read()['revision'])
        saved=RuntimeSettings(settings.path).read()
        assert saved['values']['studio:sync-style']==style
        assert json.loads(saved['values']['studio:alignment-defaults'])=={'audio_source':'original','crop_vocals':False}
    for changes in [{'studio:sync-style':'invalid'},{'studio:alignment-defaults':'{"audio_source":"invalid"}'},{'studio:alignment-defaults':'{"crop_vocals":1}'}]:
        with pytest.raises(ValueError):settings.patch(changes,settings.read()['revision'])


def test_quick_split_api_validation_is_atomic_and_persistent(tmp_path):
    import json
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from server.runtime_settings import settings_router

    settings = RuntimeSettings(tmp_path / 'settings.json')
    app = FastAPI()
    app.include_router(settings_router(settings, auth=lambda: None, write=lambda: None))
    defaults = dict(splitCjk=True, japaneseMora=False, western='syllable', language='en-us',
                    punctuation='merge', whitespace='next', punctuationWeight=0.2,
                    ignore=['New York'], rules=[{'source': 'hello', 'parts': ['hel', 'lo']}])
    with TestClient(app) as client:
        def save(value):
            etag = client.get('/settings').headers['etag']
            return client.patch('/settings', headers={'If-Match': etag}, json={'changes': {
                'studio:background-skip-sync': 'false', 'studio:quick-split': value,
            }})

        assert save(json.dumps(defaults)).status_code == 200
        state = settings.read()
        assert json.loads(RuntimeSettings(settings.path).read()['values']['studio:quick-split']) == defaults
        invalid = [[], {'unknown': True}, {'splitCjk': 1}, {'japaneseMora': 'false'},
                   {'western': 'letter'}, {'language': []}, {'punctuation': 'drop'}, {'whitespace': 'drop'},
                   {'punctuationWeight': -1}, {'punctuationWeight': True}, {'punctuationWeight': float('nan')},
                   {'ignore': 'hello'}, {'ignore': [1]}, {'rules': {}}, {'rules': [None]},
                   {'rules': [{'source': 'hello', 'parts': ['hel', 1]}]},
                   {'rules': [{'source': 'hello', 'parts': ['x', 'y']}]}]
        for value in [json.dumps(v) for v in invalid] + ['invalid']:
            response = save(value)
            assert response.status_code == 422, value
            assert isinstance(response.json()['detail'], str)
            assert settings.read() == state
        assert save(None).status_code == 200
        assert 'studio:quick-split' not in RuntimeSettings(settings.path).read()['values']
