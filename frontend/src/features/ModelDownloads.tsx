import {useEffect,useMemo,useRef,useState} from 'react';
import {isBrowserRuntime} from '../adapters/runtime';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useTranslation} from 'react-i18next';
import {activeDownload,modelDownloadsApi,type ModelDownloadCatalog} from '../adapters/http/model-downloads';
import {IconButton} from '../shared/Controls';
import {SettingsPanel} from './editor/SettingsDialog';
import fields from '../shared/settings-fields.module.css';
import styles from './model-downloads.module.css';

const groupLabels = {alignment:'alignment.models',vocal:'vocal.models',pitch:'pitch.models'} as const;

export function useModelDownloads(enabled=true,poll=false) {
  return useQuery({queryKey:['model-downloads'],queryFn:modelDownloadsApi.catalog,enabled,
    refetchInterval:poll?query=>query.state.data?.tasks.some(activeDownload)?1000:false:false});
}

export function ModelDownloads({catalog,initialGroup,returnToModels}:{catalog:ModelDownloadCatalog;initialGroup?:string;returnToModels:(category?:string)=>void}) {
  const {t,i18n}=useTranslation();
  const numberFormat=useMemo(()=>new Intl.NumberFormat(i18n.language,{minimumFractionDigits:1,maximumFractionDigits:1}),[i18n.language]);
  const formatBytes=(bytes:number)=>`${numberFormat.format(bytes/1024**2)}\u00a0MB`;
  const cache=useQueryClient();
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const root=useRef<HTMLDivElement>(null);
  const focused=useRef(false);
  const previousStates=useRef(new Map(catalog.tasks.map(task=>[task.id,task.status])));
  const [announcement,setAnnouncement]=useState('');
  useEffect(()=>{
    const changed=catalog.tasks.filter(task=>['completed','failed','cancelled'].includes(task.status)&&previousStates.current.get(task.id)!==task.status);
    if(changed.length)setAnnouncement(changed.map(task=>t('downloads.outcome',{name:catalog.groups.flatMap(group=>group.packages).find(pkg=>pkg.id===task.package_id)?.name??task.package_id,state:t(`downloads.state.${task.status}`)})).join('; '));
    previousStates.current=new Map(catalog.tasks.map(task=>[task.id,task.status]));
  },[catalog.tasks,catalog.groups,t]);
  useEffect(()=>{
    if(!focused.current && initialGroup){root.current?.querySelector<HTMLElement>(`[data-category="${initialGroup}"] h3`)?.focus();focused.current=true;}
  },[initialGroup]);
  const enqueue=async(ids:string[])=>{
    setBusy(true);setError('');
    try{
      const response=await modelDownloadsApi.enqueue(ids);
      const errors=response.items.filter(item=>item.status==='failed');
      if(errors.length)setError(errors.map(item=>`${catalog.groups.flatMap(group=>group.packages).find(p=>p.id===item.package_id)?.name ?? item.package_id}: ${item.error}`).join('\n'));
      await cache.invalidateQueries({queryKey:['model-downloads']});
    }catch(cause){setError((cause as Error).message);}finally{setBusy(false);}
  };
  const cancel=async(identity:string)=>{
    try{await modelDownloadsApi.cancel(identity);await cache.invalidateQueries({queryKey:['model-downloads']});}
    catch(cause){setError((cause as Error).message);}
  };
  const pending=catalog.groups.flatMap(g=>g.packages).filter(p=>catalog.default_package_ids.includes(p.id)&&p.status==='missing'&&p.url&&!catalog.tasks.some(task=>task.package_id===p.id&&activeDownload(task)));
  return <SettingsPanel embedded hideTitle title={t('settings.modelDownloads')} close={()=>undefined}
    feedback={error?{id:'model-download-error',text:error,onDismiss:()=>setError('')}:null}>
    <div className={fields.actions}><IconButton icon="back" data-role="secondary" label={t('downloads.returnModels')} onClick={()=>returnToModels(initialGroup)}/><IconButton icon="refresh" data-role="secondary" label={t('alignment.refreshModels')} onClick={()=>{
      for(const key of ['model-downloads','alignment-models','vocal-models','pitch-models','capabilities','runtime-devices'])void cache.invalidateQueries({queryKey:[key]});
    }}/></div>
    <span role="status" className={styles.announcement}>{announcement}</span>
    <div ref={root} className={styles.groups}>
      {!catalog.can_install&&<p className={styles.note}>{catalog.reason}</p>}
      {catalog.groups.map(group=><section key={group.id} data-category={group.id} className={`${fields.group} ${styles.section}`}>
        <h3 tabIndex={-1}>{t(groupLabels[group.id as keyof typeof groupLabels])}</h3>
        <div className={styles.directory}>
          <span className={styles.path} title={group.directory}>{group.directory||t('downloads.noDirectory')}</span>
          {group.directory&&<IconButton icon="copy" data-role="inline" label={t('downloads.copyPath')} onClick={()=>{void navigator.clipboard.writeText(group.directory).catch(cause=>setError((cause as Error).message));}}/>}
          <button data-role="inline" onClick={()=>returnToModels(group.id)}>{t('downloads.directorySettings')}</button>
        </div>
        {group.id==='alignment'&&<div className={styles.batch}>
          <button data-role="primary" disabled={busy||!catalog.can_install||!pending.length} onClick={()=>void enqueue(pending.map(p=>p.id))}>{t('downloads.japaneseDefaults')}</button>
          {pending.length>0&&<small>{t('downloads.pending',{count:pending.length,size:formatBytes(pending.reduce((sum,p)=>sum+(p.size??0),0))})}: {pending.map(p=>p.name).join(', ')}</small>}
        </div>}
        <ul className={`${fields.cards} ${styles.list}`}>{group.packages.map(pkg=>{
          const task=catalog.tasks.filter(item=>item.package_id===pkg.id&&item.directory===group.target_directory).at(-1);
          const active=task&&activeDownload(task);
          const state=active?(!task.can_cancel&&task.status!=='installing'?'cancelling':task.status):pkg.status==='installed'?'installed':task?.status==='failed'||task?.status==='cancelled'?task.status:pkg.status;
          return <li key={pkg.id} className={`${fields.card} ${styles.package}`}>
            <div className={styles.header}><strong>{pkg.name}</strong><small>{pkg.version}</small>
              {!active&&pkg.status!=='installed'&&!pkg.bundled&&pkg.url&&<IconButton icon={task?.status==='failed'?'refresh':'download'} data-role="secondary" label={t(task?.status==='failed'?'downloads.retry':'downloads.download',{name:pkg.name})} disabled={busy||!catalog.can_install||pkg.status==='invalid'} onClick={()=>void enqueue([pkg.id])}/>}
              {active&&<IconButton icon="close" data-role="secondary" label={t('downloads.cancel',{name:pkg.name})} disabled={!task.can_cancel} onClick={()=>void cancel(task.id)}/>}
            </div>
            <div className={styles.details}><span>{t(`downloads.state.${state}`)}</span><span>{pkg.bundled?t('downloads.bundled'):pkg.size!==null?formatBytes(pkg.size):t('downloads.manual')}</span></div>
            {active&&(task.total_bytes>0
              ?<><progress aria-label={t('downloads.progress',{name:pkg.name})} max={task.total_bytes} value={task.received_bytes}/><small>{formatBytes(task.received_bytes)} / {formatBytes(task.total_bytes)}</small></>
              :<progress aria-label={t('downloads.progress',{name:pkg.name})}/>)}
            {(pkg.reason||(pkg.status!=='installed'&&task?.error?.message))&&<small className={styles.error}>{pkg.reason||task?.error?.message}</small>}
            {pkg.bundled&&pkg.status!=='installed'&&<small>{t('downloads.bundledMissing')}</small>}
            {pkg.id===catalog.recommended_pitch_package_id&&<small>{t('downloads.recommended')}</small>}
          </li>;
        })}</ul>
      </section>)}
    </div>
  </SettingsPanel>;
}

// Keep downloads observable when settings close, and refresh open model selectors on completion.
export function ModelDownloadMonitor() {
  const query=useModelDownloads(!isBrowserRuntime,true);
  const cache=useQueryClient();
  const finished=useRef(new Set<string>());
  useEffect(()=>{
    const completed=query.data?.tasks.filter(task=>task.status==='completed'&&!finished.current.has(task.id))??[];
    if(!completed.length)return;
    completed.forEach(task=>finished.current.add(task.id));
    for(const key of ['alignment-models','vocal-models','pitch-models','capabilities','runtime-devices'])void cache.invalidateQueries({queryKey:[key]});
  },[query.data,cache]);
  return null;
}
