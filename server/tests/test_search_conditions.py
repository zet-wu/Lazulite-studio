from pathlib import Path
from server.tests.test_project_deletion import setup_project
from server.search_conditions import initial_conditions, source_metadata
from mutagen.flac import FLAC
import subprocess


def test_final_strings_clear_reopen_and_old_project_no_backfill(tmp_path):
    client, headers, asset, (pid, other), db = setup_project(tmp_path)
    url = f'/api/v1/projects/{pid}/search-conditions'
    assert client.get(url).json() == {'title': 'song', 'artist': '', 'album': ''}
    values = {'title': 'custom (Live)', 'artist': 'A B, C', 'album': ''}
    assert client.put(url, json=values, headers=headers).json() == values
    assert client.get(url).json() == values
    empty = dict.fromkeys(values, '')
    assert client.put(url, json=empty, headers=headers).json() == empty
    assert client.get(url).json() == empty
    with db.transaction() as c: c.execute('DELETE FROM search_conditions WHERE project_id=?', (other,))
    assert client.get(f'/api/v1/projects/{other}/search-conditions').json() == empty
    assert client.get(f'/api/v1/projects/{pid}/document').json()['document']['lyrics']['draftTtml'].find('custom') == -1
    assert client.put(url, json={'title': 'x'*2001, 'artist': '', 'album': ''}, headers=headers).status_code == 422


def test_tags_all_nonempty_values_and_filename_fallback(tmp_path):
    path = tmp_path / 'source.bin'
    subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','anullsrc=r=8000:cl=mono','-t','0.1','-f','flac',str(path)],check=True)
    audio = FLAC(path)
    audio['title'] = [' First ', '', 'Second (Live)', 'First']
    audio['artist'] = ['A','B']
    audio['album'] = ['One','Two']
    audio['composer'] = ['C1', 'C2']
    audio['lyricist'] = ['L1']
    audio['arranger'] = ['AR1']
    audio['mixer'] = ['M1']
    audio['producer'] = ['P1', 'P2', 'P1']
    audio.save()
    parsed = source_metadata(path, 'uploaded.music.flac')
    assert parsed['conditions'] == {'title': 'First Second (Live)', 'artist': 'A B', 'album': 'One Two'}
    assert parsed['metadata'] == {
        'title': ['First', 'Second (Live)'],
        'artist': ['A', 'B'],
        'album': ['One', 'Two'],
        'composer': ['C1', 'C2'],
        'lyricist': ['L1'],
        'arranger': ['AR1'],
        'mixer': ['M1'],
        'producer': ['P1', 'P2'],
    }
    del audio['title']; audio.save()
    assert initial_conditions(path, 'uploaded.music.flac')['title'] == 'uploaded.music'


def test_explicit_source_metadata_does_not_write_search_or_lyrics(tmp_path):
    client, headers, asset, (pid, other), db = setup_project(tmp_path)
    search = f'/api/v1/projects/{pid}/search-conditions'
    source = f'/api/v1/projects/{pid}/source-metadata'
    original = {'title': '手填', 'artist': '原艺术家', 'album': '原专辑'}
    client.put(search, json=original, headers=headers)
    before = client.get(f'/api/v1/projects/{pid}/document').json()
    result = client.get(source)
    assert result.status_code == 200
    assert result.json()['conditions'] == {'title': 'song', 'artist': '', 'album': ''}
    assert result.json()['metadata'] == {k: [] for k in ('title', 'artist', 'album', 'composer', 'lyricist', 'arranger', 'mixer', 'producer')}
    assert result.json()['asset_id']
    assert client.get(source + '?tags_only=true').json()['conditions'] == {'title': '', 'artist': '', 'album': ''}
    assert client.get(search).json() == original
    assert client.get(f'/api/v1/projects/{pid}/document').json() == before
    (tmp_path / 'projects' / pid / 'source' / 'original').unlink()
    assert client.get(source).status_code == 422
    assert client.get(search).json() == original
    empty = client.post('/api/v1/projects', json={'name':'empty'}, headers=headers).json()['id']
    assert client.get(f'/api/v1/projects/{empty}/source-metadata').status_code == 422


def test_source_tags_only_reads_real_id3_without_splitting_artist(tmp_path):
    from mutagen.wave import WAVE
    from mutagen.id3 import TIT2, TPE1, TALB, TCOM, TEXT, TIPL, IPLS
    client, headers, asset, (pid, _), db = setup_project(tmp_path)
    path = tmp_path / 'projects' / pid / 'source' / 'original'
    audio = WAVE(path); audio.add_tags()
    audio.tags.add(TIT2(encoding=3, text=['标签标题']))
    audio.tags.add(TPE1(encoding=3, text=['A / B, C & D']))
    audio.tags.add(TALB(encoding=3, text=['专辑']))
    audio.tags.add(TCOM(encoding=3, text=['作曲1', '作曲2']))
    audio.tags.add(TEXT(encoding=3, text=['作词1']))
    audio.tags.add(TIPL(encoding=3, people=[['Arranger', '编曲1'], ['mix', '混音1'], ['producer', '制作1'], ['other', '忽略']]))
    audio.save(v2_version=4)
    result = client.get(f'/api/v1/projects/{pid}/source-metadata?tags_only=true')
    assert result.status_code == 200
    body = result.json()
    assert body['conditions'] == {'title': '标签标题', 'artist': 'A / B, C & D', 'album': '专辑'}
    assert body['metadata'] == {
        'title': ['标签标题'],
        'artist': ['A / B, C & D'],
        'album': ['专辑'],
        'composer': ['作曲1', '作曲2'],
        'lyricist': ['作词1'],
        'arranger': ['编曲1'],
        'mixer': ['混音1'],
        'producer': ['制作1'],
    }
    id3v23 = tmp_path / 'v23.wav'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '0.1', str(id3v23)], check=True)
    wav23 = WAVE(id3v23); wav23.add_tags()
    wav23.tags.add(IPLS(encoding=3, people=[['Arranger', '编曲2'], ['mixer', '混音2'], ['Producer', '制作2'], ['Producer', '制作2']]))
    wav23.save(v2_version=3)
    parsed23 = source_metadata(id3v23, 'v23.wav')
    assert parsed23['metadata']['arranger'] == ['编曲2']
    assert parsed23['metadata']['mixer'] == ['混音2']
    assert parsed23['metadata']['producer'] == ['制作2']


def test_mp4_freeform_metadata_and_picard_casing(tmp_path):
    from mutagen.mp4 import MP4, MP4FreeForm
    path = tmp_path / 'sample.m4a'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '0.1', '-c:a', 'aac', str(path)], check=True)
    audio = MP4(path)
    audio['\xa9nam'] = ['逆光のフリューゲル']
    audio['\xa9ART'] = ['ツヴァイウィング']
    audio['\xa9alb'] = ['戦姫絶唱シンフォギア']
    audio['\xa9wrt'] = ['上松範康']
    audio['----:com.apple.iTunes:LYRICIST'] = [MP4FreeForm('上松範康'.encode('utf-8'))]
    audio['----:com.apple.iTunes:arranger'] = [MP4FreeForm('菊田大介'.encode('utf-8'))]
    audio['----:com.apple.iTunes:MIXER'] = [MP4FreeForm('近藤久芳'.encode('utf-8'))]
    audio['----:com.apple.iTunes:PRODUCER'] = [MP4FreeForm('森井佑介'.encode('utf-8')), MP4FreeForm(b'Elements Garden')]
    audio['----:com.apple.iTunes:ARTISTS'] = [MP4FreeForm(b'Ignored Artists')]
    audio.save()
    parsed = source_metadata(path, 'sample.m4a')
    assert parsed['conditions'] == {'title': '逆光のフリューゲル', 'artist': 'ツヴァイウィング', 'album': '戦姫絶唱シンフォギア'}
    assert parsed['metadata'] == {
        'title': ['逆光のフリューゲル'],
        'artist': ['ツヴァイウィング'],
        'album': ['戦姫絶唱シンフォギア'],
        'composer': ['上松範康'],
        'lyricist': ['上松範康'],
        'arranger': ['菊田大介'],
        'mixer': ['近藤久芳'],
        'producer': ['森井佑介', 'Elements Garden'],
    }


def test_apev2_multivalue_metadata(tmp_path):
    from mutagen.wavpack import WavPack
    from mutagen.apev2 import APETextValue
    path = tmp_path / 'sample.wv'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '0.1', '-c:a', 'wavpack', str(path)], check=True)
    audio = WavPack(path)
    if audio.tags is None:
        audio.add_tags()
    audio['Title'] = APETextValue('Song', 0)
    audio['Artist'] = APETextValue('A\x00B', 0)
    audio['Album'] = APETextValue('Album', 0)
    audio['Composer'] = APETextValue('C1\x00C2', 0)
    audio['Lyricist'] = APETextValue('L1', 0)
    audio['Arranger'] = APETextValue('AR1', 0)
    audio['Mixer'] = APETextValue('M1', 0)
    audio['Producer'] = APETextValue('P1\x00P2', 0)
    audio.save()
    parsed = source_metadata(path, 'sample.wv')
    assert parsed['metadata'] == {
        'title': ['Song'],
        'artist': ['A', 'B'],
        'album': ['Album'],
        'composer': ['C1', 'C2'],
        'lyricist': ['L1'],
        'arranger': ['AR1'],
        'mixer': ['M1'],
        'producer': ['P1', 'P2'],
    }


def test_asf_metadata(tmp_path):
    from mutagen.asf import ASF
    path = tmp_path / 'sample.wma'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '0.1', '-c:a', 'wmav2', str(path)], check=True)
    audio = ASF(path)
    audio['Title'] = ['Song']
    audio['Author'] = ['A', 'B']
    audio['WM/AlbumTitle'] = ['Album']
    audio['WM/Composer'] = ['C1']
    audio['WM/Writer'] = ['L1']
    audio['WM/Mixer'] = ['M1']
    audio['WM/Producer'] = ['P1', 'P2']
    audio.save()
    parsed = source_metadata(path, 'sample.wma')
    assert parsed['metadata'] == {
        'title': ['Song'],
        'artist': ['A', 'B'],
        'album': ['Album'],
        'composer': ['C1'],
        'lyricist': ['L1'],
        'arranger': [],
        'mixer': ['M1'],
        'producer': ['P1', 'P2'],
    }


def test_real_picard_m4a_fixture_if_present():
    sample = Path(__file__).resolve().parents[3] / 'lyric-workflow' / 'tests' / 'metadata' / '001 - 逆光のフリューゲル.m4a'
    if not sample.exists():
        return
    parsed = source_metadata(sample, sample.name)
    assert parsed['metadata'] == {
        'title': ['逆光のフリューゲル'],
        'artist': ['ツヴァイウィング'],
        'album': ['戦姫絶唱シンフォギア キャラクターソング1 ツヴァイウィング'],
        'composer': ['上松範康'],
        'lyricist': ['上松範康'],
        'arranger': ['菊田大介'],
        'mixer': ['近藤久芳'],
        'producer': ['森井佑介', 'Elements Garden'],
    }
