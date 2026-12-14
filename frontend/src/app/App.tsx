import {ModelDownloadMonitor} from '../features/ModelDownloads';
import {applyTheme} from '../shared/theme';
import { FloatingTrayProvider, useTrayEntry } from '../features/FloatingTray';
import { errorMessage, message } from '../domain/messages';
import { useMessageText } from '../shared/useMessageText';
import { useTranslation } from 'react-i18next';
import { initializeLanguage, i18n } from '../i18n';
import { ApplicationHeaderContext } from '../shared/ApplicationHeaderContext';
import headerStyles from '../features/editor/semantic-editor.module.css';
import { EditorMenu } from '../features/editor/EditorMenu';
import { StudioSettings } from '../features/editor/StudioSettings';
import { loadPreferences, preferences, reportPreferenceError, type PreferenceFailure } from '../adapters/preferences';
import { Component, useState, useEffect, useMemo, useCallback, type ErrorInfo, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useParams,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { ProjectList } from "../features/ProjectList";
import { Workspace } from "../features/Workspace";
import { ApiError, studioApi } from "../adapters/http/client";
import styles from "./app.module.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
});

class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Studio UI error", error, info);
  }
  render() {
    return this.state.error ? (
      <div className={styles.errorPage}>
        <h1>{t('app.failure')}</h1>
        <p>{t('app.failureHelp')}</p>
        <button data-role="secondary" onClick={() => location.reload()}>{t('common.reload')}</button>
      </div>
    ) : (
      this.props.children
    );
  }
}

function DemoBanner() {
  useTranslation();
  const [params] = useSearchParams();
  const scenario = params.get("scenario");
  const [open, setOpen] = useState(false);
  if (!import.meta.env.DEV || import.meta.env.VITE_ENABLE_MOCKS !== "true")
    return null;
  const pick = (value: string) => {
    const next = new URL(window.location.href);
    if (value) next.searchParams.set("scenario", value);
    else next.searchParams.delete("scenario");
    window.location.assign(next.toString());
  };
  return (
    <div className={`${styles.demoBanner} ${open ? styles.demoOpen : ""}`}>
      <button data-role="secondary" onClick={() => setOpen(!open)}>{t('app.demo')}</button>
      <span>{t('app.current')}{scenario || t('app.normal')}</span>
      {open && (
        <>
          <button data-role="secondary" onClick={() => pick("")}>{t('app.normal')}</button>
          <button data-role="secondary" onClick={() => pick("loading")}>{t('common.loading')}</button>
          <button data-role="secondary" onClick={() => pick("empty")}>{t('app.empty')}</button>
          <button data-role="secondary" onClick={() => pick("error")}>{t('app.error')}</button>
          <button data-role="secondary" onClick={() => pick("expired")}>{t('app.expired')}</button>
        </>
      )}
    </div>
  );
}

function Login() {
  useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [error, setError] = useMessageText("");
  const [busy, setBusy] = useState(false);
  const returnToDemo = () => {
    const next = new URL(window.location.href);
    next.pathname = "/projects";
    next.searchParams.delete("scenario");
    window.location.assign(next.toString());
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await studioApi.login(password);
      await queryClient.invalidateQueries({ queryKey: ["session"] });
      if (window.location.pathname === "/login")
        navigate("/projects", { replace: true });
    } catch (caught) {
      setError(
        caught instanceof ApiError ? errorMessage(caught) : message('login.failed'),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className={styles.loginPage}>
      <div className={styles.loginCard}>
        <div className={styles.loginLogo}>
          Lazulite <span>Studio</span>
        </div>
        <h1>{t('login.title')}</h1>
        <p>{t('login.help')}</p>
        <form onSubmit={submit}>
          <label>
            {t('login.password')}<input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoFocus
              disabled={busy}
            />
          </label>
          {error && <p className={styles.loginError}>{error}</p>}
          <button data-role="secondary" className={styles.loginButton} disabled={busy || !password}>
            {busy ? t('login.busy') : t('login.submit')}
          </button>
        </form>
        {import.meta.env.DEV && import.meta.env.VITE_ENABLE_MOCKS === "true" ? (
          <button data-role="secondary" className={styles.loginButton} onClick={returnToDemo}>
            {t('app.demoBack')}</button>
        ) : null}
      </div>
    </main>
  );
}
function Settings() {
  useTranslation();
  const [open,setOpen]=useState(false);
  const query = useQuery({
    queryKey: ["capabilities"],
    queryFn: studioApi.getCapabilities,
  });
  return (
    <main className={styles.simplePage}>
      <Link to="/projects">{t('app.projectsBack')}</Link>
      <h1>{t('menu.settings')}</h1>
      <button data-role="secondary" onClick={()=>setOpen(true)}>{t('settings.openStudio')}</button>
      {open&&<StudioSettings initial="models" close={()=>setOpen(false)}/>}
      {query.isPending ? (
        <p>{t('app.capabilitiesLoading')}</p>
      ) : query.isError ? (
        <>
          <p>{t('app.capabilitiesFailed')}</p>
          <button data-role="secondary" onClick={() => query.refetch()}>{t('common.retry')}</button>
        </>
      ) : query.data ? (
        <section>
          {query.data.items.map((item) => (
            <p key={item.id}>
              <strong>{item.id}</strong>：
              {item.enabled ? t('app.enabled') : item.reason || t('app.disabled')}
            </p>
          ))}
        </section>
      ) : null}
    </main>
  );
}

function AppRoutes() {
  useTranslation();
  return (
    <div className={styles.appFrame}>
      <DemoBanner />
      <div className={styles.appContent}>
        <Routes>
          <Route path="/editor" element={<Navigate to="/projects" replace />} />
          <Route path="*" element={<ProtectedRoutes />} />
        </Routes>
      </div>
    </div>
  );
}
function ProtectedRoutes() {
  useTranslation();
  return (
    <SessionGate>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/projects" element={<ProjectList />} />
        <Route path="/projects/:projectId/edit" element={<WorkspaceRoute />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/projects" replace />} />
      </Routes>
    </SessionGate>
  );
}
function SessionGate({ children }: { children: ReactNode }) {
  useTranslation();
  const query = useQuery({
    queryKey: ["session"],
    queryFn: studioApi.getSession,
    retry: false,
  });
  if (query.isPending)
    return <><ApplicationHeader ready={false}/><main className={styles.centerState}>{t('app.sessionLoading')}</main></>;
  if (query.error && (query.error as { status?: number }).status === 401)
    return <Login />;
  if (query.error || !query.data)
    return (
      <><ApplicationHeader ready={false}/><main className={styles.centerState}>
        <strong>{t('app.unavailable')}</strong>
        <p>{t('app.sessionFailed')}</p>
        <button data-role="secondary" onClick={() => query.refetch()}>{t('common.retry')}</button>
      </main></>
    );
  if (!query.data.authenticated) return <Login />;
  if (query.data.mode === "local" && window.location.pathname === "/login") return <Navigate to="/projects" replace />;
  return <PreferenceGate>{children}</PreferenceGate>;
}
function PreferenceGate({ children }: { children: ReactNode }) {
  useTranslation();
  const mock = import.meta.env.DEV && import.meta.env.VITE_ENABLE_MOCKS === 'true';
  const query = useQuery({ queryKey: ['preferences'], queryFn: async()=>{const value=await loadPreferences();try{await initializeLanguage();}catch(error){reportPreferenceError(error, true);}return value;}, enabled: !mock, staleTime: Infinity, retry: false });
  const [error, setError] = useState<PreferenceFailure | null>(null);
  const dismissError = useCallback(() => setError(null), []);
  useEffect(() => {
    const report = (event: Event) => setError(event.defaultPrevented ? null : (event as CustomEvent<PreferenceFailure>).detail);
    const clear = () => setError(null);
    window.addEventListener('studio-preference-error', report);
    window.addEventListener('studio-preference-saved', clear);
    return () => {
      window.removeEventListener('studio-preference-error', report);
      window.removeEventListener('studio-preference-saved', clear);
    };
  }, []);
  useEffect(() => { if (mock || query.isSuccess) applyTheme(preferences.getItem('lazulite-editor-theme') === 'dark' ? 'dark' : 'light'); }, [mock, query.isSuccess]);
  if (!mock && query.isPending) return <><ApplicationHeader ready={false}/><main className={styles.centerState}>{t('app.preferencesLoading')}</main></>;
  if (!mock && query.isError) return <><ApplicationHeader ready={false}/><main className={styles.centerState}>{t('app.preferencesFailed')}<button data-role="secondary" onClick={() => query.refetch()}>{t('common.retry')}</button></main></>;
  return <ApplicationFrame preferenceError={error} dismissPreferenceError={dismissError}><ModelDownloadMonitor/>{children}</ApplicationFrame>;
}
function ApplicationHeader({ready = false}: {ready?: boolean}) {
  const [activeMenuId, onMenuChange] = useState<string | null>(null);
  return ready ? <EditorMenu activeMenuId={activeMenuId} onMenuChange={onMenuChange}/> : <header className={headerStyles.header}><span className={headerStyles.brand}>Lazulite Studio</span><button data-role="secondary" disabled>{t('menu.settings')}</button></header>;
}
function ApplicationFrame({children, preferenceError, dismissPreferenceError}: {children: ReactNode; preferenceError: PreferenceFailure | null; dismissPreferenceError: () => void}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [projectHeader, setProjectHeader] = useState(false);
  return <FloatingTrayProvider><PreferenceErrorTray failure={preferenceError} dismiss={dismissPreferenceError}/><ApplicationHeaderContext value={{host, setProjectHeader}}><div className={styles.applicationHeader}><div ref={setHost}/>{!projectHeader && <ApplicationHeader ready/>}</div>{children}</ApplicationHeaderContext></FloatingTrayProvider>;
}
function PreferenceErrorTray({failure, dismiss}: {failure: PreferenceFailure | null; dismiss: () => void}) {
  const notice = useMemo(() => failure ? {
    text: failure.text, role: 'alert' as const, origin: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    dismissible: true, onDismiss: dismiss,
  } : null, [failure, dismiss]);
  useTrayEntry('preference-error', notice ? {
    kind: 'notice', tone: 'alert', notice,
    actions: failure?.requiresRefresh ? <button data-role="secondary" onClick={() => location.reload()}>{t('app.preferencesRefresh')}</button> : undefined,
  } : null);
  return null;
}
function WorkspaceRoute() {
  useTranslation();
  const { projectId = "sample-project" } = useParams();
  return <Workspace projectId={projectId} />;
}

export default function App() {
  useTranslation();
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

const t=i18n.t.bind(i18n);
