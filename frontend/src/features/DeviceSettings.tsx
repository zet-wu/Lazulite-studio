import {SettingToggle} from '../shared/SettingsFields';
import fields from '../shared/settings-fields.module.css';
import {usePreference} from '../adapters/studio-preferences';
import { message as describeMessage, MessageError, errorMessage } from '../domain/messages';
import { useMessageText } from '../shared/useMessageText';
import { i18n } from '../i18n';
import { useTranslation } from 'react-i18next';
import { IconButton } from '../shared/Controls';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { studioApi, requestHeaders } from '../adapters/http/client';
import { savePreference } from '../adapters/preferences';

export function DeviceSettings({embedded=false}:{embedded?:boolean}) {
  useTranslation();
  const session = useQuery({ queryKey: ['session'], queryFn: studioApi.getSession });
  const runtime = useQuery({ queryKey: ['runtime'], enabled: session.data?.mode === 'local', queryFn: async () => {
    const response = await fetch('/api/v1/runtime', { headers: requestHeaders() });
    if (!response.ok) throw new MessageError(describeMessage('settings.modeFailed'));
    return await response.json() as { target?: string };
  } });
  const [compute] = usePreference('device.compute', 'auto');
  const [error, setError] = useMessageText(''), [saving, setSaving] = useState(false);
  if (session.isError || runtime.isError) return <p role="alert">{t('settings.devicesFailed')}<IconButton icon="refresh" label={t('settings.retryDevices')} data-role="secondary" onClick={() => { void session.refetch(); void runtime.refetch(); }}/></p>;
  if (!session.data || (session.data.mode === 'local' && !runtime.data)) return <p role="status">{t('settings.loadingDevices')}</p>;
  if (session.data.mode !== 'local') return <p>{t('settings.serviceDevices')}</p>;
  const cpuOnly = runtime.data?.target === 'windows-x64-cpu';
  return <div className={fields.group}>
    <SettingToggle label={t('settings.gpuAcceleration')} disabled={saving || cpuOnly} checked={!cpuOnly && compute === 'auto'} onChange={async enabled => {
      setSaving(true); setError('');
      try { await savePreference('device.compute', enabled ? 'auto' : 'cpu'); }
      catch (cause) { setError(errorMessage(cause)); }
      finally { setSaving(false); }
    }} />
    {cpuOnly && <p>{t('settings.cpuPackage')}</p>}
    {error && !embedded && <p role="alert">{error}</p>}
  </div>;
}

const t=i18n.t.bind(i18n);
