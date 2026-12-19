import xml.etree.ElementTree as ET
from pathlib import Path
from copy import deepcopy
import pytest
from fastapi.testclient import TestClient
from server.app import create_app
from server.auth import Settings
from server.project_document import initial_project
from server.amll_compatibility import validate_amll
from server.tests.test_documents import setup_project
XML=(Path(__file__).parents[2]/'tests/fixtures/ttml/amll-rich.ttml').read_text()

def project():
    value=initial_project(XML)
    value['amll'].update(noMultipleBackgrounds=False,noWordAgents=False)
    value['lineOrder']=['bg2','main','bg1','next']
    return value

@pytest.mark.parametrize('rule',['simplified','noMultipleBackgrounds','noChorus','noWordAgents','noIndependentBackground'])
def test_each_enabled_rule_rejects_current_conflicts(rule):
    value=project();value['amll'][rule]=True
    with pytest.raises(ValueError):validate_amll(value, ET.fromstring(value['lyrics']['draftTtml']))

def test_real_service_preserves_settings_order_words_and_both_background_attachments(tmp_path):
    setup_project(tmp_path)
    with TestClient(create_app(tmp_path,Settings(None, True)),base_url='https://studio') as client:
        before=client.get('/api/v1/projects/p/document').json()
        body={**{key:before[key] for key in ('schema_version','project_id','revision')},'document':project()}
        response=client.put('/api/v1/projects/p/document',json=body,headers={'origin':'http://studio','if-match':before['revision']})
        assert response.status_code==200,response.text
        opened=client.get('/api/v1/projects/p/document').json()
        assert opened['document']['lineOrder']==['bg2','main','bg1','next']
        xml=opened['document']['lyrics']['draftTtml']
        assert all(text in xml for text in ['first translation','second translation','first roman','second roman','b a','expletive'])
        invalid=deepcopy(opened);invalid['document']['amll']['noWordAgents']=True
        response=client.put('/api/v1/projects/p/document',json={key:invalid[key] for key in ('schema_version','project_id','revision','document')},headers={'origin':'http://studio','if-match':opened['revision']})
        assert response.status_code==422,response.text
        assert client.get('/api/v1/projects/p/document').json()==opened

def test_order_and_stable_anonymous_sides_validate():
    value=project();value['lineOrder']=['missing']
    with pytest.raises(ValueError):validate_amll(value, ET.fromstring(value['lyrics']['draftTtml']))
    value=initial_project('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><head><metadata><ttm:agent xml:id="v2" type="person"/></metadata></head><body><p xml:id="main" ttm:agent="v2">text</p></body></tt>')
    value['amll'].update(simplified=True,noChorus=True,noIndependentBackground=True,noStandaloneBackground=True)
    validate_amll(value, ET.fromstring(value['lyrics']['draftTtml']))


def test_standalone_background_validation_projection_and_karaoke():
    from server.alignment_projection import build_alignment_projection, alignment_envelope
    from server.publish import validate_output_ttml, serialize_output_ttml
    standalone_ttml = (
        '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" '
        'xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:studio="urn:lazulite:studio:draft">'
        '<head><metadata><ttm:agent xml:id="v1" type="person"/></metadata></head>'
        '<body><div>'
        '<p xml:id="L1" itunes:key="L1" begin="00:01.000" end="00:04.000" ttm:agent="v1">'
        '<span ttm:role="x-bg" xml:id="L1-bg" begin="00:01.000" end="00:04.000">'
        '<span studio:id="w1" begin="00:01.000" end="00:04.000">(あー)</span>'
        '</span></p>'
        '<p xml:id="L2" itunes:key="L2" begin="00:05.000" end="00:07.000" ttm:agent="v1">'
        '<span studio:id="w2" begin="00:05.000" end="00:07.000">歌</span>'
        '</p></div></body></tt>'
    )
    snap = initial_project(standalone_ttml)
    assert snap['karaoke']['lineGroups'] == {'L1': 'background', 'L2': 'main'}
    root = validate_output_ttml(standalone_ttml, xml=True)
    validate_amll(snap, root)
    output_bytes = serialize_output_ttml(snap)
    assert b'xml:id="L1-bg"' in output_bytes and b'ttm:agent="v1"' in output_bytes
    assert b'begin="00:01.000"' in output_bytes and b'end="00:04.000"' in output_bytes

    strict = deepcopy(snap)
    strict['amll']['noStandaloneBackground'] = True
    with pytest.raises(ValueError, match='noStandaloneBackground'):
        validate_amll(strict, root)

    main_proj = build_alignment_projection(snap, line_role='main')
    assert [line['line_id'] for line in main_proj['request']['lines']] == ['L2']
    bg_proj = build_alignment_projection(snap, line_role='background')
    assert [line['line_id'] for line in bg_proj['request']['lines']] == ['L1']
    assert bg_proj['request']['lines'][0]['text'] == 'あー'
    assert alignment_envelope(snap, ['w1'], ['L1']) == (1000, 4000)
