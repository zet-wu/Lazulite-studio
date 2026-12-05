import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { VocalResult } from '../adapters/http/client';
import { pitchApi, type PitchLanguage } from '../adapters/http/pitch';
import { errorMessage } from '../domain/messages';
import { formatMessage } from '../i18n';
import { BooleanField } from '../shared/Controls';
import { SettingField } from '../shared/SettingsFields';
import { Select } from '../shared/Select';
import { SettingsDialog } from './editor/SettingsDialog';
import { usePitchModels, resolvePitchModel } from './usePitchModels';

export function PitchAnalysisDialog({projectId, assetId, tracks, close}: {projectId:string; assetId:string; tracks:VocalResult[]; close:()=>void}) {
  const {t} = useTranslation();
  const cache = useQueryClient();
  const {catalog, preference} = usePitchModels();
  const [selection,setSelection] = useState(tracks.map(item => item.id));
  const [modelChoice,setModelChoice] = useState(preference);
  const [language,setLanguage] = useState<PitchLanguage | ''>('');
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const model = resolvePitchModel(catalog.data,modelChoice);
  const submit = async () => {
    setBusy(true); setError('');
    try {
      await pitchApi.createJob(projectId,{asset_id:assetId,vocal_result_ids:selection,model_id:model!.id,language:language || null});
      await cache.invalidateQueries({queryKey:['vocal-jobs',projectId]});
      close();
    } catch(cause) {setError(formatMessage(errorMessage(cause)));}
    finally {setBusy(false);}
  };
  return <SettingsDialog title={t('pitch.analyze')} closeDisabled={busy} close={close} feedback={error ? {id:'pitch-submit',text:error,dismissible:false} : !model ? {id:'pitch-model',text:t('pitch.modelUnavailable'),role:'status',dismissible:false} : null} actions={<><button data-role="secondary" disabled={busy} onClick={close}>{t('common.cancel')}</button><button data-role="primary" disabled={busy || !selection.length || !model} onClick={()=>void submit()}>{t('pitch.analyze')}</button></>}>
    {tracks.map(item=><BooleanField key={item.id} label={t(item.track_role==='backing'?'media.backing':'media.vocals')} disabled={busy} checked={selection.includes(item.id)} onChange={checked=>setSelection(current=>checked?[...current,item.id]:current.filter(id=>id!==item.id))}/>)}
    <SettingField label={t('pitch.modelSelect')}><Select value={modelChoice} disabled={busy} onChange={event=>{setModelChoice(event.target.value);setLanguage('');}}><option value="auto">{t('pitch.autoModel')}</option>{catalog.data?.items.map(item=><option key={item.id} value={item.id} disabled={item.status!=='ready'}>{item.name}</option>)}</Select></SettingField>
    <SettingField label={t('pitch.languageSelect')}><Select value={language} disabled={busy} onChange={event=>setLanguage(event.target.value as PitchLanguage | '')}><option value="">{t('pitch.autoLanguage')}</option>{model?.languages.map(value=><option key={value} value={value}>{value}</option>)}</Select></SettingField>
  </SettingsDialog>;
}
