import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { createContext, useContext, Children, isValidElement, cloneElement, Fragment, useEffect, useRef, type ReactNode, type ReactElement } from 'react';
import { IconButton } from './Controls';
import { MessageBar, normalizeDialogFeedback, type DialogFeedback } from './MessageBar';
import fields from './settings-fields.module.css';
import styles from './settings-dialog.module.css';

export const DialogEditingLocked = createContext(false);

function lockActions(actions: ReactNode): ReactNode {
  return Children.map(actions, child => {
    if (!isValidElement(child)) return child;
    const element = child as ReactElement<{ children?: ReactNode; disabled?: boolean; 'data-dialog-close'?: boolean }>;
    if (element.type === Fragment) return cloneElement(element, {}, lockActions(element.props.children));
    return element.props['data-dialog-close'] ? element : cloneElement(element, { disabled: true });
  });
}

export type SettingsDialogProps = {
  title: string;
  wide?: boolean;
  compact?: boolean;
  returnFocus?: () => HTMLElement | null;
  subtitle?: string;
  feedback?: DialogFeedback;
  closeDisabled?: boolean;
  actions?: ReactNode;
  close: () => void;
  children: ReactNode;
};

export function SettingsDialog({ title, subtitle, feedback, closeDisabled = false, close, children, actions, returnFocus, wide, compact }: SettingsDialogProps) {
  const { t } = useTranslation();
  const locked = useContext(DialogEditingLocked);
  const ref = useRef<HTMLElement>(null);
  const previous = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const feedbackEntries = normalizeDialogFeedback(feedback);

  useEffect(() => {
    const initial = ref.current?.querySelector<HTMLElement>('[data-initial-focus]');
    if (initial) initial.focus();
    else if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    return () => {
      if (returnFocus) { returnFocus()?.focus(); return; }
      const target = previous.current;
      if (target?.isConnected && !target.matches(':disabled')) target.focus();
      else document.querySelector<HTMLElement>('[data-settings-button]')?.focus();
    };
  }, []);

  const sizeClass = wide ? styles.dialogWide : compact ? styles.dialogCompact : '';

  return createPortal(
    <div className={styles.dialogBackdrop} role="presentation" onMouseDown={(event) => { if (!closeDisabled && event.target === event.currentTarget) close(); }}>
      <section ref={ref} tabIndex={-1} className={`${styles.dialog} ${sizeClass}`.trim()} role="dialog" aria-modal="true" aria-label={title} onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.defaultPrevented) return;
        if (event.key === 'Escape') { event.stopPropagation(); if (!closeDisabled) close(); return; }
        if (event.key !== 'Tab') return;
        const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('a[href], summary, button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? []).filter(item => {
          if (item.matches(':disabled') || !item.getClientRects().length) return false;
          if (!(item instanceof HTMLInputElement) || item.type !== 'radio' || !item.name) return true;
          const group = Array.from(ref.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? []).filter(radio => radio.name === item.name && !radio.disabled);
          return item === (group.find(radio => radio.checked) ?? group[0]);
        });
        if (!items.length) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === items[0] || document.activeElement === ref.current)) { event.preventDefault(); items.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0].focus(); }
      }}>
        <div className={styles.dialogHeader}>
          <h2>{title}</h2>
          {subtitle && <span>{subtitle}</span>}
          <IconButton icon="close" data-role="secondary" disabled={closeDisabled} label={t('settings.closeTitle', { title })} onClick={() => { if (!closeDisabled) close(); }} />
        </div>
        {feedbackEntries.length > 0 && (
          <div className={styles.dialogFeedback} data-dialog-feedback>
            {feedbackEntries.map(entry => <MessageBar key={entry.key} notice={entry.notice} actions={entry.actions} />)}
          </div>
        )}
        <div className={styles.dialogBody} data-dialog-body>
          <fieldset disabled={locked} style={{ display: 'contents' }}>{children}</fieldset>
        </div>
        {actions && <div className={styles.dialogActions} data-dialog-actions>{locked ? lockActions(actions) : actions}</div>}
      </section>
    </div>,
    document.body,
  );
}

/** Reuses setting content in the preferences window without a nested modal. */
export function SettingsPanel({ embedded, headerActions, hideTitle = false, ...props }: SettingsDialogProps & { embedded?: boolean; headerActions?: ReactNode; hideTitle?: boolean }) {
  if (!embedded) {
    return <SettingsDialog {...props}>{headerActions && <div className={fields.actions}>{headerActions}</div>}{props.children}</SettingsDialog>;
  }
  const feedbackEntries = normalizeDialogFeedback(props.feedback);
  return (
    <section className={fields.panel}>
      {!hideTitle && <div className={fields.panelHeader}><h3>{props.title}</h3>{headerActions}</div>}
      {props.subtitle && <p>{props.subtitle}</p>}
      {feedbackEntries.length > 0 && (
        <div className={fields.panelFeedback} data-panel-feedback>
          {feedbackEntries.map(entry => <MessageBar key={entry.key} notice={entry.notice} actions={entry.actions} />)}
        </div>
      )}
      {props.children}
      {props.actions && <div className={fields.panelActions}>{props.actions}</div>}
    </section>
  );
}
