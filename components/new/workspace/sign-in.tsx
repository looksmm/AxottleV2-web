"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Copy, KeyRound, RefreshCw, Send, UserRound } from "lucide-react";
import { APIError, request } from "@/lib/api";
import { useSession, useText } from "@/lib/state";
import { SectionIntro } from "../section-intro";
import { Dialog } from "../dialog";
import { Button } from "../button";
import { FormField, Input } from "../input";
import { InlineLoader } from "../state";
import { operationsAccess } from "../operations/access.cjs";
import { authorizationURL, changeRequest, parseSignIn, providerIssue, unchanged, type Change, type SignIn } from "./sign-in-model";
import s from "./sign-in.module.css";

const endpoint = "workspace/telegram";

function returnedFromTelegram() {
  const url = new URL(location.href);
  const result = url.searchParams.get("telegram");
  if (result !== "linked" && result !== "error") return null;
  url.searchParams.delete("telegram");
  url.searchParams.set("tab", "auth");
  history.replaceState(history.state, "", url);
  return result;
}

function Status({ on, label }: { on: boolean; label: string }) {
  return <span className={s.status} data-on={on}>{label}</span>;
}

export function SignInPanel() {
  const t = useText();
  const { me, can } = useSession();
  const [data, setData] = useState<SignIn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [info, note] = useState("");
  const [action, ask] = useState<Change | null>(null);
  const [client, setClient] = useState("");
  const [secret, setSecret] = useState("");
  const [copy, setCopy] = useState("");
  const active = useRef<AbortController | null>(null);
  const callback = useRef<string | null>(null);
  const ready = !!data?.enabled && !!data.callback;
  const dirty = client !== data?.client_id || secret !== "";
  const issue = data && providerIssue(data, client, secret);
  const titles = {
    link: t("Привязать Telegram", "Link Telegram"),
    unlink: t("Отвязать Telegram", "Unlink Telegram"),
    enable: data?.enabled ? t("Сохранить настройки", "Save changes") : t("Включить вход", "Enable sign-in"),
    disable: t("Отключить вход", "Disable sign-in"),
  };
  const hints = {
    link: t("После подтверждения выберите свой аккаунт в Telegram.", "After confirming, choose your own account in Telegram."),
    unlink: t("Для следующего входа используйте пароль панели.", "Use your panel password next time you sign in."),
    enable: data?.configured && client !== data.client_id
      ? t("После смены Client ID пользователям нужно снова привязать Telegram.", "After changing the Client ID, users will have to link Telegram again.")
      : t("Настройки входа изменятся для всех пользователей панели.", "This change applies to everyone on the panel."),
    disable: t("Все пользователи будут входить по паролю. Ключ и привязки сохранятся.",
      "Everyone will sign in with a password. Credentials and bindings will be retained."),
  };

  function reset(next: SignIn | null) {
    setData(next);
    setClient(next?.client_id ?? "");
    setSecret("");
    setCopy("");
    ask(null);
  }

  async function sync(change?: Change, password = "", totp = "") {
    if (active.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    active.current = controller;
    setBusy(true);
    fail("");
    note("");
    let sent = false;
    try {
      const options = { project: "", signal };
      const [snapshot, account] = await Promise.all([
        request<unknown>(endpoint, options), request<{ id: string }>("auth/me", options),
      ]);
      if (controller.signal.aborted) return;
      if (!me?.id || account?.id !== me.id) {
        reset(null);
        fail(t("Аккаунт изменился. Перезагрузите страницу.", "Account changed. Reload this page."));
        return;
      }
      const current = parseSignIn(snapshot);
      if (!change) {
        reset(current);
        if (callback.current === "linked" && current.linked) note(t("Telegram привязан.", "Telegram linked."));
        else if (callback.current) fail(t("Привязку не удалось подтвердить. Проверьте аккаунт и повторите.", "Could not confirm the link. Check your account and retry."));
        callback.current = null;
        return;
      }
      const payload = changeRequest(change, current, client, secret);
      if (!data || !unchanged(data, current) || !payload) {
        reset(current);
        fail(t("Настройки изменились. Проверьте их ещё раз.", "Settings changed. Review them before continuing."));
        return;
      }
      sent = true;
      const reply = await request<Record<string, unknown>>(endpoint + payload.path, {
        ...options, method: "POST", body: { ...payload.fields, password, totp_code: totp },
      });
      if (controller.signal.aborted) return;
      if (change === "link") {
        reset(null);
        location.assign(authorizationURL(reply.url));
        return;
      }
      if (change === "unlink") {
        if (reply.linked !== false) throw Error("unconfirmed");
        reset({ ...current, linked: false });
        note(t("Привязка снята.", "Telegram unlinked."));
      } else {
        const updated = parseSignIn(reply);
        if (updated.enabled !== (change === "enable") ||
          (updated.enabled && (!updated.configured || updated.client_id !== client))) throw Error("unconfirmed");
        reset(updated);
        note(t("Настройки входа сохранены.", "Sign-in settings saved."));
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      const status = e instanceof APIError ? e.status : 0;
      reset(null);
      if (status === 401 || status === 403) {
        fail(sent ? t("Действие отклонено. Обновите данные и проверьте пароль, права и свежий код 2FA.",
          "Action denied. Refresh and check your permissions, password and a fresh 2FA code.")
          : t("Доступ к настройкам входа закрыт.", "Access to sign-in settings was denied."));
      } else if (status === 429) {
        fail(t("Слишком много попыток. Попробуйте позже.", "Too many attempts. Try later."));
      } else {
        fail(sent ? t("Результат не подтверждён. Обновите данные перед повтором.", "Unconfirmed change. Refresh before retrying.")
          : t("Не удалось загрузить настройки. Попробуйте ещё раз.", "Could not load settings. Try again."));
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    callback.current ??= returnedFromTelegram();
    void sync();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [me?.id]);

  async function copyAddress(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopy(t("Скопировано", "Copied"));
    } catch {
      setCopy(t("Выделите адрес и скопируйте вручную.", "Select and copy the address manually."));
    }
  }
  return (
    <section className={s.root} data-engine-screen="auth" data-sign-in={data ? "ready" : error ? "error" : "loading"}>
      <SectionIntro compact nested art="key" title={t("Способы входа", "Sign-in methods")}
        description={t("Вход по паролю остаётся доступным. Если включена 2FA, для входа через Telegram тоже нужен код.",
          "Password sign-in stays available. If you use 2FA, Telegram sign-in also requires a code.")}
        actions={<Button variant="outline" type="button" disabled={busy || (!!data && dirty)}
          onClick={() => void sync()} leftIcon={<RefreshCw size={15} />}>{t("Обновить", "Refresh")}</Button>} />
      {error && <p className={s.alert} role="alert">{error}</p>}
      {info && <p className={s.notice} role="status">{info}</p>}
      {!data && !error && <InlineLoader />}
      {data && (
        <div className={s.columns}>
          <div className={s.personal}>
            <section className={s.card} data-binding={data.linked ? "linked" : "unlinked"}>
              <header><h3><UserRound />{t("Мой Telegram", "My Telegram")}</h3>
                <Status on={data.linked} label={data.linked ? t("Привязан", "Linked") : t("Не привязан", "Not linked")} />
              </header>
              <p>{!ready ? t("Вход через Telegram сейчас недоступен для этой панели.", "Telegram sign-in is unavailable on this panel.")
                : data.linked ? t("Аккаунт можно использовать для входа в панель.", "You can sign in with your linked account.")
                : t("Подтвердите пароль панели и выберите аккаунт Telegram.", "Confirm your panel password and choose your Telegram account.")}</p>
              {(ready || data.linked) && <Button variant={data.linked ? "outline" : "primary"} disabled={busy || dirty}
                onClick={() => ask(data.linked ? "unlink" : "link")}>{data.linked ? titles.unlink : titles.link}</Button>}
              {dirty && <p>{t("Сначала сохраните или сбросьте изменения входа.", "First save or discard your sign-in changes.")}</p>}
            </section>
            <nav className={s.links}>
              <a href="/new/profile"><KeyRound />{t("Пароль и 2FA", "Password and 2FA")}<ArrowUpRight /></a>
              {operationsAccess(can).telegram &&
                <a href="/new/settings?tab=telegram"><Send />{t("Уведомления Telegram", "Telegram alerts")}<ArrowUpRight /></a>}
            </nav>
          </div>
          {data.can_manage && <section className={s.card} data-provider-login={ready ? "on" : "off"}>
            <header><h3><Send />{t("Вход для всей панели", "Panel-wide sign-in")}</h3>
              <Status on={ready} label={ready ? t("Включён", "Enabled") : t("Выключен", "Disabled")} />
            </header>
            {data.callback ? <>
              <div className={s.endpoint}>
                <strong>{t("Адрес возврата", "Callback URL")}</strong>
                <p>{t("В разделе Web Login бота BotFather добавьте адрес панели и ссылку ниже.",
                  "Add the panel address and this callback URL in BotFather under Web Login.")}</p>
                <code>{data.callback}</code>
                <Button type="button" variant="outline" size="sm" onClick={() => copyAddress(data.callback)}
                  leftIcon={<Copy size={14} />}>{t("Скопировать адрес", "Copy address")}</Button>
                {copy && <p role="status">{copy}</p>}
              </div>
              <FormField label="Client ID" htmlFor="signin-client">
                <Input id="signin-client" inputMode="numeric" autoComplete="off" disabled={busy}
                  value={client} onChange={(e) => { setClient(e.target.value.trim()); note(""); }} />
              </FormField>
              <FormField label="Client Secret" htmlFor="signin-secret">
                <Input id="signin-secret" type="password" autoComplete="new-password" value={secret}
                  disabled={busy} onChange={(e) => { setSecret(e.target.value); note(""); }} />
              </FormField>
              <p className={s.help} aria-live="polite">{issue === "client" ? t("Client ID содержит от 4 до 24 цифр.", "Client ID must be 4 to 24 digits.")
                : issue === "secret" ? t("Укажите ключ для этого Client ID. Минимум 16 байт без пробелов.", "Enter the key for this Client ID. At least 16 bytes without spaces.")
                : secret ? t("Новый ключ ещё не сохранён.", "New key not saved yet.")
                : t("Оставьте поле пустым, чтобы использовать сохранённый ключ.", "Key stored. Leave blank to keep it.")}</p>
            </> : <p>{t("Укажите публичный HTTPS-адрес панели в AXOTTLE_PUBLIC_URL.", "Set the public HTTPS address in AXOTTLE_PUBLIC_URL.")}</p>}
            <div className={s.actions}>
              {data.callback && <Button disabled={busy || !!issue || (data.enabled && !dirty)}
                onClick={() => ask("enable")}>{titles.enable}</Button>}
              {dirty ? <Button variant="outline" disabled={busy} onClick={() => reset(data)}>{t("Сбросить", "Discard")}</Button>
                : data.enabled && <Button disabled={busy} variant="outline" onClick={() => ask("disable")}>{titles.disable}</Button>}
            </div>
          </section>}
        </div>
      )}
      {action && <Dialog open size="sm" title={titles[action]} onClose={() => !busy && ask(null)}>
        <form className={s.confirm} onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          void sync(action, String(fields.get("password")), String(fields.get("totp") || ""));
        }}>
          <p>{hints[action]}</p>
          <FormField label={t("Текущий пароль", "Current password")} htmlFor="signin-password">
            <Input required type="password" id="signin-password" name="password" autoComplete="current-password" disabled={busy} />
          </FormField>
          <FormField label={t("Код 2FA, если включена", "2FA code, if enabled")} htmlFor="signin-code">
            <Input id="signin-code" name="totp" type="password" pattern="[0-9]{6}" inputMode="numeric" autoComplete="one-time-code" disabled={busy} />
          </FormField>
          <div className={s.actions}>
            <Button type="button" variant="outline" onClick={() => ask(null)} disabled={busy}>{t("Отмена", "Cancel")}</Button>
            <Button type="submit" loading={busy}>{t("Подтвердить", "Confirm")}</Button>
          </div>
        </form>
      </Dialog>}
    </section>
  );
}
