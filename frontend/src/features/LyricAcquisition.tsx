import { isBrowserRuntime } from '../adapters/runtime';
import { DesktopOnlyNotice } from '../shared/DesktopOnlyNotice';
import {importedWarnings} from '../adapters/import-warnings';
import { buildSugDocument, inspectSugFile, type InspectedSugFile, type SugTrackRole } from '../adapters/sug-import';
import {backgroundDefaults} from '../adapters/studio-preferences';
import { useMessageText } from '../shared/useMessageText';
import { message as describeMessage, MessageError, errorMessage, isMessage } from '../domain/messages';
import { i18n, formatMessage } from '../i18n';
import { useTranslation } from 'react-i18next';
import { EmbeddedLyrics } from './EmbeddedLyrics';
import { applyBackgroundDefaults, createProjectEditing } from '../domain/project-editing';
import { translationsForLine, translationText, type LyricDocument } from '../domain/lyric-document';
import { Select } from '../shared/Select';
import { IconButton } from '../shared/Controls';
import type { useSearchConditions } from './useSearchConditions';
import { AcquisitionStore } from '../acquisition-store';
import { NetworkLyrics, checkLabels } from './NetworkLyrics';
import type { Source } from '../adapters/http/lyric-sources';
import { decodeKrcFile } from '../adapters/source-codec';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { detectLyricFormat, importLyricFile, type LyricFormat } from '../adapters/lyric-formats';
import type { LyricCommand } from '../domain/lyric-commands';
import styles from './acquisition.module.css';

export type MetadataChoices = Record<string, 'current' | 'incoming'>;
export function defaultChoices(current: LyricDocument, incoming: LyricDocument): MetadataChoices {
  return Object.fromEntries([...new Set([...Object.keys(current.metadata), ...Object.keys(incoming.metadata)])].map(key => [key, current.metadata[key]?.length ? 'current' : 'incoming']));
}
export function selectedMetadata(current: LyricDocument, incoming: LyricDocument, choices: MetadataChoices) {
  return Object.fromEntries(Object.entries(choices).flatMap(([key, side]) => {
    const values = (side === 'current' ? current : incoming).metadata[key];
    return values?.length ? [[key, [...values]]] : [];
  }));
}
export function LyricAcquisition({ store, searchConditions, document, apply, onImported, projectId, sourceAssetId }: { projectId?: string; sourceAssetId?: string | null; store: AcquisitionStore; searchConditions: ReturnType<typeof useSearchConditions>; document: LyricDocument; apply: (command: LyricCommand) => void; onImported: () => void }) {
  useTranslation();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const tab = snapshot.tab;
  const network = tab !== 'file' && tab !== 'text' && tab !== 'embedded';
  const selected = network && snapshot.sources[tab].selected ? snapshot.sources[tab].records[snapshot.sources[tab].selected!] : null;
  const networkPreview = network ? store.preview(tab) : null;
  const [dismissed, setDismissed] = useState(false);
  const [text, setText] = useState('');
  const [format, setFormat] = useState<Exclude<LyricFormat, 'ass'>>('txt');
  const [sugIncomplete, setSugIncomplete] = useState<number | null>(null);
  const [sugInspect, setSugInspect] = useState<InspectedSugFile | null>(null);
  const [sugRoles, setSugRoles] = useState<Record<string, SugTrackRole>>({});
  const [sugUnmatched, setSugUnmatched] = useState(0);
  const [incoming, setIncoming] = useState<LyricDocument | null>(null);
  const [base, setBase] = useState(document);
  const [choices, setChoices] = useState<MetadataChoices>({});
  const [previewPage, setPreviewPage] = useState(0);
  const [message, setMessage] = useMessageText('');
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const clearIncoming = () => {
    setIncoming(null);
    setSugIncomplete(null);
    setSugInspect(null);
    setSugRoles({});
    setSugUnmatched(0);
  };
  const stage = (
    next: LyricDocument,
    sug?: { incomplete: number; inspect: InspectedSugFile | null; roles: Record<string, SugTrackRole>; unmatched: number },
  ) => {
    setSugIncomplete(sug ? sug.incomplete : null);
    setSugInspect(sug ? sug.inspect : null);
    setSugRoles(sug ? sug.roles : {});
    setSugUnmatched(sug ? sug.unmatched : 0);
    setIncoming(next);
    setPreviewPage(0);
    setBase(document);
    setChoices(defaultChoices(document, next));
    setMessage('');
  };
  useEffect(() => {
    if (networkPreview) stage(networkPreview); else if (network) clearIncoming();
  }, [networkPreview, tab]);
  useEffect(() => { if (tab === 'embedded') clearIncoming(); }, [sourceAssetId]);
  useEffect(() => setDismissed(false), [tab, selected?.candidate.id, selected?.error]);
  const parse = (content: string, kind: Exclude<LyricFormat, 'ass'>) => {
    try {
      if (kind === 'sug') {
        const inspected = inspectSugFile(content);
        const roles = { ...inspected.defaultRoles };
        const built = buildSugDocument(inspected, roles);
        stage(built.document, {
          incomplete: built.incompleteCheckpoints,
          inspect: inspected.isMultitrack ? inspected : null,
          roles: inspected.isMultitrack ? roles : {},
          unmatched: built.unmatchedAttachments,
        });
      } else {
        stage(importLyricFile(content, kind));
      }
    } catch (e) {
      clearIncoming();
      setMessage(errorMessage(e));
    }
  };
  const changeSugRole = (trackId: string, role: SugTrackRole) => {
    if (!sugInspect) return;
    const nextRoles = { ...sugRoles, [trackId]: role };
    const built = buildSugDocument(sugInspect, nextRoles);
    setSugRoles(nextRoles);
    setIncoming(built.document);
    setSugIncomplete(built.incompleteCheckpoints);
    setSugUnmatched(built.unmatchedAttachments);
    setPreviewPage(0);
    setMessage('');
  };
  const open = async (file: File) => {
    const serial = ++request.current; clearIncoming(); setMessage(describeMessage('common.reading'));
    try {
      const kind = detectLyricFormat(file.name);
      if (kind === 'ass') throw new MessageError(describeMessage('acquire.assExportOnly'));
      const content = kind === 'krc' ? await decodeKrcFile(file) : await file.text();
      if (serial === request.current) parse(content, kind);
    } catch (e) { if (serial === request.current) setMessage(errorMessage(e)); }
  };
  const sugMainLines = sugInspect
    ? sugInspect.tracks
        .filter(track => (sugRoles[track.id] ?? 'ignore') === 'main')
        .reduce((count, track) => count + track.previewLines.filter(line => line.words.some(word => word.text.length > 0)).length, 0)
    : 0;
  const sugHasAttachments = sugInspect
    ? sugInspect.tracks.some(track => {
        const role = sugRoles[track.id] ?? 'ignore';
        return role === 'translation' || role === 'romanization';
      })
    : false;
  const sugMissingMain = Boolean(sugInspect && sugMainLines === 0);
  const confirm = () => {
    if (!incoming || sugMissingMain) return;
    if (base !== document) { setBase(document); setChoices(defaultChoices(document, incoming)); setMessage(describeMessage('acquire.changed')); return; }
    const editing = createProjectEditing();
    applyBackgroundDefaults({...incoming, lines: []}, incoming, editing, backgroundDefaults());
    try { apply({ type: 'replace-document', editing, document: { ...incoming, metadata: selectedMetadata(base, incoming, choices) } }); clearIncoming(); store.cancelAll(); onImported(); }
    catch (e) { setMessage(errorMessage(e)); }
  };
  return <div className={styles.page}>
    <section className={styles.pane}><h2>{t('editor.acquire')}</h2><div className={styles.tabs} role="tablist" aria-label={t('acquire.source')}>
      {[['netease',t('source.netease')],['qqmusic',t('source.qq')],['kugou',t('source.kugou')],['amll','AMLL DB'],['embedded', t('source.embedded')], ['file', t('source.file')], ['text', t('source.text')]].map(([id, label]) => <button data-role="secondary" key={id} role="tab" aria-selected={tab === id} onClick={() => { ++request.current; store.setTab(id as typeof tab); clearIncoming(); setMessage(''); }}>{label}</button>)}
    </div>
      {isBrowserRuntime && (network || tab === 'embedded') && <DesktopOnlyNotice/>}
      {!isBrowserRuntime && network && <NetworkLyrics store={store} searchConditions={searchConditions} key={tab} source={tab as Source} document={document} apply={apply} />}
      {!isBrowserRuntime && tab === 'embedded' && <EmbeddedLyrics projectId={projectId} sourceAssetId={sourceAssetId} onPreview={parse} />}
      {tab === 'file' && <><button data-role="secondary" onClick={() => fileInput.current?.click()}>{t('acquire.chooseFile')}</button><input ref={fileInput} hidden type="file" accept=".ttml,.xml,.txt,.lrc,.elrc,.eslrc,.qrc,.krc,.yrc,.lys,.sug" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void open(file); }} /></>}
      {tab === 'text' && <><label>{t('acquire.textFormat')}<Select value={format} onChange={e => { setFormat(e.target.value as typeof format); clearIncoming(); }}>{['txt','ttml','lrc','elrc','eslrc','qrc','krc','yrc','lys','sug'].map(id => <option key={id}>{id}</option>)}</Select></label><textarea aria-label={t('acquire.textInput')} value={text} onChange={e => { setText(e.target.value); clearIncoming(); }} /><button data-role="secondary" onClick={() => parse(text, format)}>{t('acquire.previewText')}</button></>}
      {message && <p role="status">{message}</p>}
    </section>
    <section className={styles.pane}><h2>{t('acquire.previewImport')}</h2>
      {selected && selected.error && !dismissed && <div className={styles.previewError} role="status"><span>{t(checkLabels[selected.status])}：{(isMessage(selected.error)?formatMessage(selected.error):selected.error).slice(0,160)}</span><IconButton icon="close" data-role="secondary" label={t('acquire.dismissCandidate')} onClick={()=>setDismissed(true)}/></div>}
      {selected && ['pending','fetching','parsing'].includes(selected.status) && <p role="status">{t(checkLabels[selected.status])}…</p>}
      {incoming ? <>
      {!!importedWarnings.get(incoming)?.length&&<div className={styles.previewError} role="status"><ul>{importedWarnings.get(incoming)!.map(warning=><li key={warning.key}>{t(warning.key,{count:warning.count})}</li>)}</ul></div>}
      {sugIncomplete!==null&&<p className={styles.hint}>{t('acquire.sugTiming',{count:sugIncomplete,missing:incoming.lines.flatMap(line=>line.words.flatMap(word=>[word,...word.rubyUnits])).filter(item=>item.beginMs===null||item.endMs===null).length+ [...incoming.translationTracks,...incoming.romanizationTracks].flatMap(track=>track.contents.flatMap(content=>content.kind==='timed'?content.units:[])).filter(item=>item.beginMs===null||item.endMs===null).length})}</p>}
      {sugUnmatched > 0 && <p className={styles.sugWarning} role="status">{t('acquire.sugUnmatched', { count: sugUnmatched })}</p>}
      {sugMissingMain && <p className={styles.sugBlocking} role="status">{t(sugHasAttachments ? 'acquire.sugNeedMainForAttachments' : 'acquire.sugNeedMain')}</p>}
      {sugInspect ? (
        <div className={styles.sugTracks}>
          {sugInspect.tracks.map(track => {
            const role = sugRoles[track.id] ?? 'ignore';
            const ignored = role === 'ignore';
            return (
              <section key={track.id} className={styles.sugTrack} data-ignored={ignored || undefined}>
                <header className={styles.sugTrackHeader}>
                  <div className={styles.sugTrackMeta}>
                    <strong className={styles.sugTrackName}>{track.name}</strong>
                    <span className={styles.sugTrackId}>{track.id}</span>
                    <span className={styles.sugTrackCount}>{t('editor.lineCount', { count: track.previewLines.length })}</span>
                  </div>
                  <Select
                    aria-label={t('acquire.sugTrackRole', { name: track.name })}
                    value={role}
                    onChange={event => changeSugRole(track.id, event.target.value as SugTrackRole)}
                  >
                    <option value="main">{t('acquire.sugRoleMain')}</option>
                    <option value="background">{t('acquire.sugRoleBackground')}</option>
                    <option value="translation">{t('acquire.sugRoleTranslation')}</option>
                    <option value="romanization">{t('acquire.sugRoleRomanization')}</option>
                    <option value="ignore">{t('acquire.sugRoleIgnore')}</option>
                  </Select>
                </header>
                {!ignored && (
                  <div className={styles.sugTrackBody}>
                    {track.previewLines.length === 0 ? (
                      <p className={styles.hint}>{t('acquire.sugEmptyTrack')}</p>
                    ) : (
                      track.previewLines.map(line => (
                        <p key={line.id}>
                          {line.words.map(word => word.rubyUnits.length ? <ruby key={word.id}>{word.text}<rt>{word.rubyUnits.map(u => u.reading).join('')}</rt></ruby> : word.text)}
                        </p>
                      ))
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <>
          <div className={styles.preview}>{incoming.lines.slice(previewPage * 100, (previewPage + 1) * 100).map(line => <p key={line.id}>{line.words.map(word => word.rubyUnits.length ? <ruby key={word.id}>{word.text}<rt>{word.rubyUnits.map(u => u.reading).join('')}</rt></ruby> : word.text)}{translationsForLine(incoming, line.id).map((t, i) => <small key={i}>{translationText(t)}</small>)}{incoming.romanizationTracks.flatMap(track => track.contents.filter(c => c.lineId === line.id).map(c => <small key={c.id}>{c.kind === 'plain' ? c.text : c.units.map(u => u.text).join('')}</small>))}</p>)}</div>
          {incoming.lines.length > 100 && <div className={styles.actions}><IconButton icon="back" label={t('common.previousPage')} data-role="secondary" disabled={previewPage === 0} onClick={() => setPreviewPage(p => p - 1)}/><span>{t('acquire.page',{page:previewPage+1,pages:Math.ceil(incoming.lines.length/100)})}</span><IconButton icon="chevron" label={t('common.nextPage')} data-role="secondary" disabled={(previewPage + 1) * 100 >= incoming.lines.length} onClick={() => setPreviewPage(p => p + 1)}/></div>}
        </>
      )}
      <p className={styles.hint}>{t('acquire.metadataHelp')}</p>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>{t('acquire.key')}</th><th>{t('acquire.originalValue')}</th><th>{t('acquire.incomingValue')}</th></tr></thead><tbody>{Object.keys(choices).map(key => <tr key={key}><td>{key}{JSON.stringify(base.metadata[key]) === JSON.stringify(incoming.metadata[key]) && <small className={styles.hint}> {t('acquire.identical')}</small>}</td>{(['current','incoming'] as const).map(side => <td key={side}><button data-role="secondary" aria-label={`${key} ${side === 'current' ? t('acquire.originalValue') : t('acquire.incomingValue')}`} aria-pressed={choices[key] === side} onClick={() => setChoices({ ...choices, [key]: side })}>{(side === 'current' ? base : incoming).metadata[key]?.map((value, i) => <span key={i}>{value}</span>)}</button></td>)}</tr>)}</tbody></table></div>
      <div className={styles.actions}><button data-role="primary" disabled={sugMissingMain} onClick={confirm}>{t('acquire.confirm')}</button><button data-role="secondary" onClick={() => { clearIncoming(); setMessage(''); }}>{t('common.cancel')}</button></div>
    </> : null}</section>
  </div>;
}

const t=i18n.t.bind(i18n);
