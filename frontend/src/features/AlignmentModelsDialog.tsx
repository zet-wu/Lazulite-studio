import {useQuery,useQueryClient} from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { alignmentApi } from '../adapters/http/alignment';
import { SettingsPanel } from './editor/SettingsDialog';
import { IconButton } from '../shared/Controls';
import {SettingField} from '../shared/SettingsFields';
import fields from '../shared/settings-fields.module.css';
import styles from './alignment.module.css';

export function AlignmentModelsDialog({close, returnFocus, embedded, onDownload, directoryLocked=false}: {onDownload?:()=>void;directoryLocked?:boolean;close:()=>void; returnFocus?:()=>HTMLElement|null; embedded?:boolean}) {
  const {t}=useTranslation();
  const cache=useQueryClient();
  const directoryId=useId();
  const query=useQuery({queryKey:['alignment-models'],queryFn:()=>alignmentApi.models(),staleTime:0});
  const catalog=query.data??null;
  const [draft,setDraft]=useState<string|null>(null);
  const [mutating,setMutating]=useState(false),[error,setError]=useState('');
  const [dismissedAt,setDismissedAt]=useState(0);
  const busy=mutating||query.isFetching;
  const draftValue=draft??catalog?.directory??'';
  const queryError=query.isError&&query.errorUpdatedAt!==dismissedAt?(query.error as Error).message:'';
  const run=async(path?:string|null)=>{
    setMutating(true);setError('');
    try {const value=path===undefined?await alignmentApi.models(true):await alignmentApi.directory(path);cache.setQueryData(['alignment-models'],value);if(path!==undefined)setDraft(null);}
    catch(e){setError((e as Error).message);}finally{setMutating(false);}
  };
  const refresh=<IconButton icon="refresh" label={t('alignment.refreshModels')} data-role="secondary" disabled={busy} onClick={()=>void run()}/>;
  const feedbackText=error||queryError||catalog?.error||'';
  const dismissibleError=Boolean(error||queryError);
  return <SettingsPanel embedded={embedded} title={t('alignment.models')} headerActions={<>{onDownload&&<IconButton icon="download" data-role="secondary" data-model-download-category="alignment" label={t('downloads.open')} onClick={onDownload}/>} {refresh}</>} feedback={feedbackText?{id:'alignment-models-error',text:feedbackText,dismissible:dismissibleError,onDismiss:dismissibleError?()=>{if(error)setError('');else setDismissedAt(query.errorUpdatedAt);}:undefined}:null} close={close} returnFocus={returnFocus} actions={embedded?undefined:<button data-role="secondary" onClick={close}>{t('common.close')}</button>}>
    {directoryLocked&&<small className={styles.description}>{t('downloads.directoryBusy')}</small>}
    {catalog?.editable?<>
      <SettingField stacked label={t('alignment.directory')}><input id={directoryId} value={draftValue} onChange={e=>setDraft(e.target.value)} disabled={busy||directoryLocked} title={draftValue}/></SettingField>
      <div className={styles.directoryActions}><button data-role="primary" disabled={busy||directoryLocked} onClick={()=>void run(draftValue)}>{t('alignment.applyDirectory')}</button><button data-role="secondary" disabled={busy||directoryLocked} onClick={()=>void run(null)}>{t('alignment.defaultDirectory')}</button></div>
    </>:<div className={styles.directoryRow}><small className={styles.description}>{catalog?t('alignment.directoryServer'):t('alignment.checkingModels')}</small></div>}
    {catalog&&!catalog.items.some(item=>item.status==='ready')&&<p>{t('alignment.noModels')}</p>}
    <ul className={fields.cards}>{catalog?.items.map(item=><li className={fields.card} key={item.id ?? item.directory_name ?? item.name}>
      <div><strong>{item.label ?? item.name}</strong>{item.version&&<> · {item.version}</>}</div>
      <small role={item.status==='ready'?undefined:'alert'} className={item.status==='ready'?styles.description:styles.modelError}>{item.status==='ready'?t('alignment.structureReady'):item.reason}</small>
    </li>)}</ul>
  </SettingsPanel>;
}
