import { expect, it } from 'vitest';
import { createLyricDocument, createLine, createWord } from '../src/domain/lyric-document';
import { createProjectDocument } from '../src/domain/project-document';
import { outputId, autoInsertCues } from '../src/domain/karaoke';
import { prepareSug } from '../src/adapters/sug';
function fixture(){const p=createProjectDocument(createLyricDocument('明日'));Object.assign(p.lyrics.lines[0].words[0],{beginMs:1003,endMs:2009,rubyUnits:[{id:'r1',reading:'あ',beginMs:1100,endMs:1300},{id:'r2',reading:'した',beginMs:1600,endMs:1900}]});return p;}
const data=(p:ReturnType<typeof fixture>)=>JSON.parse(prepareSug(p,'曲').files[0].text);
it('exports native Unicode, ruby boundaries, pauses, guides and shared offset without source mutations',()=>{
 const p=fixture();p.karaoke.defaults.rubyMs=100;p.karaoke=autoInsertCues(p.lyrics,p.karaoke);p.karaoke.offsets[outputId('main')]=50;
 const before=structuredClone(p),r=prepareSug(p,'曲');expect(r.issues).toEqual([]);expect(p).toEqual(before);
 const d=data(p),chars=d.sentences[0].characters;expect(d.version).toBe('0.3.0');expect(d.id).toBe('project-0');expect(d.track_id).toBe('track-main-body');expect(d.track_name).toBe('主歌词 · 正文');expect(d.editor_state).toEqual({active_track_id:'track-main-body',visible_track_ids:['track-main-body'],cursors:{}});expect(d.global_offset_ms).toBe(50);expect(chars[0].timestamps[0]).toBe(1003);expect(chars.at(-1).sentence_end_ts).toBe(2009);expect(chars[0].ruby.parts.at(-1).text).toBe('した');expect(chars[0].ruby.parts.map((p:{offset_ms:number})=>p.offset_ms)).toEqual(chars[0].timestamps.map((t:number)=>t-chars[0].timestamps[0]));
});
it('preserves independent zero-length separator checkpoints and blocks unhosted or invalid words',()=>{
 const p=fixture(),line=p.lyrics.lines[0];line.words.unshift(createWord('  '));line.words.push(createWord('　'));const r=prepareSug(p,'s');expect(r.issues).toEqual([]);const c=data(p).sentences[0].characters;expect(c[0].timestamps).toEqual([1003]);expect(c[1].sentence_end_ts).toBe(1003);expect(c.at(-1).sentence_end_ts).toBe(2009);
 line.words[1].beginMs=null;expect(prepareSug(p,'s').issues.some(i=>i.code==='missing-time')).toBe(true);
});
it('allows monotonic overlap, blocks reversed starts and truncated line envelopes',()=>{
 const p=fixture(),l=p.lyrics.lines[0];l.words[0].rubyUnits=[];l.words.push({...createWord('次'),beginMs:1800,endMs:2500});expect(prepareSug(p,'s').issues).toEqual([]);
 l.words[1].endMs=1900;expect(prepareSug(p,'s').issues.some(i=>i.code==='unsupported-order')).toBe(true);
 l.words[1].beginMs=900;expect(prepareSug(p,'s').issues.some(i=>i.code==='unsupported-order')).toBe(true);
});
it('blocks clipping and overflow, allows exactly zero; ignores marker image settings',()=>{
 const p=fixture();p.karaoke.offsets[outputId('main')]=-1003;expect(prepareSug(p,'s').issues).toEqual([]);p.karaoke.offsets[outputId('main')]=-1004;expect(prepareSug(p,'s').issues.some(i=>i.detail?.key==='output.offsetRange')).toBe(true);p.karaoke.offsets[outputId('main')]=Number.MAX_SAFE_INTEGER;expect(prepareSug(p,'s').issues.length).toBeGreaterThan(0);
});
it('selected timed auxiliary is independent of broken body ruby and preserves per-unit times',()=>{
 const p=fixture(),l=p.lyrics.lines[0];l.words[0].beginMs=null;p.lyrics.translationTracks=[{id:'t',language:null,purpose:'subtitle',contents:[{id:'c',lineId:l.id,kind:'timed',units:[{id:'u',text:'明天',beginMs:1001,endMs:2011}]}]}];p.karaoke.outputs=[outputId('main','translation','t')];expect(prepareSug(p,'s').issues).toEqual([]);expect(data(p).metadata.language).toBe('');expect(data(p).sentences[0].characters.at(-1).sentence_end_ts).toBe(2011);
 p.lyrics.translationTracks[0].contents=[{id:'c',lineId:l.id,kind:'plain',text:'明天'}];expect(prepareSug(p,'s').issues.some(i=>i.kind==='word')).toBe(true);
});
it('canonicalizes chorus roles and assigns unspecified explicitly',()=>{
 const p=fixture(),l=p.lyrics.lines[0];p.lyrics.agents=[{id:'a',name:'同名',type:'person'},{id:'b',name:'同名',type:'person'}];l.agentRefs=['a','b'];l.words.push({...createWord('次'),beginMs:2100,endMs:2200,agentRefs:['b','a']});const d=data(p);expect(d.singers).toHaveLength(2);expect(d.sentences[0].characters.every((c:{singer_id:string})=>c.singer_id==='singer-1')).toBe(true);
});
it('outputs a single named .sug file, omits empty outputs and blocks unknown or ungrouped references',()=>{
 const p=fixture(),line=p.lyrics.lines[0];p.lyrics.translationTracks=[{id:'first',language:'zh-CN',purpose:'subtitle',contents:[]},{id:'second',language:'zh-CN',purpose:'subtitle',contents:[{id:'c',lineId:line.id,kind:'plain',text:'明天'}]}];p.karaoke.outputs=[outputId('main','translation','second'),outputId('main','translation','first')];
 const r=prepareSug(p,'曲');expect(r.issues).toEqual([]);expect(r.files).toHaveLength(1);expect(r.files[0].name).toBe('曲.sug');expect(r.omitted).toHaveLength(1);
 p.karaoke.outputs=[outputId('main','translation','first')];expect(prepareSug(p,'曲').issues).toHaveLength(1);
 p.karaoke.lineGroups[line.id]='missing';expect(prepareSug(p,'曲').issues.some(i=>i.karaokeSettings&&i.lineId===line.id)).toBe(true);
});
it('blocks ruby conflicts, invalid ranges and controls only in selected dependencies',()=>{
 const p=fixture(),word=p.lyrics.lines[0].words[0];word.rubyUnits[0].reading='あ^い';expect(prepareSug(p,'s').issues.some(i=>i.rubyId==='r1')).toBe(true);
 word.rubyUnits[0].reading='あ';word.rubyUnits[1].beginMs=1200;expect(prepareSug(p,'s').issues.some(i=>i.rubyId==='r2')).toBe(true);
 word.text='歌\t';expect(prepareSug(p,'s').issues.some(i=>i.code==='serialization')).toBe(true);
});
it('keeps supplementary and combining codepoints and independent words without ruby linking',()=>{
 const p=fixture(),l=p.lyrics.lines[0];l.words[0].text='𠮷é';l.words[0].rubyUnits=[];l.words.push({...createWord('次'),beginMs:2100,endMs:2200});const c=data(p).sentences[0].characters;expect(c.map((c:{char:string})=>c.char)).toEqual(['𠮷','e','́','次']);expect(c[2].linked_to_next).toBe(false);expect(c[2].sentence_end_ts).toBe(2009);
});

it('synchronizes song tags without KRA encoding and retains export time and offset semantics',()=>{
 const p=fixture();p.lyrics.metadata={title:['曲"&[名]'],artist:['甲 / 乙, 丙 & 丁'],album:['专辑'],composer:['A','B'],lyricist:['词\n作者'],arranger:['编曲&[一]','二'],year:['2026'],isrc:['omitted']};p.karaoke.offsets[outputId('main')]=50;
 const now=new Date('2026-11-03T00:00:00Z'),result=prepareSug(p,'fallback',now),d=JSON.parse(result.files[0].text);
 expect(d.nicokara_tags).toEqual({title:d.metadata.title,artist:d.metadata.artist,album:d.metadata.album,custom:['@Compose=A / B','@Lyrics=词 作者','@Arrange=编曲&[一] / 二','@Year=2026']});
 expect(d.metadata.updated_at).toBe(d.metadata.created_at);expect(d.metadata).not.toHaveProperty('modified_at');expect(d.global_offset_ms).toBe(50);
 p.lyrics.metadata={composer:['  ']};const empty=data(p);expect(empty.nicokara_tags).toEqual({title:'曲',artist:'',album:'',custom:[]});
});

it('exports 0.4.0 multitrack single file with stable IDs, primary selection, shared singers and baked per-track offsets',()=>{
 const p=fixture(),mainLine=p.lyrics.lines[0];
 p.lyrics.language='ja';
 p.lyrics.agents=[{id:'a',name:'主唱',type:'person'},{id:'b',name:'和声',type:'person'}];
 mainLine.agentRefs=['a'];
 const bg=createLine('声');bg.backgroundOf=mainLine.id;Object.assign(bg.words[0],{beginMs:1500,endMs:2400});
 p.lyrics.lines.push(bg);p.karaoke.lineGroups[bg.id]='background';
 p.lyrics.translationTracks=[{id:'tr-zh',language:'zh-Hans',purpose:'subtitle',contents:[{id:'c1',lineId:mainLine.id,kind:'plain',text:'明天'}]}];
 const mainOut=outputId('main'),bgOut=outputId('background'),trOut=outputId('main','translation','tr-zh');
 p.karaoke.outputs=[trOut,bgOut,mainOut];
 p.karaoke.offsets={[mainOut]:100,[bgOut]:300,[trOut]:-50};
 const r=prepareSug(p,'多轨曲',new Date('2026-12-25T00:00:00Z'),'proj-123');
 expect(r.issues).toEqual([]);expect(r.files).toHaveLength(1);expect(r.files[0].name).toBe('多轨曲.sug');
 const d=JSON.parse(r.files[0].text);
 expect(d.version).toBe('0.4.0');expect(d.id).toBe('proj-123');
 expect(d.sentences).toBeUndefined();
 expect(d.primary_track_id).toBe('track-main-body');
 expect(d.tracks.map((t:{id:string;name:string})=>[t.id,t.name])).toEqual([
  ['track-main-translation-tr-zh','主歌词 · 翻译 1 · zh-Hans'],
  ['track-background-body','背景歌词 · 正文'],
  ['track-main-body','主歌词 · 正文'],
 ]);
 expect(d.editor_state).toEqual({active_track_id:'track-main-body',visible_track_ids:['track-main-translation-tr-zh','track-background-body','track-main-body'],cursors:{}});
 expect(d.metadata.language).toBe('ja');
 expect(d.global_offset_ms).toBe(0);
 // Divergent offsets bake each track's offset into timestamps with global_offset_ms = 0 so valid non-negative tracks never underflow.
 const mainTrack=d.tracks[2],bgTrack=d.tracks[1],trTrack=d.tracks[0];
 expect(mainTrack.sentences[0].characters[0].timestamps[0]).toBe(1103);
 expect(mainTrack.sentences[0].characters.at(-1).sentence_end_ts).toBe(2109);
 expect(bgTrack.sentences[0].characters[0].timestamps[0]).toBe(1800);
 expect(bgTrack.sentences[0].characters[0].sentence_end_ts).toBe(2700);
 expect(trTrack.sentences[0].characters[0].timestamps[0]).toBe(953);
 expect(trTrack.sentences[0].characters.at(-1).sentence_end_ts).toBe(1959);
 // Global singers table keeps exactly one is_default:true for primary track default role.
 expect(d.singers.filter((s:{is_default:boolean})=>s.is_default)).toHaveLength(1);
 expect(d.singers[0]).toMatchObject({id:'singer-0',name:'未指定',is_default:true});

 // When all offsets match, timestamps are unshifted and common offset goes to global_offset_ms.
 p.karaoke.offsets={[mainOut]:80,[bgOut]:80,[trOut]:80};
 const same=JSON.parse(prepareSug(p,'多轨曲').files[0].text);
 expect(same.global_offset_ms).toBe(80);
 expect(same.tracks[1].sentences[0].characters[0].timestamps[0]).toBe(1500);

 // Primary track falls back to first non-empty body (background), then first non-empty output (translation).
 p.karaoke.outputs=[trOut,bgOut];
 const bgPrimary=JSON.parse(prepareSug(p,'多轨曲').files[0].text);
 expect(bgPrimary.primary_track_id).toBe('track-background-body');

 // Positive primary offset with 0 secondary offset stays valid without false underflow.
 p.karaoke.outputs=[mainOut,trOut];
 p.karaoke.offsets={[mainOut]:1500,[trOut]:0};
 const positivePrimary=prepareSug(p,'多轨曲');
 expect(positivePrimary.issues).toEqual([]);
 const positiveData=JSON.parse(positivePrimary.files[0].text);
 expect(positiveData.global_offset_ms).toBe(0);
 expect(positiveData.tracks[0].sentences[0].characters[0].timestamps[0]).toBe(2503);
 expect(positiveData.tracks[1].sentences[0].characters[0].timestamps[0]).toBe(1003);
});
