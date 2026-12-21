"use client";
import { useEffect, useState, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { productName } from "@/lib/brand";
import { useI18n } from "@/lib/i18n";
import { uiAsset } from "@/lib/ui-assets";
import { LoginBackground } from "./login-background";
import s from "./login.module.css";

export function AccessScene({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const { lang, setLang } = useI18n();
  const [dark, setDark] = useState(false);

  // The initial mode comes from the same pre-paint script as the panel.
  // Changes here are local to the public page, never saved over the operator's theme.
  useEffect(() => {
    const root = document.documentElement;
    const mode = root.getAttribute("data-axo-mode") || "light";
    const scheme = root.style.colorScheme;
    setDark(mode === "dark");
    return () => {
      root.setAttribute("data-axo-mode", mode);
      root.style.colorScheme = scheme;
    };
  }, []);
  function switchMode() {
    const root = document.documentElement;
    const next = root.getAttribute("data-axo-mode") === "dark" ? "light" : "dark";
    root.setAttribute("data-axo-mode", next);
    root.style.colorScheme = next;
    setDark(next === "dark");
  }

  return <div data-axo-new="" data-access-scene="" data-wide={wide} className={s.scene}>
    <LoginBackground />
    <header className={s.header}>
      <div className={s.brand}>
        <img src={uiAsset("/logo.png")} alt="" width={36} height={36} />
        <strong className="axo-brand-wordmark">{productName}</strong>
      </div>
      <div className={s.tools}>
        <button type="button" data-access-mode="" onClick={switchMode}
          aria-label={dark ? lang === "ru" ? "Светлая тема" : "Light theme" : lang === "ru" ? "Тёмная тема" : "Dark theme"}>
          {dark ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
        </button>
        <button type="button" data-access-language="" onClick={() => setLang(lang === "ru" ? "en" : "ru")}
          aria-label={lang === "ru" ? "Switch to English" : "Переключить на русский"}>
          {lang.toUpperCase()}
        </button>
      </div>
    </header>
    <main className={s.main}>
      <div className={s.card} data-access-card="">{children}</div>
    </main>
  </div>;
}
