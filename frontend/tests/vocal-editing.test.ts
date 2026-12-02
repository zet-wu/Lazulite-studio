import { createProjectDocument, createProjectEditorState, executeProjectCommand } from '../src/domain/project-document';
import { assignVocalSegmentCommand } from '../src/domain/vocal-editing';
import { expect, it } from 'vitest';
import { createLyricDocument, createLine, createWord } from '../src/domain/lyric-document';
import { assignVocalSegment, AssignmentError, editSegments } from '../src/domain/vocal-editing';
const segment = { id:'s', beginMs:30000, endMs:32000 };
function fixture(){
 const doc=createLyricDocument('歌'), line=doc.lines[0];line.id='a';line.beginMs=10000;line.endMs=14000;
 line.words=[{...createWord('歌','w'),beginMs:11000,endMs:13000,rubyUnits:[{id:'r',reading:'うた',beginMs:11500,endMs:null}]}];
 doc.romanizationTracks=[{id:'t',language:'ja-Latn',contents:[{id:'c',lineId:'a',kind:'timed',units:[{id:'ru',text:'uta',beginMs:11500,endMs:13000}]}]}];
 return doc;
}
it('moves every known endpoint by the same delta without scaling or filling unknown ends',()=>{
 const doc=fixture(),next=assignVocalSegment(doc,'a',segment);
 expect(next.lines[0]).toMatchObject({beginMs:30000,endMs:34000,words:[{beginMs:31000,endMs:33000,rubyUnits:[{beginMs:31500,endMs:null}]}]});
 expect(next.romanizationTracks[0].contents[0]).toMatchObject({units:[{beginMs:31500,endMs:33000}]});
 doc.lines[0].endMs=null;expect(assignVocalSegment(doc,'a',segment).lines[0].endMs).toBeNull();
 doc.lines[0].beginMs=null;doc.lines[0].endMs=14000;
 expect(assignVocalSegment(doc,'a',segment).lines[0]).toMatchObject({beginMs:null,endMs:32000,words:[{beginMs:29000,endMs:31000}]});
});
it('only all-unknown rows receive both segment endpoints',()=>{
 const doc=fixture();doc.lines[0].beginMs=null;doc.lines[0].endMs=null;
 expect(()=>assignVocalSegment(doc,'a',segment)).toThrow(AssignmentError);
 const unknown=createLyricDocument('未知');const next=assignVocalSegment(unknown,unknown.lines[0].id,segment);
 expect(next.lines[0]).toMatchObject({beginMs:30000,endMs:32000,words:[{beginMs:null,endMs:null}]});
});
it('moves assigned line without altering siblings or background lines',()=>{
 const doc=fixture();doc.lines.push({...createLine('来源','in'),beginMs:0,endMs:10000},{...createLine('目标','out'),beginMs:14000,endMs:18000},{...createLine('背景','bg'),beginMs:10000,endMs:14000,backgroundOf:'a'});
 const project=createProjectDocument(doc);
 const command=assignVocalSegmentCommand(project,'a',segment); if(command.type!=='replace-document')throw Error(); const next=command.document;
 expect(next.lines[1]).toBe(doc.lines[1]);
 expect(next.lines[2]).toBe(doc.lines[2]);expect(next.lines[3]).toBe(doc.lines[3]);
 const bg=assignVocalSegment(doc,'bg',segment);expect(bg.lines[0]).toBe(doc.lines[0]);
 expect(assignVocalSegment(doc,'a',segment).lines[0].endMs).toBe(34000);
});
it('accepts exact song endpoints and rejects every moved internal outlier atomically',()=>{
 const doc=fixture();doc.lines[0].words[0].rubyUnits[0].beginMs=500;
 expect(()=>assignVocalSegment(doc,'a',{id:'s',beginMs:0,endMs:2000})).toThrow(AssignmentError);
 const error=(()=>{try{assignVocalSegment(doc,'a',{id:'s',beginMs:0,endMs:2000});}catch(e){return e as AssignmentError;}})();
 expect(error?.objectIds).toContain('r');
 const regular=fixture();expect(assignVocalSegment(regular,'a',{id:'s',beginMs:0,endMs:2000}).lines[0]).toMatchObject({beginMs:0,endMs:4000});
});
it('merges only consecutive time-ordered selections and never edits lyrics',()=>{
 const acoustics={backingAnalysisId:null,backingSegments:[],analysisId:'r',segments:[{id:'a',beginMs:0,endMs:1000},{id:'b',beginMs:900,endMs:1200},{id:'c',beginMs:2000,endMs:2500}]};
 expect(()=>editSegments(acoustics,{type:'merge',ids:['a','c']})).toThrow();
 const next=editSegments(acoustics,{type:'merge',ids:['a','b']});expect(next.segments).toContainEqual({id:'a',beginMs:0,endMs:1200});expect(next.analysisId).toBe('r');
 expect(editSegments(next,{type:'delete',ids:['a']}).segments).toEqual([acoustics.segments[2]]);
 expect(()=>executeProjectCommand(createProjectEditorState(createProjectDocument()),{type:'acoustics',acoustics:editSegments(next,{type:'put',segment:{id:'z',beginMs:2,endMs:2}})})).toThrow();
});

it('preserves manually edited lead segments when adopting recalculated backing',async()=>{
 const {adoptVocalResults}=await import('../src/domain/vocal-editing');
 const project=createProjectDocument();
 project.acoustics={analysisId:'lead',segments:[{id:'manual',beginMs:100,endMs:500}],backingAnalysisId:'old',backingSegments:[]};
 const next=adoptVocalResults(project.acoustics,{id:'lead',segments:[]},{id:'new',segments:[{id:'bg',beginMs:200,endMs:800}]},1000);
 expect(next.segments).toBe(project.acoustics.segments);
 expect(next.backingAnalysisId).toBe('new');
 expect(next.backingSegments).toEqual([{id:'bg',beginMs:200,endMs:800}]);
});

it('adopts an uploaded backing track without changing the lead slot',async()=>{
 const {adoptVocalResults}=await import('../src/domain/vocal-editing');
 const project=createProjectDocument();project.acoustics.analysisId='lead';project.acoustics.segments=[{id:'manual',beginMs:0,endMs:300}];
 const next=adoptVocalResults(project.acoustics,null,{id:'background',segments:[{id:'bg',beginMs:400,endMs:700}]},1000);
 expect(next.analysisId).toBe('lead');expect(next.segments).toBe(project.acoustics.segments);
 expect(next.backingAnalysisId).toBe('background');expect(next.backingSegments).toEqual([{id:'bg',beginMs:400,endMs:700}]);
});
