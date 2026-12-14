from types import SimpleNamespace
import numpy as np
import pytest
from lazulite.models.audio import AudioBuffer
from lazulite.models.japanese import Timing,Endpoint
from server.alignment_postprocessing import object_timings


def run(pairs, wave, groups=None, boundaries=(), smart_extend=True, notes=None):
    units=[SimpleNamespace(unit_id=str(i),proposed_timing=Timing(Endpoint(a,'acoustic_path') if a is not None else None,Endpoint(b,'acoustic_path') if b is not None else None)) for i,(a,b) in enumerate(pairs)]
    mapping=[{'unit_id':str(i),'object_id':str(groups[i] if groups else i)} for i in range(len(pairs))]
    audio=AudioBuffer(wave[None].astype(np.float32),1000,'vocals')
    return object_timings(SimpleNamespace(units=units),mapping,audio,smart_extend, segments=[SimpleNamespace(core_end=end) for end in boundaries], notes=notes)


def test_complete_original_waveform_quiet_start_and_partial_envelope():
    wave=np.r_[np.ones(1000)*.1,np.zeros(200),np.ones(1800)*.1]
    times=run([(None,None),(.1,.5),(None,None),(2,2.1)],wave,[0,0,0,1])
    assert times['0']['start']['time']==.1
    assert times['0']['end']['time']==pytest.approx(1.02)
    assert times['1']['end']['time']==3


def test_no_silence_limit_skips_unmatched_and_crosses_rows_without_two_second_cap():
    times=run([(.1,.3),(None,None),(4,None),(4.5,4.8)],np.ones(6000)*.1)
    assert times['0']['end']['time']==4
    assert times['1']=={'start':None,'end':None}
    assert times['2']['end'] is None
    assert times['3']['end']['time']==6


def test_short_quiet_run_stops_and_overlapping_next_start_keeps_end():
    wave=np.r_[np.ones(1000)*.1,np.zeros(170),np.ones(1830)*.1]
    times=run([(.1,.5),(2,2.5),(2.4,2.8)],wave)
    assert times['0']['end']['time']==1.02
    assert times['1']['end']['time']==2.5


@pytest.mark.parametrize('boundary, expected', [(0.4, 2), (0.5, 0.5), (0.8, 0.8), (2.5, 2)])
def test_all_segment_boundaries_compete_with_next_start(boundary, expected):
    times=run([(.1,.5),(2,2.5)],np.ones(3000)*.1,boundaries=[boundary,3])
    assert times['0']['end']['time']==expected


def test_disabled_extension_preserves_envelopes():
    times=run([(.1,.5),(.2,.7),(None,None)],np.ones(3000),groups=[0,0,1],boundaries=[1],smart_extend=False)
    assert times['0']=={'start':{'time':.1,'source':'object_envelope'},'end':{'time':.7,'source':'object_envelope'}}
    assert times['1']=={'start':None,'end':None}


def test_silent_audio_and_short_tail_use_duration_cap():
    assert run([(.001,.004)],np.zeros(15))['0']['end']['time']==.015
    assert run([(.001,.004)],np.ones(15))['0']['end']['time']==.01


def test_note_chains_sort_merge_exact_gap_and_keep_larger_gaps():
    from server.alignment_postprocessing import build_note_chains
    assert build_note_chains([
        {'onset_ms': 441, 'offset_ms': 600}, {'onset_ms': 0, 'offset_ms': 200},
        {'onset_ms': 240, 'offset_ms': 400}, {'onset_ms': 100, 'offset_ms': 150},
    ]) == [(0, .4), (.441, .6)]


def test_chain_replaces_rms_and_respects_core_duration_and_next_start():
    wave = np.r_[np.ones(350)*.1, np.zeros(2650)]
    notes = [{'onset_ms': 390, 'offset_ms': 2900}]
    assert run([(.1,.3)], wave, notes=notes)['0']['end']['time'] == 2.9
    assert run([(.1,.3)], wave, notes=notes, boundaries=[.8])['0']['end']['time'] == .8
    assert run([(.1,.3),(1,1.2)], wave, notes=notes)['0']['end']['time'] == 1
    assert run([(.1,.3)], wave, notes=[{'onset_ms':390,'offset_ms':4000}])['0']['end']['time'] == 3


def test_chain_selection_uses_latest_match_and_never_shortens_raw_end():
    from server.alignment_postprocessing import _active_chain_end
    assert _active_chain_end([(.1,.25),(.35,.9)], .1,.3,2) == .9
    notes = [{'onset_ms': 100, 'offset_ms': 250}]
    assert run([(.1,.3)], np.ones(3000), notes=notes)['0']['end']['time'] == .3


@pytest.mark.parametrize('onset', [400, 401])
def test_chain_at_next_start_is_excluded_and_unit_falls_back(onset):
    from server.alignment_postprocessing import _active_chain_end
    assert _active_chain_end([(onset/1000,.8)], .1,.3,.4) is None


def test_per_unit_rms_fallback_and_forward_tolerance():
    wave = np.ones(3000)*.1
    notes = [{'onset_ms': 390, 'offset_ms': 800}]
    times = run([(.1,.3),(1,1.2)], wave, notes=notes)
    assert times['0']['end']['time'] == .8
    assert times['1']['end']['time'] == 3
    assert run([(.1,.3)], wave, notes=[{'onset_ms':401,'offset_ms':800}])['0']['end']['time'] == 3
    assert run([(.1,.3)], wave, notes=[{'onset_ms':400,'offset_ms':800}])['0']['end']['time'] == .8


@pytest.mark.parametrize('notes', [None, []])
def test_track_fallback_matches_rms_and_disabled_ignores_notes(notes):
    wave = np.r_[np.ones(1000)*.1, np.zeros(2000)]
    pairs = [(.1,.3),(2,2.1)]
    assert run(pairs,wave,notes=notes) == run(pairs,wave)
    assert run(pairs,wave,smart_extend=False,notes=[{'onset_ms':100,'offset_ms':900}]) == run(pairs,wave,smart_extend=False)


@pytest.mark.parametrize('end,onset', [(.3,400),(.7,800),(4.6,4700)])
def test_closed_forward_tolerance_handles_float_rounding_without_crossing_next_start(end,onset):
    from server.alignment_postprocessing import _active_chain_end
    tail = (onset + 300) / 1000
    notes = [{'onset_ms':onset,'offset_ms':onset + 300}]
    wave = np.ones(6000)*.1
    assert run([(end - .02,end)],wave,notes=notes)['0']['end']['time'] == tail
    # A real 1 us excess stays outside the tolerance; only float rounding is allowed.
    assert run([(end - .02,end - .000001)],wave,notes=notes)['0']['end']['time'] == 6
    assert _active_chain_end([(onset/1000,tail)],end - .02,end,onset/1000) is None


def test_extension_report_distinguishes_matched_notes_and_object_rms_fallback():
    units=[SimpleNamespace(unit_id=str(i),proposed_timing=Timing(Endpoint(a,'path'),Endpoint(b,'path'))) for i,(a,b) in enumerate([(1,1.2),(2,2.2)])]
    report={}
    result=object_timings(SimpleNamespace(units=units),[{'unit_id':str(i),'object_id':str(i)} for i in range(2)],
        AudioBuffer(np.ones((1,3000),np.float32)*.1,1000,'vocals'),True,segments=[SimpleNamespace(core_end=3)],
        notes=[{'onset_ms':1000,'offset_ms':1400}],extension_report=report)
    assert result['0']['end']['time']==1.4
    assert report['0']=={'source':'game_chain','fallback_reason':None}
    assert report['1']=={'source':'rms_fallback','fallback_reason':'note_chain_not_matched'}
