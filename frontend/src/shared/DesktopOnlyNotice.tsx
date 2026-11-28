import { useTranslation } from 'react-i18next';
import { desktopDownloadUrl } from '../adapters/runtime';
import { SettingsDialog } from './SettingsDialog';
import styles from './desktop-only-notice.module.css';

export function DesktopDownloadLink() {
  const { t } = useTranslation();
  return <a data-role="secondary" href={desktopDownloadUrl} target="_blank" rel="noopener noreferrer">{t('demo.download')}</a>;
}

export function DesktopOnlyNotice() {
  const { t } = useTranslation();
  return <section className={styles.notice}>
    <strong>{t('demo.desktopOnly')}</strong>
    <p>{t('demo.desktopHelp')}</p>
    <DesktopDownloadLink />
  </section>;
}

export function DesktopOnlyDialog({ close }: { close: () => void }) {
  const { t } = useTranslation();
  return <SettingsDialog
    compact
    title={t('demo.desktopOnly')}
    close={close}
    actions={<button type="button" data-dialog-close data-role="secondary" data-initial-focus onClick={close}>{t('common.close')}</button>}
  >
    <div className={styles.dialogContent}>
      <p>{t('demo.desktopHelp')}</p>
      <DesktopDownloadLink />
    </div>
  </SettingsDialog>;
}
