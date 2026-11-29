import { isBrowserRuntime } from '../adapters/runtime';
import { errorMessage, message } from '../domain/messages';
import { useMessageText } from '../shared/useMessageText';
import { i18n } from '../i18n';
import { useTranslation } from 'react-i18next';
import { Icon } from '../shared/Icon';
import { useNotice } from '../shared/MessageBar';
import { SettingsDialog } from '../shared/SettingsDialog';
import { useTrayEntry } from './FloatingTray';
import { useEffect, useId, useRef, useState } from "react";
import {
  ApiError,
  studioApi,
  uploadMusic,
  type Asset,
} from "../adapters/http/client";
import styles from "./create-project.module.css";

type Status = "idle" | "uploading" | "creating" | "done";

export function CreateProject({
  onCreated,
}: {
  onCreated: (id: string) => void;
}) {
  useTranslation();
  const formId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const token = useRef(0);
  const touchedName = useRef(false);
  const [isOpen, setIsOpen] = useState(false);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useMessageText("");
  const [sessionExpired, setSessionExpired] = useState(false);
  const [key, setKey] = useState("");
  const [trayNotice, publishTray] = useNotice();
  useTrayEntry("create-project-cleanup-error", trayNotice ? { kind: "notice", notice: trayNotice } : null);

  useEffect(() => () => controller.current?.abort(), []);

  const open = () => {
    token.current += 1;
    touchedName.current = false;
    setName("");
    setFile(null);
    if (fileInput.current) fileInput.current.value = "";
    setAsset(null);
    setProgress(0);
    setError("");
    setSessionExpired(false);
    setStatus("idle");
    setKey(crypto.randomUUID());
    setIsOpen(true);
  };
  const cancelUpload = () => {
    token.current += 1;
    controller.current?.abort();
    controller.current = null;
    setStatus("idle");
    setProgress(0);
    setError(message('create.cancelled'));
  };
  const close = () => {
    if (status === "creating") return;
    if (asset) void studioApi.discardUpload(asset.id).catch((caught) => publishTray(errorMessage(caught)));
    if (status === "uploading") cancelUpload();
    setIsOpen(false);
  };
  const submit = async () => {
    if (status !== "idle") return;
    if (!name.trim()) {
      setError(message('create.nameRequired'));
      return;
    }
    const current = ++token.current;
    setError("");
    setSessionExpired(false);
    setProgress(0);
    try {
      let uploaded = asset;
      if (!uploaded && file) {
        const active = new AbortController();
        controller.current = active;
        setStatus("uploading");
        uploaded = await uploadMusic(
          file,
          (value) => {
            if (token.current === current) setProgress(value);
          },
          active.signal,
        );
        if (token.current !== current) return;
        setAsset(uploaded);
      }
      if (token.current !== current) return;
      const active = new AbortController();
      controller.current = active;
      setStatus("creating");
      const project = await studioApi.createProject(
        name.trim(),
        uploaded?.id ?? null,
        key,
        active.signal,
        file?.name,
      );
      if (token.current !== current) return;
      setStatus("done");
      setIsOpen(false);
      onCreated(project.id);
    } catch (caught) {
      if (
        token.current !== current ||
        (caught as DOMException).name === "AbortError"
      )
        return;
      setSessionExpired(caught instanceof ApiError && caught.status === 401);
      setError(
        caught instanceof ApiError && caught.status === 401
          ? message('create.expired')
          : errorMessage(caught),
      );
      setStatus("idle");
    } finally {
      if (token.current === current) controller.current = null;
    }
  };

  return (
    <>
      <button ref={trigger} data-role="primary" className={styles.createButton} onClick={open}>
        <Icon name="add" /><span>{t('create.new')}</span>
      </button>
      {isOpen && (
        <SettingsDialog
          compact
          title={t('create.new')}
          returnFocus={() => trigger.current}
          closeDisabled={status === "creating"}
          close={close}
          feedback={error ? {
            id: "create-error",
            text: error,
            onDismiss: () => { setError(""); setSessionExpired(false); },
            actions: sessionExpired ? <a data-role="secondary" href="/login">{t('login.again')}</a> : undefined,
          } : null}
          actions={
            <>
              <button
                data-dialog-close
                data-role="secondary"
                type="button"
                onClick={close}
                disabled={status === "creating"}
              >
                {t('common.cancel')}
              </button>
              {status === "uploading" ? (
                <button
                  data-role="secondary"
                  key="cancel-upload"
                  type="button"
                  onClick={(event) => {
                    event.preventDefault();
                    cancelUpload();
                  }}
                >
                  {t('create.cancelUpload')}
                </button>
              ) : (
                <button
                  data-role="primary"
                  key="submit-project"
                  type="submit"
                  form={formId}
                  disabled={status === "creating"}
                >
                  {asset ? t('create.retry') : file ? t('create.uploadCreate') : t('create.create')}
                </button>
              )}
            </>
          }
        >
          <form
            id={formId}
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label>
              {t('create.name')}
              <input
                data-initial-focus
                value={name}
                onChange={(event) => {
                  touchedName.current = true;
                  setName(event.target.value);
                }}
                disabled={status !== "idle" || Boolean(asset)}
              />
            </label>
            <label>
              {t('create.audio')}
              <input
                ref={fileInput}
                type="file"
                accept="audio/*,video/mp4,.m4a"
                onChange={(event) => {
                  const selected = event.target.files?.[0] ?? null;
                  token.current += 1;
                  controller.current?.abort();
                  setFile(selected);
                  setAsset(null);
                  setKey(crypto.randomUUID());
                  setProgress(0);
                  setError("");
                  setSessionExpired(false);
                  setStatus("idle");
                  if (selected && !touchedName.current)
                    setName(selected.name.replace(/\.[^.]+$/, ""));
                }}
                disabled={Boolean(asset) || status !== "idle"}
              />
            </label>
            {status === "uploading" && (
              <>
                <progress aria-label={t('music.progress')} max="1" value={progress} />
                <span className={styles.hint}>
                  {isBrowserRuntime ? t('demo.processing') : progress >= 1
                    ? t('create.processing')
                    : t('project.uploadProgress', { percent: Math.round(progress * 100) })}
                </span>
              </>
            )}
            {status === "creating" && (
              <span className={styles.hint}>{t('create.creating')}</span>
            )}
          </form>
        </SettingsDialog>
      )}
    </>
  );
}

const t = i18n.t.bind(i18n);
