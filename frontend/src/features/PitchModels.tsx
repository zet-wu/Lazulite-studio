import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pitchApi, type PitchModels as PitchModelsCatalog } from '../adapters/http/pitch';
import { savePreference } from '../adapters/preferences';
import { errorMessage } from '../domain/messages';
import { formatModelBytes } from '../domain/pitch';
import { formatMessage } from '../i18n';
import { IconButton } from '../shared/Controls';
import { SettingField } from '../shared/SettingsFields';
import fields from '../shared/settings-fields.module.css';
import styles from './alignment.module.css';
import { SettingsPanel } from './editor/SettingsDialog';

export function PitchModels() {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const directoryId = useId();
  const [catalog, setCatalog] = useState<PitchModelsCatalog | null>(null);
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
      await savePreference('pitch.models_dir', path === null ? null : path.trim());
      const value = await pitchApi.models(true);
      setCatalog(value);
      setDraft(value.directory);
      cache.setQueryData(['pitch-models'], value);
    } catch (cause) {
      setError(formatMessage(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  };

  const releaseUrl = catalog?.items[0]?.release_url ?? 'https://github.com/openvpi/GAME/releases/tag/v1.0.0';

  return (
    <SettingsPanel
      embedded
      title={t('pitch.models')}
      feedback={error ? { id: 'pitch-models-error', text: error, onDismiss: () => setError('') } : null}
      close={() => undefined}
      headerActions={
        <IconButton
          icon="refresh"
          data-role="secondary"
          label={t('alignment.refreshModels')}
          disabled={busy}
          onClick={() => void refresh(false)}
        />
      }
    >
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
              disabled={busy}
              title={draft}
            />
          </SettingField>
          <div className={styles.directoryActions}>
            <button data-role="primary" disabled={busy || !draft.trim()} onClick={() => void updateDirectory(draft)}>
              {t('alignment.applyDirectory')}
            </button>
            <button data-role="secondary" disabled={busy} onClick={() => void updateDirectory(null)}>
              {t('alignment.defaultDirectory')}
            </button>
          </div>
        </>
      ) : (
        <div className={styles.directoryRow}>
          <small className={styles.description}>
            {catalog ? t('pitch.directoryServer') : t('alignment.checkingModels')}
          </small>
        </div>
      )}

      <p className={styles.description}>
        {t('pitch.licenseNotice')}{' '}
        <a href={releaseUrl} target="_blank" rel="noopener noreferrer">
          {t('pitch.releaseLink')}
        </a>
      </p>
      <p className={styles.description}>{t('pitch.layoutHint')}</p>

      <ul className={fields.cards}>
        {catalog?.items.map((item) => {
          const recommended = item.id === catalog.recommended_model_id;
          return (
            <li className={fields.card} key={item.id}>
              <div>
                <strong>{item.name}</strong> · {formatModelBytes(item.download_bytes)}
                {recommended && <> · {t('pitch.recommended')}</>}
              </div>
              <small
                role={item.status === 'ready' ? undefined : 'alert'}
                className={item.status === 'ready' ? styles.description : styles.modelError}
              >
                {item.status === 'ready'
                  ? `${t('alignment.structureReady')}${item.languages.length ? ` · ${item.languages.join(', ')}` : ''}`
                  : item.reason || t('pitch.modelMissing')}
              </small>
            </li>
          );
        })}
      </ul>
    </SettingsPanel>
  );
}
