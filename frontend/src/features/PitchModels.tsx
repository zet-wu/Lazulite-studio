import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pitchApi, type PitchModels as PitchModelsCatalog } from '../adapters/http/pitch';
import { usePreference } from '../adapters/studio-preferences';
import { errorMessage } from '../domain/messages';
import { formatMessage } from '../i18n';
import { IconButton } from '../shared/Controls';
import { SettingField } from '../shared/SettingsFields';
import fields from '../shared/settings-fields.module.css';
import styles from './alignment.module.css';
import { SettingsPanel } from './editor/SettingsDialog';

export function PitchModels({onDownload,directoryLocked=false}:{onDownload?:()=>void;directoryLocked?:boolean}={}) {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const [preference, select] = usePreference('studio:pitch-model', 'auto');
  const selected = ['small','medium','large'].includes(preference) ? `GAME-1.0-${preference}` : preference;
  const directoryId = useId();
  const [catalog, setCatalog] = useState<PitchModelsCatalog | null>(null);
  const tabStop = selected === 'auto' || catalog?.items.some(item => item.id === selected && item.status === 'ready') ? selected : 'auto';
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  const refresh = async (syncDraft = false) => {
    setBusy(true);
    setError('');
    try {
      const value = await pitchApi.models(true);
      setCatalog(value);
      cache.setQueryData(['pitch-models'], value);
      if (syncDraft || !catalog) setDraft(value.directory);
    } catch (cause) {
      setError(formatMessage(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let alive = true;
    void pitchApi
      .models(true)
      .then((value) => {
        if (!alive) return;
        setCatalog(value);
        setDraft(value.directory);
        cache.setQueryData(['pitch-models'], value);
      })
      .catch((cause) => {
        if (alive) setError(formatMessage(errorMessage(cause)));
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [cache]);

  const updateDirectory = async (path: string | null) => {
    setBusy(true);
    setError('');
    try {
      const value = await pitchApi.directory(path === null ? null : path.trim());
      setCatalog(value);
      setDraft(value.directory);
      cache.setQueryData(['pitch-models'], value);
    } catch (cause) {
      setError(formatMessage(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPanel
      embedded
      title={t('pitch.models')}
      feedback={error ? { id: 'pitch-models-error', text: error, onDismiss: () => setError('') } : null}
      close={() => undefined}
      headerActions={
        <>{onDownload&&<IconButton icon="download" data-role="secondary" data-model-download-category="pitch" label={t('downloads.open')} onClick={onDownload}/>}<IconButton
          icon="refresh"
          data-role="secondary"
          label={t('alignment.refreshModels')}
          disabled={busy}
          onClick={() => void refresh(false)}
        /></>
      }
    >
      {directoryLocked&&<small className={styles.description}>{t('downloads.directoryBusy')}</small>}
      {catalog?.editable ? (
        <>
          <SettingField stacked label={t('alignment.directory')}>
            <input
              id={directoryId}
              name="pitch-model-directory"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              disabled={busy||directoryLocked}
              title={draft}
            />
          </SettingField>
          <div className={styles.directoryActions}>
            <button data-role="primary" disabled={busy || directoryLocked || !draft.trim()} onClick={() => void updateDirectory(draft)}>
              {t('alignment.applyDirectory')}
            </button>
            <button data-role="secondary" disabled={busy||directoryLocked} onClick={() => void updateDirectory(null)}>
              {t('alignment.defaultDirectory')}
            </button>
          </div>
        </>
      ) : (
        <div className={styles.directoryRow}>
          <small className={styles.description}>
            {catalog ? t('alignment.directoryServer') : t('alignment.checkingModels')}
          </small>
        </div>
      )}

      <div className={fields.cards} role="radiogroup" aria-label={t('pitch.models')} onKeyDown={event=>{
        if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
        const choices=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        const index=choices.indexOf(event.target as HTMLButtonElement);
        if(index < 0) return;
        event.preventDefault();
        const next=choices[(index+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1)+choices.length)%choices.length]; next.focus(); next.click();
      }}>
        {[{id:'auto',name:t('pitch.autoModel'),status:'ready'}, ...(catalog?.items ?? [])].map(item=><button key={item.id} type="button" data-role="secondary" role="radio" aria-checked={selected===item.id} tabIndex={tabStop===item.id?0:-1} disabled={busy || item.status!=='ready'} className={`${fields.card} ${styles.vocalChoice}`} onClick={()=>select(item.id)}>
          <strong>{item.name}</strong><small>{t(item.status==='ready'?'alignment.structureReady':'pitch.modelMissing')}</small>
        </button>)}
      </div>
    </SettingsPanel>
  );
}
