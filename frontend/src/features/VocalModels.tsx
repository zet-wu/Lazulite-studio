import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import { type AlignmentCatalog } from '../adapters/http/alignment';
import { apiJson } from '../adapters/http/client';
import {usePreference} from '../adapters/studio-preferences';
import {SettingsPanel} from './editor/SettingsDialog';
import {SettingField} from '../shared/SettingsFields';
import {IconButton} from '../shared/Controls';
import {Icon} from '../shared/Icon';
import fields from '../shared/settings-fields.module.css';
import styles from './alignment.module.css';

export function VocalModels({onDownload,directoryLocked=false}:{onDownload?:()=>void;directoryLocked?:boolean}={}){
  const {t}=useTranslation();
  const cache=useQueryClient();
  const [selected,select]=usePreference('studio:vocal-model','demucs');
  const query=useQuery({queryKey:['vocal-models'],queryFn:()=>apiJson<AlignmentCatalog>('/vocal-models?refresh=true'),staleTime:0});
  const catalog=query.data??null;
  const [draft,setDraft]=useState<string|null>(null);
  const [mutating,setMutating]=useState(false),[error,setError]=useState('');
  const [dismissedAt,setDismissedAt]=useState(0);
  const busy=mutating||query.isFetching;
  const draftValue=draft??catalog?.directory??'';
  const queryError=query.isError&&query.errorUpdatedAt!==dismissedAt?(query.error as Error).message:'';
  const feedbackText=error||queryError;
  const run=async(path?:string|null)=>{
    setMutating(true);setError('');
    try{
      const value=path===undefined
        ? await apiJson<AlignmentCatalog>('/vocal-models?refresh=true')
        : await apiJson<AlignmentCatalog>('/vocal-models/directory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
      cache.setQueryData(['vocal-models'],value);
      if(path!==undefined)setDraft(null);
    }catch(cause){setError((cause as Error).message);}finally{setMutating(false);}
  };
  return <SettingsPanel embedded title={t('vocal.models')} feedback={feedbackText?{id:'vocal-models-error',text:feedbackText,onDismiss:()=>{if(error)setError('');else setDismissedAt(query.errorUpdatedAt);}}:null} close={()=>undefined} headerActions={<>{onDownload&&<IconButton icon="download" data-role="secondary" data-model-download-category="vocal" label={t('downloads.open')} onClick={onDownload}/>}<IconButton icon="refresh" data-role="secondary" label={t('alignment.refreshModels')} disabled={busy} onClick={()=>void run()}/></>}>
    {directoryLocked&&<small className={styles.description}>{t('downloads.directoryBusy')}</small>}
    {catalog?.editable?<><SettingField stacked label={t('alignment.directory')}><input name="vocal-model-directory" autoComplete="off" spellCheck={false} value={draftValue} onChange={e=>setDraft(e.target.value)} disabled={busy||directoryLocked} title={draftValue}/></SettingField><div className={styles.directoryActions}><button data-role="primary" disabled={busy||directoryLocked} onClick={()=>void run(draftValue)}>{t('alignment.applyDirectory')}</button><button data-role="secondary" disabled={busy||directoryLocked} onClick={()=>void run(null)}>{t('alignment.defaultDirectory')}</button></div></>:<div className={styles.directoryRow}><small className={styles.description}>{t('alignment.directoryServer')}</small></div>}
    <div className={fields.cards} role="radiogroup" aria-label={t('vocal.models')} onKeyDown={event=>{
      if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
      const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index=buttons.indexOf(event.target as HTMLButtonElement);
      if(index<0||!buttons.length)return;
      event.preventDefault();const next=buttons[(index+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1)+buttons.length)%buttons.length];next.focus();next.click();
    }}>{catalog?.items.map(item=><button key={item.id} type="button" className={`${fields.card} ${styles.vocalChoice}`} data-role="secondary" role="radio" tabIndex={selected===item.id||!catalog.items.some(row=>row.id===selected&&row.status==='ready')&&item===catalog.items.find(row=>row.status==='ready')?0:-1} aria-checked={selected===item.id} disabled={busy||item.status!=='ready'} onClick={()=>select(item.id!)}>
      <strong>{item.name} {selected===item.id&&<Icon name="check"/>}</strong><small>{t(item.type==='bs-karaoke'?'vocal.lead':'vocal.vocals')} · {item.status==='ready'?t('alignment.structureReady'):item.reason}</small>
    </button>)}</div>
  </SettingsPanel>;
}
