import { parseLyricTtml } from '../src/adapters/ttml/lyric-codec';
import { expect, it } from 'vitest';
import { clearAcousticHistory, createProjectDocument, createProjectEditorState, executeProjectCommand, undoProjectCommand, redoProjectCommand } from '../src/domain/project-document';
import { createLyricDocument } from '../src/domain/lyric-document';
import { serializeProject, parseProject } from '../src/adapters/project-codec';
it('uses one history for acoustic and lyric edits; lyric import retains acoustics', () => {
  const initial = createProjectEditorState(createProjectDocument(createLyricDocument('old')));
  const acoustics = {backingAnalysisId:null,backingSegments:[], analysisId: 'analysis', segments: [{ id: 's', beginMs: 100, endMs: 400 }] };
  const acoustic = executeProjectCommand(initial, { type: 'acoustics', acoustics });
  expect(acoustic.present.lyrics).toBe(initial.present.lyrics);
  const imported = executeProjectCommand(acoustic, { type: 'lyrics', command: { type: 'replace-document', document: createLyricDocument('new') } });
  expect(imported.present.acoustics).toBe(acoustics);
  expect(undoProjectCommand(imported).present).toBe(acoustic.present);
  expect(undoProjectCommand(undoProjectCommand(imported)).present).toBe(initial.present);
  expect(redoProjectCommand(undoProjectCommand(imported)).present).toBe(imported.present);
  expect(parseProject(serializeProject(imported.present)).acoustics).toEqual(acoustics);
  expect(serializeProject(imported.present).lyrics.draftTtml).not.toContain('analysis');
  expect(() => executeProjectCommand(imported, { type: 'acoustics', acoustics: { ...acoustics, segments: [{ id: 's', beginMs: 400, endMs: 300 }] } })).toThrow();
  expect(imported.past).toHaveLength(2);
});

it('persists a fractional beat grid in project history and clears it on source replacement', () => {
  const initial = createProjectEditorState(createProjectDocument(createLyricDocument('song')));
  const beatGrid = { bpm: 142.01, gridOffsetMs: 197.5, subdivision: '1/16' } as const;
  const edited = executeProjectCommand(initial, { type: 'beat-grid', beatGrid });
  expect(edited.present.lyrics).toBe(initial.present.lyrics);
  expect(parseProject(serializeProject(edited.present)).beatGrid).toEqual(beatGrid);
  expect(undoProjectCommand(edited).present.beatGrid).toBeUndefined();
  expect(redoProjectCommand(undoProjectCommand(edited)).present.beatGrid).toEqual(beatGrid);
  const replacement = clearAcousticHistory(edited);
  expect(replacement.present.beatGrid).toBeUndefined();
  expect(undoProjectCommand(replacement).present.beatGrid).toBeUndefined();
});
it('bounds the single history to 256 entries', () => {
 let state = createProjectEditorState(createProjectDocument());
 for (let i = 0; i < 300; i++) state = executeProjectCommand(state, { type: 'lyrics', command: { type: 'set-metadata', key: 'title', values: [String(i)] } });
 expect(state.past).toHaveLength(256);
});

it('reopens incomplete draft Ruby outside the line without changing times or relaxing external import', () => {
 const document = createProjectDocument(createLyricDocument('傍'));
 const line = document.lyrics.lines[0], word = line.words[0];
 line.beginMs=141129;line.endMs=144539;
 word.beginMs=141129;word.endMs=141499;
 word.rubyUnits=[{id:'ruby',reading:'そ',beginMs:330583,endMs:null}];
 const snapshot=serializeProject(document);
 expect(parseProject(snapshot)).toEqual(document);
 expect(()=>parseLyricTtml(snapshot.lyrics.draftTtml)).toThrow('ttml.childOutside');
});

it('normalizes old snapshots and records both acoustic slots in one undo step',()=>{
 const project=createProjectDocument();
 const snapshot=structuredClone(serializeProject(project));
 delete snapshot.acoustics.backingAnalysisId;delete snapshot.acoustics.backingSegments;
 expect(parseProject(snapshot).acoustics).toEqual(project.acoustics);
 const acoustics={analysisId:'lead',segments:[{id:'shared',beginMs:0,endMs:100}],backingAnalysisId:'backing',backingSegments:[{id:'shared',beginMs:200,endMs:400}]};
 const state=executeProjectCommand(createProjectEditorState(project),{type:'acoustics',acoustics});
 expect(state.past).toHaveLength(1);
 expect(parseProject(serializeProject(state.present)).acoustics).toEqual(acoustics);
 expect(undoProjectCommand(state).present).toBe(project);
 expect(redoProjectCommand(undoProjectCommand(state)).present.acoustics).toBe(acoustics);
});
