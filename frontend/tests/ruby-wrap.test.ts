import {expect,it} from 'vitest';
import {createLyricDocument,createWord} from '../src/domain/lyric-document';
import {planRubyWrap} from '../src/domain/lyric-commands';
import {createProjectDocument,createProjectEditorState,executeProjectCommand,undoProjectCommand,redoProjectCommand} from '../src/domain/project-document';
import {validateProjectEditing} from '../src/domain/project-editing';

function fixture(){
 const doc=createLyricDocument();const line=doc.lines[0];
 line.words=[' ','my',' ','patient',' '].map((text,i)=>({...createWord(text,`w${i}`),beginMs:text.trim()?100+i*100:null,endMs:text.trim()?180+i*100:null}));
 return {doc,line,ids:line.words.map(w=>w.id)};
}
it('attaches separators, inherits timing and migrates beats/stops in one reversible transaction',()=>{
 const {doc,line,ids}=fixture();const project=createProjectDocument(doc);
 project.editing.emptyBeats.w1={kind:'word',count:2};project.editing.syncStops.w1={kind:'word',stop:false};project.editing.syncStops.w3={kind:'word',stop:true};
 const original=structuredClone(project),before=createProjectEditorState(project);
 const next=executeProjectCommand(before,{type:'lyrics',command:{type:'wrap-words-ruby',lineId:line.id,wordIds:ids,text:'忍耐',wordId:'new'}});
 const word=next.present.lyrics.lines[0].words[0];expect(next.past).toHaveLength(1);expect(word.text).toBe('忍耐');
 expect(word.rubyUnits.map(u=>[u.reading,u.beginMs,u.endMs])).toEqual([[' my ',200,280],['patient ',400,480]]);
 expect([word.beginMs,word.endMs]).toEqual([200,480]);
 expect(next.present.editing.emptyBeats).toEqual({[word.rubyUnits[0].id]:{kind:'ruby',count:2}});
 expect(next.present.editing.syncStops).toEqual({[word.rubyUnits[0].id]:{kind:'ruby',stop:false},[word.rubyUnits[1].id]:{kind:'ruby',stop:true}});
 validateProjectEditing(next.present.lyrics,next.present.editing);expect(project).toEqual(original);
 const undo=undoProjectCommand(next);expect(undo.present).toEqual(original);expect(redoProjectCommand(undo).present).toEqual(next.present);
});
it('rejects discontinuous, missing, blank and already annotated selections without mutating history',()=>{
 const {doc,line,ids}=fixture();
 for(const selected of [[],[ids[0],ids[2]],['missing'],[ids[0]]])expect(()=>planRubyWrap(doc,line.id,selected)).toThrow();
 line.words[1].rubyUnits=[{id:'r',reading:'my',beginMs:null,endMs:null}];expect(()=>planRubyWrap(doc,line.id,[ids[1]])).toThrow();
});
it('accepts one word and equal effective singers, preserves explicit assignment and rejects different singers',()=>{
 const {doc,line,ids}=fixture();doc.agents=[{id:'a',name:null,type:'person'},{id:'b',name:null,type:'person'}];line.agentRefs=['a'];line.words[1].agentRefs=['a'];
 expect(planRubyWrap(doc,line.id,[ids[1]]).units).toHaveLength(1);
 expect(planRubyWrap(doc,line.id,ids).agentRefs).toEqual(['a']);
 line.words[3].agentRefs=['b'];expect(()=>planRubyWrap(doc,line.id,ids)).toThrow();
});
