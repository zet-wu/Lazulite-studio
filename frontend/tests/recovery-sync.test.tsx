import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {StrictMode} from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {useProjectDocument} from '../src/features/useProjectDocument';
import {createProjectDocument} from '../src/domain/project-document';
import {serializeProject} from '../src/adapters/project-codec';
import type {RecoveryRecord} from '../src/adapters/recovery';

const adapter=vi.hoisted(()=>({save:vi.fn(),clear:vi.fn(),readCheckpoint:vi.fn()}));
vi.mock('../src/adapters/recovery',()=>({createRecoveryAdapter:()=>adapter}));
vi.mock('../src/adapters/project-lifecycle',()=>({listenProjectDeletion:()=>()=>{},clearProjectLocalData:vi.fn()}));
const initial=createProjectDocument();initial.lyrics.metadata.title=['opened'];
const draft=createProjectDocument();draft.lyrics.metadata.title=['local draft'];
const remote=createProjectDocument();remote.lyrics.metadata.title=['server'];
const record:RecoveryRecord={version:11,projectId:'p',project:draft,baseRevision:'r0',sourceAssetId:'audio'};
const envelope={revision:'r2',document:serializeProject(remote),source_asset_id:'audio'};
beforeEach(()=>{vi.resetAllMocks();adapter.readCheckpoint.mockResolvedValue(record);adapter.clear.mockResolvedValue(undefined);});
afterEach(cleanup);
function mount(load=vi.fn(async()=>envelope)) {
  return {...renderHook(()=>useProjectDocument('p',serializeProject(initial),'r1',undefined,vi.fn(),'audio',load),{wrapper:StrictMode}),load};
}
it.each([false,true])('protects undecided recovery until explicit reload, including early external events (delayed=%s)',async delayed=>{
  let resolve!:(value:RecoveryRecord)=>void;
  if(delayed)adapter.readCheckpoint.mockReturnValue(new Promise<RecoveryRecord>(done=>resolve=done));
  const {result,load}=mount();
  let sync!:Promise<void>;
  act(()=>{sync=result.current.syncExternalRevision('r2');});
  await waitFor(()=>expect(load).toHaveBeenCalled());
  expect(adapter.clear).not.toHaveBeenCalled();
  await act(async()=>{if(delayed)resolve(record);await sync;});
  expect(result.current.recovery.available).toBe(true);
  expect(result.current.dirty).toBe(false);
  expect(result.current.revision).toBe('r1');
  expect(result.current.document.metadata.title).toEqual(['opened']);
  expect(result.current.externalUpdate?.revision).toBe('r2');
  expect(adapter.clear).not.toHaveBeenCalled();
  await act(async()=>result.current.reloadExternal());
  expect(adapter.clear).toHaveBeenCalledTimes(1);
  expect(result.current.recovery.available).toBe(false);
  expect(result.current.externalUpdate).toBeNull();
  expect(result.current.revision).toBe('r2');
  expect(result.current.document.metadata.title).toEqual(['server']);
});
it('restores the retained old-base draft as a conflict after an external update',async()=>{
  const {result}=mount();
  await act(async()=>result.current.syncExternalRevision('r2'));
  await act(async()=>result.current.restore());
  expect(result.current.document.metadata.title).toEqual(['local draft']);
  expect(result.current.conflict).toBe(true);
  expect(result.current.dirty).toBe(true);
  expect(result.current.recovery.available).toBe(false);
  expect(adapter.clear).not.toHaveBeenCalled();
});
it('discarding an undecided recovery allows the newest server revision to be applied',async()=>{
  const {result}=mount();
  await act(async()=>result.current.syncExternalRevision('r2'));
  await act(async()=>result.current.discardRecovery());
  expect(result.current.recovery.available).toBe(false);
  expect(result.current.externalUpdate).toBeNull();
  expect(result.current.revision).toBe('r2');
  expect(result.current.document.metadata.title).toEqual(['server']);
  expect(adapter.clear).toHaveBeenCalled();
});
it('still clears incompatible recovery when a real external audio replacement arrives',async()=>{
  const {result}=mount(vi.fn(async()=>({...envelope,source_asset_id:'replacement'})));
  await act(async()=>result.current.syncExternalRevision('r2'));
  expect(result.current.recovery.available).toBe(false);
  expect(result.current.externalUpdate).toBeNull();
  expect(result.current.revision).toBe('r2');
  expect(result.current.document.metadata.title).toEqual(['server']);
  expect(adapter.clear).toHaveBeenCalledTimes(1);
});
it('reports a failed recovery probe and does not apply an automatic remote update over unknown recovery',async()=>{
  adapter.readCheckpoint.mockRejectedValue(new Error('recovery read failed'));
  const {result}=mount();
  await waitFor(()=>expect(result.current.errorNotice?.text).toMatchObject({values:{diagnostic:'recovery read failed'}}));
  await act(async()=>result.current.syncExternalRevision('r2'));
  expect(result.current.revision).toBe('r1');
  expect(adapter.clear).not.toHaveBeenCalled();
});
it('discarding old recovery preserves new unsaved session edits and the external update choice',async()=>{
  const {result}=mount();
  await act(async()=>result.current.syncExternalRevision('r2'));
  act(()=>result.current.apply({type:'set-metadata',key:'title',values:['session edits']}));
  await act(async()=>result.current.discardRecovery());
  expect(result.current.recovery.available).toBe(false);
  expect(result.current.document.metadata.title).toEqual(['session edits']);
  expect(result.current.dirty).toBe(true);
  expect(result.current.externalUpdate?.revision).toBe('r2');
  expect(result.current.revision).toBe('r1');
});
