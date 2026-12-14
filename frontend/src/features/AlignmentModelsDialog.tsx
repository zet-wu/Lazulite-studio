import {useQueryClient} from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { alignmentApi, type AlignmentCatalog } from '../adapters/http/alignment';
import { SettingsPanel } from './editor/SettingsDialog';
import { IconButton } from '../shared/Controls';
import {SettingField} from '../shared/SettingsFields';
import fields from '../shared/settings-fields.module.css';
import styles from './alignment.module.css';

export function AlignmentModelsDialog({close, returnFocus, embedded, onDownload, directoryLocked=false}: {onDownload?:()=>void;directoryLocked?:boolean;close:()=>void; returnFocus?:()=>HTMLElement|null; embedded?:boolean}) {
  const {t}=useTranslation();
  const cache=useQueryClient();
  const directoryId=useId();
  const [catalog,setCatalog]=useState<AlignmentCatalog|null>(null);
  const [draft,setDraft]=useState(''),[busy,setBusy]=useState(true),[error,setError]=useState('');
  useEffect(()=>{
    let alive=true;
    void alignmentApi.models().then(value=>{if(alive){setCatalog(value);setDraft(value.directory);}})
      .catch(e=>{if(alive)setError((e as Error).message);}).finally(()=>{if(alive)setBusy(false);});
    return()=>{alive=false;};
  },[]);
  const run=async(path?:string|null)=>{
    setBusy(true);setError('');
    try {const value=path===undefined?await alignmentApi.models(true):await alignmentApi.directory(path);setCatalog(value);cache.setQueryData(['alignment-models'],value);if(path!==undefined||!catalog)setDraft(value.directory);}
    catch(e){setError((e as Error).message);}finally{setBusy(false);}
  };
  const refresh=<IconButton icon="refresh" label={t('alignment.refreshModels')} data-role="secondary" disabled={busy} onClick={()=>void run()}/>;
  return <SettingsPanel embedded={embedded} title={t('alignment.models')} headerActions={<>{onDownload&&<IconButton icon="download" data-role="secondary" data-model-download-category="alignment" label={t('downloads.open')} onClick={onDownload}/>} {refresh}</>} feedback={(error||catalog?.error)?{id:'alignment-models-error',text:error||catalog!.error!,dismissible:Boolean(error),onDismiss:error?()=>setError(''):undefined}:null} close={close} returnFocus={returnFocus} actions={embedded?undefined:<button data-role="secondary" onClick={close}>{t('common.close')}</button>}>
    {directoryLocked&&<small className={styles.description}>{t('downloads.directoryBusy')}</small>}
    {catalog?.editable?<>
      <SettingField stacked label={t('alignment.directory')}><input id={directoryId} value={draft} onChange={e=>setDraft(e.target.value)} disabled={busy||directoryLocked} title={draft}/></SettingField>
      <div className={styles.directoryActions}><button data-role="primary" disabled={busy||directoryLocked} onClick={()=>void run(draft)}>{t('alignment.applyDirectory')}</button><button data-role="secondary" disabled={busy||directoryLocked} onClick={()=>void run(null)}>{t('alignment.defaultDirectory')}</button></div>
    </>:<div className={styles.directoryRow}><small className={styles.description}>{catalog?t('alignment.directoryServer'):t('alignment.checkingModels')}</small></div>}
    {catalog&&!catalog.items.some(item=>item.status==='ready')&&<p>{t('alignment.noModels')}</p>}
    <ul className={fields.cards}>{catalog?.items.map(item=><li className={fields.card} key={item.id ?? item.directory_name ?? item.name}>
      <div><strong>{item.label ?? item.name}</strong>{item.version&&<> · {item.version}</>}</div>
      <small role={item.status==='ready'?undefined:'alert'} className={item.status==='ready'?styles.description:styles.modelError}>{item.status==='ready'?t('alignment.structureReady'):item.reason}</small>
    </li>)}</ul>
  </SettingsPanel>;
}
