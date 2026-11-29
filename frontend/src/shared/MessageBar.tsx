import { formatMessage } from '../i18n';
import { useTranslation } from 'react-i18next';
import { isMessage, type Message } from '../domain/messages';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton } from './Controls';
import './message-bar.css';

export type NoticeTone = 'alert' | 'warning' | 'status';
export type Notice = { text: string | Message; role: 'alert' | 'status'; tone?: NoticeTone; timeout?: number; origin: HTMLElement | null; dismissible?: boolean; taskId?: string; onDismiss?: () => void };
export type DialogFeedbackItem = { id?: string; text: string | Message; role?: 'alert' | 'status'; tone?: NoticeTone; dismissible?: boolean; actions?: ReactNode; onDismiss?: () => void };
export type DialogFeedbackEntry = Notice | DialogFeedbackItem | null | undefined | false | '';
export type DialogFeedback = DialogFeedbackEntry | DialogFeedbackEntry[];

// Each publication is a new event, even when its text is unchanged.
export function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const publish = useCallback((text: string | Message | null, role: Notice['role'] = 'alert', timeout?: number, taskId?: string) => {
    const event: Notice | null = text ? { text, role, timeout, taskId, origin: document.activeElement instanceof HTMLElement ? document.activeElement : null, onDismiss: () => setNotice(current => current === event ? null : current) } : null;
    setNotice(event);
    return event;
  }, []);
  return [notice, publish] as const;
}

const focusableSelector = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

export function MessageBar({ notice, actions }: { notice: Notice | null; actions?: ReactNode }) {
  const {t}=useTranslation();
  const [dismissed, setDismissed] = useState<Notice | null>(null);
  const [focused, setFocused] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const hide = useCallback(() => {
    if (root.current?.contains(document.activeElement)) {
      const origin = notice?.origin;
      const dialog = root.current.closest<HTMLElement>('[role="dialog"]');
      if (origin?.isConnected && !origin.closest('[data-message-bar]') && (!dialog || dialog.contains(origin)) && origin.matches(focusableSelector)) {
        origin.focus();
      } else if (dialog) {
        const body = dialog.querySelector<HTMLElement>('[data-dialog-body]');
        const actions = dialog.querySelector<HTMLElement>('[data-dialog-actions]');
        const firstFocusable = (container: HTMLElement | null) =>
          Array.from(container?.querySelectorAll<HTMLElement>(focusableSelector) ?? []).find(
            el => !root.current?.contains(el) && !el.closest('[data-message-bar]') && !el.matches(':disabled'),
          );
        const initial = body?.querySelector<HTMLElement>('[data-initial-focus]');
        const fallback =
          (initial && !initial.matches(':disabled') ? initial : undefined) ??
          firstFocusable(body) ??
          firstFocusable(actions);
        (fallback ?? dialog).focus();
      } else {
        root.current.closest('main, [data-workspace]')?.querySelector<HTMLElement>('nav button[aria-current="page"], button:not(:disabled), [tabindex="0"]')?.focus();
      }
    }
    setFocused(false);
    setDismissed(notice);
    notice?.onDismiss?.();
  }, [notice]);
  useEffect(() => { setFocused(!!root.current?.contains(document.activeElement)); }, [notice]);
  useEffect(() => {
    if (!notice?.timeout || notice.dismissible === false || dismissed === notice || focused) return;
    const timer = window.setTimeout(hide, notice.timeout);
    return () => window.clearTimeout(timer);
  }, [notice, dismissed, hide, focused]);
  if (!notice || dismissed === notice) return null;
  const tone: NoticeTone = notice.tone ?? notice.role;
  return <div ref={root} data-message-bar data-tone={tone} className="message-bar" onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
    <span role={notice.role}>{isMessage(notice.text)?formatMessage(notice.text):notice.text}</span>
    {actions && <div className="message-bar-actions">{actions}</div>}
    {notice.dismissible !== false && <IconButton icon="close" label={t('notice.dismiss')} onClick={hide}/>}
  </div>;
}

function isNoticeEvent(item: Notice | DialogFeedbackItem): item is Notice {
  return 'origin' in item;
}

export function normalizeDialogFeedback(feedback: DialogFeedback): Array<{ key: string; notice: Notice; actions?: ReactNode }> {
  if (!feedback) return [];
  const items = Array.isArray(feedback) ? feedback : [feedback];
  const entries: Array<{ key: string; notice: Notice; actions?: ReactNode }> = [];
  items.forEach((item, index) => {
    if (!item) return;
    if (isNoticeEvent(item)) {
      entries.push({ key: item.taskId ?? `notice-${index}`, notice: item });
      return;
    }
    const role = item.role ?? (item.tone === 'status' ? 'status' : 'alert');
    const dismissible = item.dismissible ?? Boolean(item.onDismiss);
    entries.push({
      key: item.id ?? `feedback-${index}`,
      notice: {
        text: item.text,
        role,
        tone: item.tone ?? role,
        origin: null,
        dismissible,
        onDismiss: item.onDismiss,
      },
      actions: item.actions,
    });
  });
  return entries;
}
