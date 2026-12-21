"use client";
import { productName } from "@/lib/brand";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { I18nProvider, useI18n } from "@/lib/i18n";
import { request } from "./api";
interface Presentation {
  state: "loading" | "ready" | "error";
  workspace_tools?: string;
  node_agents?: string;
  flow_archives?: string;
  name: string;
  language: string;
  timezone: string;
  refresh: () => Promise<void>;
}
const Context = createContext<Presentation>({
  state: "loading",
  name: productName,
  language: "ru",
  timezone: "UTC",
  refresh: async () => {},
});
function PresentationProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<Presentation["state"]>("loading");
  const [value, setValue] = useState({
      name: productName,
      language: "ru",
      timezone: "UTC",
    }),
    { setLang } = useI18n(),
    applied = useRef(false),
    pending = useRef<AbortController | null>(null);
  const [saved] = useState(() => {
    try {
      return (
        typeof window !== "undefined" &&
        ["ru", "en"].includes(localStorage.getItem("axottle-lang") ?? "")
      );
    } catch {
      return false;
    }
  });
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const next = await request<{
        name: string;
        language: string;
        timezone: string;
      }>("core/presentation", { project: "", signal: controller.signal });
      if (pending.current !== controller) return;
      controller.signal.throwIfAborted();
      setValue(next);
      setState("ready");
      document.title =
        next.name === productName ? productName : `${next.name} · ${productName}`;
      if (!applied.current) {
        applied.current = true;
        if (!saved && (next.language === "ru" || next.language === "en"))
          setLang(next.language);
      }
    } catch (error) {
      if (pending.current !== controller) return;
      // A failed refresh must not unmount an open archive.
      setState((old) => old === "ready" ? old : "error");
      throw error;
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  }, [saved, setLang]);
  useEffect(() => {
    void refresh().catch(() => {});
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [refresh]);
  return (
    <Context.Provider value={{ ...value, state, refresh }}>
      {children}
    </Context.Provider>
  );
}
export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <PresentationProvider>{children}</PresentationProvider>
    </I18nProvider>
  );
}
export function usePresentation() {
  return useContext(Context);
}
