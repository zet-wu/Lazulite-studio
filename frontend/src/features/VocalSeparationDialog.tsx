import {useEffect, useState, useId} from 'react';
import {useQuery} from '@tanstack/react-query';
import {useTranslation} from 'react-i18next';
import {apiJson, type VocalResult} from '../adapters/http/client';
import type {JobRequest, VocalOptions} from '../adapters/http/jobs';
import {preferences, scopedSessionKey} from '../adapters/preferences';
import type {AlignmentCatalog} from '../adapters/http/alignment';
import {Select} from '../shared/Select';
import {SettingField, SettingToggle} from '../shared/SettingsFields';
import {SettingsDialog} from './editor/SettingsDialog';
import {deviceSummary} from './task-messages';
import fields from '../shared/settings-fields.module.css';
import styles from './vocal.module.css';

export function VocalSeparationDialog({projectId, results, busy, error, close, start}: {projectId:string; results:VocalResult[]; busy:boolean; error:string; close:()=>void; start:(options:VocalOptions)=>Promise<boolean>}) {
  const {t}=useTranslation();
  const weightId=useId(),weightErrorId=useId();
  const storageKey=scopedSessionKey(`studio-vocal-options:${projectId}`);
  const [options,setOptions]=useState<VocalOptions>(()=>{
    const stored=localStorage.getItem(storageKey);
    return stored ? JSON.parse(stored) : {model_id:preferences.getItem('studio:vocal-model') ?? 'demucs',extract_backing:false,backing_lead_model:'bs-karaoke',backing_vocal_model:'demucs',backing_stft_mid:true,backing_mid_weight:1,force_separation:false};
  });
  const [weight,setWeight]=useState(String(options.backing_mid_weight));
  const catalog=useQuery({queryKey:['vocal-models'],queryFn:()=>apiJson<AlignmentCatalog & {devices:JobRequest['devices']}>('/vocal-models?refresh=true')});
  const kinds=[options.model_id,...(options.extract_backing?[options.backing_lead_model,options.backing_vocal_model]:[])];
  const unavailable=kinds.find(kind=>!catalog.data?.items.some(item=>item.id===kind&&item.status==='ready'));
  const reason=catalog.isError ? catalog.error.message : !catalog.data ? t('alignment.checkingModels') : unavailable ? catalog.data.items.find(item=>item.id===unavailable)?.reason ?? t('alignment.modelMissing') : null;
  const ready=!!catalog.data && kinds.every(kind=>catalog.data.items.some(item=>item.id===kind&&item.status==='ready'));
  const invalidWeight=options.extract_backing && options.backing_stft_mid && (!weight.trim()||!Number.isFinite(Number(weight))||Number(weight)<0||Number(weight)>3);
  useEffect(()=>{localStorage.setItem(storageKey,JSON.stringify(options));},[storageKey,options]);
  const choose=<K extends keyof VocalOptions>(key:K,value:VocalOptions[K])=>setOptions(current=>({...current,[key]:value}));
  const model=(key:'model_id'|'backing_lead_model'|'backing_vocal_model',label:string)=><SettingField label={label}><Select aria-label={label} value={options[key]} disabled={busy} onChange={event=>choose(key,event.target.value as VocalOptions[typeof key])}>{['demucs','bs-karaoke'].map(kind=>{const item=catalog.data?.items.find(item=>item.id===kind);return <option key={kind} value={kind}>{kind==='demucs'?'Demucs':'BS Karaoke'}{item&&item.status!=='ready'?` · ${t('alignment.modelMissing')}`:''}</option>;})}</Select></SettingField>;
  const reusable=!options.force_separation && options.extract_backing && results.some(item=>item.track_role==='backing' && item.audio_state==='current' && item.backing_config?.lead_model===options.backing_lead_model && item.backing_config?.vocal_model===options.backing_vocal_model);
  return <SettingsDialog closeDisabled={busy} title={t('vocal.separate')} close={()=>{if(!busy)close();}} feedback={[
    error&&{id:'separation-error',text:error,dismissible:false},
    reason&&{id:'model-status',text:reason,role:'status',dismissible:false},
  ]} actions={<><button data-role="secondary" data-initial-focus disabled={busy} onClick={close}>{t('common.cancel')}</button><button data-role="primary" disabled={busy||!ready||!!invalidWeight} onClick={()=>void start(options).then(ok=>{if(ok)close();})}>{t('vocal.startSeparation')}</button></>}>
    {model('model_id',t('vocal.model'))}
    {catalog.data?.devices&&<small>{deviceSummary(catalog.data.devices)}</small>}
    <SettingToggle label={t('vocal.extractBacking')} checked={options.extract_backing} disabled={busy} onChange={value=>choose('extract_backing',value)}/>
    {options.extract_backing&&<fieldset className={fields.group}><legend>{t('media.backing')}</legend>
      {model('backing_lead_model',t('vocal.backingLeadModel'))}
      {model('backing_vocal_model',t('vocal.backingVocalModel'))}
      <SettingToggle label={t('vocal.stftMid')} checked={options.backing_stft_mid} disabled={busy} onChange={value=>choose('backing_stft_mid',value)}/>
      <div className={fields.field}><div className={fields.row}><label htmlFor={weightId} className={fields.caption}>{t('vocal.midWeight')}</label><span className={styles.midWeight}>
        <input id={weightId} name="backing-mid-weight-range" type="range" min="0" max="3" step="0.1" aria-label={t('vocal.midWeight')} value={options.backing_mid_weight} disabled={busy||!options.backing_stft_mid} onChange={event=>{setWeight(event.target.value);choose('backing_mid_weight',Number(event.target.value));}}/>
        <input name="backing-mid-weight" autoComplete="off" aria-describedby={invalidWeight?weightErrorId:undefined} type="number" min="0" max="3" step="0.1" aria-label={t('vocal.midWeightValue')} aria-invalid={!!invalidWeight} value={weight} disabled={busy||!options.backing_stft_mid} onChange={event=>{setWeight(event.target.value);const value=Number(event.target.value);if(event.target.value.trim()&&Number.isFinite(value)&&value>=0&&value<=3)choose('backing_mid_weight',value);}}/>
      </span></div>{invalidWeight&&<p id={weightErrorId} className={fields.error} role="alert">{t('vocal.midWeightRange')}</p>}</div>
    </fieldset>}
    <SettingToggle label={t('vocal.forceSeparation')} checked={options.force_separation} disabled={busy} onChange={value=>choose('force_separation',value)}/>
    {reusable&&<p role="status">{t('vocal.reuseBacking')}</p>}
  </SettingsDialog>;
}
