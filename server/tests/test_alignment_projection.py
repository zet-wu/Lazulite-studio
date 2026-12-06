from server.alignment_projection import project_alignment
from server.project_document import initial_project


def fixture():
    return initial_project('''<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><p xml:id="main" begin="0"><span studio:id="mixed">𠮷がlove12</span><span studio:id="word" tts:ruby="container"><span tts:ruby="base">love</span><span tts:ruby="textContainer"><span studio:id="r1" tts:ruby="text">ら</span><span studio:id="r2" tts:ruby="text">bad</span><span studio:id="r3" tts:ruby="text">ぶ</span></span></span><span studio:id="space"> ！</span><span ttm:role="x-bg" studio:id="bg"><span studio:id="bgword">(アー)</span></span></p></body></tt>''')


def test_projection_preserves_unknown_ids_unicode_ruby_and_display_order():
    snapshot = fixture(); snapshot['lineOrder'] = ['bg', 'main']
    result = project_alignment(snapshot, True)
    bg, main = result['request']['lines']
    assert [bg['line_id'], main['line_id']] == ['bg', 'main']
    assert bg['text'] == 'アー'
    assert main['text'] == '𠮷がlove12love ！'
    assert [u['reading_language'] for u in main['units']] == ['unknown', 'ja', 'unknown', 'ja', 'unknown', 'ja']
    assert main['units'][1]['reading_range'] == (1, 3)
    assert main['units'][1]['reading'] == 'が'
    assert main['units'][2]['reading'] == 'love12'
    assert main['units'][-3]['source_range'] == main['units'][-1]['source_range'] == (9, 13)
    assert main['start_hint'] == {'time': 0.0, 'source': 'unknown', 'route': None}
    assert result['summary']['unknown_count'] == 1
    assert all(m['object_id'] != 'space' for m in result['mapping'])
    assert project_alignment(snapshot)['request']['lines'][1]['start_hint'] is None


def test_skipping_filters_after_order_without_propagating_or_hints():
    snapshot=fixture(); snapshot['lineOrder']=['bg','main']; snapshot['editing']['skippedAlignmentLineIds']=['main']
    result=project_alignment(snapshot, True)
    assert [l['line_id'] for l in result['request']['lines']] == ['bg']
    assert result['summary']['hint_count'] == 0
    snapshot['editing']['skippedAlignmentLineIds']=['bg','main']
    assert project_alignment(snapshot)['summary']['emitting_count'] == 0


def test_multiple_background_order_and_english_ruby_are_independent():
    snapshot = fixture()
    snapshot['lyrics']['draftTtml'] = snapshot['lyrics']['draftTtml'].replace('</p>', '<span ttm:role="x-bg" studio:id="bg2" begin="1"><span studio:id="bgword2">(R)</span></span></p>')
    snapshot['lineOrder'] = ['bg2', 'main', 'bg']
    result = project_alignment(snapshot, True)
    assert [line['line_id'] for line in result['request']['lines']] == ['bg2', 'main', 'bg']
    assert result['request']['lines'][0]['units'][0]['reading_language'] == 'unknown'
    assert result['request']['lines'][0]['units'][0]['reading'] == 'R'
    rubies = [unit for line in result['request']['lines'] for unit in line['units'] if unit['reading_source'] == 'ruby']
    assert [unit['reading'] for unit in rubies] == ['ら', 'bad', 'ぶ']
    snapshot['editing']['skippedAlignmentLineIds'] = ['bg2']
    result = project_alignment(snapshot, True)
    assert [line['line_id'] for line in result['request']['lines']] == ['main', 'bg']
    assert result['summary']['hint_count'] == 1


def test_complete_scope_includes_omitted_symbols_empty_body_and_ruby():
 snapshot=initial_project('''<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft" xmlns:tts="http://www.w3.org/ns/ttml#styling"><body><p xml:id="l"><span studio:id="sym">♪！</span><span studio:id="empty"></span><span studio:id="mixed">あ！</span><span studio:id="ruby" tts:ruby="container"><span tts:ruby="base">愛</span><span tts:ruby="textContainer"><span studio:id="r1" tts:ruby="text">あ</span><span studio:id="r2" tts:ruby="text">！</span></span></span></p></body></tt>''')
 result=project_alignment(snapshot)
 scope={s['object_id']:s for s in result['scope']}
 assert set(scope)=={'sym','empty','mixed','r1','r2'}
 assert all(scope[k]['target_ids']==[] for k in ('empty','r2'))
 assert len(scope['mixed']['target_ids'])==1 and len(scope['r1']['target_ids'])==1
 assert result['summary']['emitting_count']==2
 assert scope['sym']['target_ids']  # Unknown symbols remain traceable.
 assert [m['unit_id'] for m in result['mapping']]==[u['unit_id'] for l in result['request']['lines'] for u in l['units']]


def test_ruby_precedence_options_and_original_objects():
 import copy
 snapshot=fixture();before=copy.deepcopy(snapshot)
 normal=project_alignment(snapshot)
 toned=project_alignment(snapshot,strip_tone_digits=True)
 assert snapshot==before
 assert any(u['reading']=='love12' and u['model_text']=='love' for u in toned['summary']['inputs'])
 assert any(u['reading']=='bad' and u['model_text']=='bad' for u in normal['summary']['inputs'])
 raw=project_alignment(snapshot,normalize_input=False)
 assert raw['summary']['unknown_count']>normal['summary']['unknown_count']
 snapshot['lyrics']['draftTtml']=snapshot['lyrics']['draftTtml'].replace('>bad<','>ñ<')
 failed=project_alignment(snapshot,normalize_input=False)
 assert 'r2' in failed['summary']['unknown_objects']
 assert not any(u['reading']=='love' for u in failed['summary']['inputs'])


def test_particles_use_whole_line_codepoints_and_preserve_ruby():
 import copy
 from server.reading import SudachiReadingProposer
 analyzer=SudachiReadingProposer()
 text='😀わたしははなへ こんにちは'
 ranges=analyzer.particles([{'id':'l','text':text}])
 assert [(r['start'],r['reading']) for r in ranges]==[(4,'わ'),(7,'え')]
 def snapshot(split):
  spans=''.join(f'<span studio:id="w{i}">{part}</span>' for i,part in enumerate(split))
  return initial_project(f'<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft"><body><p xml:id="l">{spans}</p></body></tt>')
 for parts in [[text],list(text),['😀わたしは','はなへ',' こんにちは']]:
  source=snapshot(parts);before=copy.deepcopy(source)
  result=project_alignment(source,convert_particles=True,particle_analyzer=analyzer)
  reading=''.join(u['reading'] for u in result['request']['lines'][0]['units'])
  assert reading.replace(' ','')=='😀わたしわはなえこんにちは'
  assert source==before
  assert result['request']['lines'][0]['text']==text
  raw=project_alignment(source,convert_particles=True,normalize_input=False,particle_analyzer=analyzer)
  assert ''.join(u['reading'] for u in raw['request']['lines'][0]['units']).replace(' ','')==text.replace(' ','')
 source=snapshot(['わたし','は','はな','へ'])
 source['lyrics']['draftTtml']=source['lyrics']['draftTtml'].replace('<span studio:id="w1">は</span>', '<span studio:id="w1" xmlns:tts="http://www.w3.org/ns/ttml#styling" tts:ruby="container"><span tts:ruby="base">は</span><span tts:ruby="textContainer"><span studio:id="r" tts:ruby="text">は</span></span></span>')
 result=project_alignment(source,convert_particles=True,particle_analyzer=analyzer)
 assert next(u for u in result['summary']['inputs'] if u['object_id']=='r')['reading']=='は'


def test_local_projection_overrides_skip_flags_and_only_projects_selected_leaves():
    from server.alignment_projection import alignment_envelope
    import pytest
    snapshot=fixture();snapshot['editing']['skippedAlignmentLineIds']=['main']
    snapshot['lyrics']['draftTtml']=snapshot['lyrics']['draftTtml'].replace('studio:id="r1"','studio:id="r1" begin="0.2" end="0.4"').replace('studio:id="r3"','studio:id="r3" begin="0.8" end="0.6"')
    result=project_alignment(snapshot,scope_ids=['r1','r3'])
    assert [line['line_id'] for line in result['request']['lines']]==['main']
    assert [item['object_id'] for item in result['scope']]==['r1','r3']
    assert result['summary']['skipped_count']==0
    assert alignment_envelope(snapshot,['r1','r3'])==(200,800)
    for ids in [[],['r1','r1'],['r1','missing']]:
        with pytest.raises(ValueError):project_alignment(snapshot,scope_ids=ids)
    with pytest.raises(ValueError,match='时间包络'):alignment_envelope(snapshot,['mixed','space'])


def test_local_envelope_includes_related_rows_words_and_leaves_without_padding():
    from server.alignment_projection import alignment_envelope
    import pytest
    snapshot = fixture()
    snapshot['lyrics']['draftTtml'] = snapshot['lyrics']['draftTtml'].replace('begin="0"', 'begin="0.1" end="2"').replace('studio:id="word"', 'studio:id="word" begin="0.05" end="2.2"')
    assert alignment_envelope(snapshot, ['r1', 'r3'], ['main']) == (50, 2200)
    assert alignment_envelope(snapshot, ['r1', 'r3'], ['word']) == (50, 2200)
    for invalid in [['bg'], ['bgword'], ['missing'], ['r1'], [], [1]]:
        with pytest.raises(ValueError): alignment_envelope(snapshot, ['r1', 'r3'], invalid)
    with pytest.raises(ValueError): alignment_envelope(snapshot, [], ['main'])
    snapshot['lyrics']['draftTtml'] = snapshot['lyrics']['draftTtml'].replace('begin="0.05" end="2.2"', 'begin="0.05" end="2.2" studio:null="begin end"')
    assert alignment_envelope(snapshot, ['r1', 'r3'], ['main']) == (100, 2000)


def test_role_filter_is_read_only_and_keeps_skip_flags():
    from copy import deepcopy
    import pytest
    snapshot = fixture()
    before = deepcopy(snapshot)
    assert [line['line_id'] for line in project_alignment(snapshot, line_role='main')['request']['lines']] == ['main']
    assert [line['line_id'] for line in project_alignment(snapshot, line_role='background')['request']['lines']] == ['bg']
    assert snapshot == before
    snapshot['editing']['skippedAlignmentLineIds'] = ['bg']
    assert project_alignment(snapshot, line_role='background')['summary']['line_count'] == 0
    with pytest.raises(ValueError, match='角色'): project_alignment(snapshot, line_role='invalid')
    with pytest.raises(ValueError, match='整曲'): project_alignment(snapshot, line_role='main', scope_ids=['r1'])
    assert [item['object_id'] for item in project_alignment(snapshot, scope_ids=['r1'])['scope']] == ['r1']
