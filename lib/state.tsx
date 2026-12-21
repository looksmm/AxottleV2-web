"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useI18n } from "@/lib/i18n";
import {
  onAPIMutation,
  readResource,
  type Account,
  type Project,
} from "./api";

import { WorkspaceStore } from "./workspace";
export { openWorkspaceList } from "./workspace";

const RESOURCE_CACHE_MAX = 32;
const RESOURCE_CACHE_TTL_MS = 60_000;
const resourceCache = new Map<string, { value: unknown; expiresAt: number }>();

export function clearResourceCache() {
  resourceCache.clear();
}

onAPIMutation(clearResourceCache);

function readCachedResource<T>(key: string): T | null {
  const hit = resourceCache.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    resourceCache.delete(key);
    return null;
  }
  return hit.value as T;
}

function writeCachedResource(key: string, value: unknown) {
  if (resourceCache.size >= RESOURCE_CACHE_MAX && !resourceCache.has(key)) {
    const oldest = resourceCache.keys().next().value;
    if (oldest !== undefined) resourceCache.delete(oldest);
  }
  resourceCache.set(key, {
    value,
    expiresAt: Date.now() + RESOURCE_CACHE_TTL_MS,
  });
}
export function useText() {
  const { lang } = useI18n();
  return useCallback(
    (ru: string, en: string) => (lang === "ru" ? ru : en),
    [lang],
  );
}
interface Session {
  me: Account | null;
  scope: string;
  projects: Project[];
  project: Project | null;
  ready: boolean;
  error: string;
  can: (p: string) => boolean;
  notice: string;
  choose: (id: string) => boolean;
  refresh: () => Promise<void>;
}
const Context = createContext<Session | null>(null);
export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [store] = useState(() => new WorkspaceStore(clearResourceCache));
  const { me, projects, id, ready, error: issue, notice: info } =
    useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const { choose, refresh } = store;
  const text = useText();
  const storage = text(
    "Браузер не смог сохранить выбор проекта для этой вкладки. Разрешите сайту сохранять данные.",
    "This tab could not save the selected project. Allow this site to store data.",
  );
  const error = {
    "": "",
    storage,
    unavailable: text("Не удалось загрузить данные аккаунта и проектов.", "Could not load your account and projects."),
    access: text("Доступ к панели закрыт. Проверьте права или войдите заново.", "Access denied. Check your permissions or sign in again."),
    invalid: text("Данные аккаунта или проектов неполные. Попробуйте ещё раз.", "Account or project data is incomplete. Try again."),
    timeout: text("Сервер не ответил за 15 секунд.", "The server did not respond within 15 seconds."),
  }[issue];
  const notice = {
    "": "",
    storage,
    missing: text("Этот проект больше недоступен.", "This project is no longer available."),
    changed: id
      ? text("Прежний проект недоступен. Выбран первый доступный проект.", "The previous project is unavailable. The first available project was selected.")
      : text("У вас больше нет доступных проектов.", "You no longer have access to any projects."),
  }[info];
  const can = useCallback(
    (p: string) =>
      Boolean(
        me?.permissions.some(
          (v) =>
            v === "global.admin" ||
            v === p ||
            (v === "*" &&
              (me?.is_bootstrap_superuser ||
                p === "accounts.manage" ||
                /^(nodes|connection_units|remnawave)\./.test(p))),
        ),
      ),
    [me],
  );
  const project = useMemo(
    () => projects.find((p) => p.id === id) || null,
    [projects, id],
  );
  const value = useMemo<Session>(
    () => ({
      me,
      // Scope cached responses and saved views to the current access rights.
      scope: JSON.stringify([
        project?.id,
        me?.id,
        me?.role,
        me?.is_bootstrap_superuser,
        me?.global_projects,
        [...(me?.permissions || [])].sort(),
      ]),
      projects,
      project,
      ready,
      error,
      notice,
      can,
      choose,
      refresh,
    }),
    [me, projects, project, ready, error, notice, can, choose, refresh],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useSession() {
  const v = useContext(Context);
  if (!v) throw new Error("SessionProvider required");
  return v;
}
export function useResource<T>(path: string | null) {
  const { project, scope } = useSession();
  const projectID = project?.id || "";
  const cacheKey = path ? `${scope}\0${path}` : "";
  const [data, setData] = useState<T | null>(() =>
      cacheKey ? readCachedResource<T>(cacheKey) : null,
    ),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(
      () =>
        Boolean(path) &&
        !(cacheKey && readCachedResource<T>(cacheKey) !== null),
    ),
    [revision, setRevision] = useState(0);
  const manualRefresh = useRef("");
  const [loadedKey, setLoadedKey] = useState(cacheKey);
  useEffect(() => {
    setLoadedKey(cacheKey);
    if (!path) {
      setError("");
      setData(null);
      setLoading(false);
      return;
    }
    const abort = new AbortController();
    const forced = manualRefresh.current === cacheKey;
    manualRefresh.current = "";
    const cached = forced ? null : readCachedResource<T>(cacheKey);
    if (!forced) setError("");
    if (cached !== null) {
      setData(cached);
      setLoading(false);
    } else {
      setLoading(true);
      if (!forced) setData(null);
    }
    readResource<T>(path, { signal: abort.signal, project: projectID })
      .then((value) => {
        if (!abort.signal.aborted) {
          setError("");
          writeCachedResource(cacheKey, value);
          setData(value);
        }
      })
      .catch((err) => {
        if (!abort.signal.aborted)
          setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [path, projectID, cacheKey, revision]);
  const refresh = useCallback(() => {
    if (cacheKey) resourceCache.delete(cacheKey);
    manualRefresh.current = cacheKey;
    setRevision((v) => v + 1);
  }, [cacheKey]);
  if (!path || loadedKey !== cacheKey)
    return { data: null, error: "", loading: !!path, refresh };
  return { data, error, loading, refresh };
}
