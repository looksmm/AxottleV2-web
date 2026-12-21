"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, CircleAlert, Eye, EyeOff, KeyRound, Lock, Send, UserRound } from "lucide-react";
import { Button } from "@/components/new/button";
import { FormField, Input } from "@/components/new/input";
import { SectionArt } from "@/components/new/section-art";
import { request } from "@/lib/api";
import { productName } from "@/lib/brand";
import { usePresentation } from "@/lib/presentation";
import { markAuthed } from "@/lib/session";
import { useText } from "@/lib/state";
import { AccessScene } from "./access-scene";
import { initial, loginClient, telegramCallback, type LoginState } from "./login-model";
import s from "./login.module.css";

function Alert({ children }: { children: string }) {
  return <p role="alert" className={s.error}><CircleAlert size={17} aria-hidden />{children}</p>;
}

export default function Login() {
  const t = useText();
  const presentation = usePresentation();
  const enabled = presentation.state === "loading" ? undefined : presentation.workspace_tools === "enabled";
  const [state, update] = useState<LoginState>(initial);
  const [show, reveal] = useState(false);
  const client = useRef<ReturnType<typeof loginClient> | null>(null);
  const callback = useRef<ReturnType<typeof telegramCallback> | undefined>(undefined);
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  const { stage, provider, issue, busy } = state;

  useEffect(() => {
    // Removing the callback flag must not discard it during a Strict Mode remount.
    if (callback.current === undefined) {
      callback.current = telegramCallback(location.search);
      if (callback.current) history.replaceState(history.state, "", location.pathname);
    }
    const current = loginClient({
      request, publish: update,
      clear(fields) {
        if (fields === "all" && username.current) username.current.value = "";
        if (fields !== "code" && password.current) password.current.value = "";
        if (code.current) code.current.value = "";
      },
      navigate(target) {
        if (target === "/new/") markAuthed();
        if (target.startsWith("/")) window.location.replace(target);
        else window.location.assign(target);
      },
    }, callback.current);
    client.current = current;
    void current.check();
    const hide = () => {
      if (document.hidden) reveal(false);
    };
    const leave = () => { reveal(false); current.dispose(); };
    const restore = (event: PageTransitionEvent) => {
      // A cached document must not resume a consumed challenge.
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", hide);
    return () => {
      current.dispose();
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);
  useEffect(() => { client.current?.configure(enabled); }, [enabled]);
  useEffect(() => {
    if (!busy && (stage === "code" || stage === "telegram-code")) code.current?.focus();
  }, [busy, stage]);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    reveal(false);
    const value = code.current?.value || "";
    if (stage === "telegram-code") void client.current?.telegramCode(value);
    else void client.current?.signIn(username.current?.value || "", password.current?.value || "", value);
  }

  const errors = {
    credentials: t("Не удалось войти. Проверьте имя и пароль.", "Could not sign in. Check your username and password."),
    code: t("Введите новый шестизначный код из приложения.", "Enter a fresh six-digit code from your authenticator."),
    denied: t("Вход недоступен. Обратитесь к администратору панели.", "Access denied. Contact your panel administrator."),
    limited: t("Слишком много попыток. Подождите и повторите вход.", "Too many attempts. Wait before trying again."),
    unconfirmed: t("Не удалось подтвердить вход. Проверьте соединение и начните заново.",
      "Could not confirm sign-in. Check your connection and start again."),
    telegram: t("Не удалось подтвердить Telegram. Начните вход заново.", "Could not verify Telegram. Start sign-in again."),
    provider: t("Не удалось открыть Telegram. Повторите попытку или войдите по паролю.",
      "Could not open Telegram. Try again or sign in with a password."),
    network: t("Сервис входа временно недоступен. Повторите позже.", "Sign-in is temporarily unavailable. Try again later."),
  };
  const challenge = stage === "code" || stage === "telegram-code";
  const providerCode = stage === "telegram-code";
  const codeID = providerCode ? "telegram-totp" : "totp";
  const form = stage === "password" || challenge;
  const retry = stage === "sealed" || stage === "unavailable";
  return <AccessScene>
    <section className={s.login} data-login="" data-stage={stage} data-provider={provider} aria-labelledby="access-title">
      <header className={s.heading}>
        <div>
          <h1 id="access-title">{challenge ? t("Подтвердите вход", "Verify sign-in")
            : t("Вход в панель", "Panel sign-in")}</h1>
          <p>{providerCode || stage === "telegram" ? t("Вход через Telegram", "Sign in with Telegram")
            : t(`Войдите в ${productName}`, `Sign in to ${productName}`)}</p>
        </div>
        <div aria-hidden className={s.mascot}><SectionArt type="key" /></div>
      </header>
      {retry ? <div className={s.status}>
        <Alert>{stage === "sealed"
          ? t("Настройка закрыта, аккаунт владельца не найден. Обратитесь к администратору сервера.",
              "Setup is closed and no owner account was found. Contact the server administrator.")
          : t("Панель не ответила на проверку готовности. Проверьте соединение и повторите попытку.",
              "Could not check panel readiness. Check the connection and try again.")}</Alert>
        <Button type="button" onClick={() => void client.current?.check()}>{t("Повторить проверку", "Check again")}</Button>
      </div> : !form ? <p className={s.info} role="status">{stage === "leaving" ? t("Переходим…", "Redirecting…")
        : stage === "telegram" ? t("Проверяем вход через Telegram…", "Verifying Telegram sign-in…")
          : t("Проверяем готовность панели…", "Checking panel readiness…")}</p> : <>
        <form className={s.form} onSubmit={submit} aria-busy={!!busy}>
          {!providerCode && <div className={s.fields} hidden={challenge}>
            <FormField label={t("Имя пользователя", "Username")} htmlFor="username">
              <Input ref={username} id="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
                leftIcon={<UserRound size={17} aria-hidden />} required disabled={!!busy || challenge} />
            </FormField>
            <FormField label={t("Пароль", "Password")} htmlFor="password">
              <Input ref={password} id="password" type={show ? "text" : "password"} autoComplete="current-password"
                leftIcon={<Lock size={17} aria-hidden />} required disabled={!!busy || challenge}
                rightIcon={<button type="button" className={s.passwordToggle} disabled={!!busy || challenge}
                  onClick={() => reveal(!show)} aria-label={show ? t("Скрыть пароль", "Hide password")
                    : t("Показать пароль", "Show password")}>
                  {show ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
                </button>} />
            </FormField>
          </div>}
          {challenge && <>
            <p className={s.info}><KeyRound size={17} aria-hidden />{t("Откройте приложение-аутентификатор и введите шесть цифр.",
              "Open your authenticator and enter the six-digit code.")}</p>
            <FormField label={t("Код из приложения", "Authenticator code")} htmlFor={codeID}>
              <Input ref={code} id={codeID} type="password" autoComplete="one-time-code" inputMode="numeric"
                pattern="[0-9]{6}" required disabled={!!busy} />
            </FormField>
          </>}
          {issue && <Alert>{errors[issue]}</Alert>}
          <Button type="submit" loading={busy === "password" || (!!busy && providerCode)} disabled={!!busy}
            rightIcon={<ArrowRight size={17} aria-hidden />}>
            {challenge ? t("Подтвердить код", "Confirm code") : t("Войти", "Sign in")}
          </Button>
          {challenge && <Button type="button" variant="outline" disabled={!!busy}
            onClick={() => client.current?.back()}>{t("Вернуться к входу", "Back to sign-in")}</Button>}
        </form>
        {stage === "password" && (provider === "available" || provider === "unavailable") && <div className={s.alternate}>
          <div className={s.separator}>{t("или", "or")}</div>
          {provider === "available" ? <Button data-login-telegram="" type="button" variant="outline"
            leftIcon={<Send size={17} aria-hidden />} loading={busy === "telegram"} disabled={!!busy}
            onClick={() => { reveal(false); void client.current?.begin(); }}>
            {t("Войти через Telegram", "Sign in with Telegram")}
          </Button> : <>
            <p role="status">{t("Не удалось проверить доступность Telegram.", "Could not check Telegram availability.")}</p>
            <Button type="button" variant="outline" disabled={!!busy} onClick={() => void client.current?.provider()}>
              {t("Проверить Telegram", "Check Telegram")}
            </Button>
          </>}
        </div>}
      </>}
    </section>
  </AccessScene>;
}
