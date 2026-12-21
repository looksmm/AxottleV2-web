"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Copy, KeyRound, RefreshCw, Send, UserRound } from "lucide-react";
import { APIError, request } from "@/lib/api";
import { useSession, useText } from "@/lib/state";
import { SectionIntro } from "../section-intro";
import { Dialog } from "../dialog";
import { Button } from "../button";
import { FormField, Input } from "../input";
import { InlineLoader } from "../state";
import { operationsAccess } from "../operations/access.cjs";
import {
  AccountChanged,
  accountSnapshot,
  authorizationURL,
  changeRequest,
  matchesChange,
  mayConfigure,
  originFor,
  parseSignIn,
  providerIssue,
  sameSnapshot,
  unchanged,
  type Change,
  type SignIn,
  type Snapshot,
} from "./sign-in-model";
import s from "./sign-in.module.css";

const endpoint = "workspace/telegram";
type Draft = { client: string; secret: string; base: SignIn };
type Message =
  | "account"
  | "access"
  | "rejected"
  | "retry"
  | "unconfirmed"
  | "unavailable"
  | "changed"
  | "linked"
  | "unlinked"
  | "saved"
  | "linkFailed";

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
  return (
    <span className={s.status} data-on={on}>
      {label}
    </span>
  );
}

function Result({ code }: { code: Message }) {
  const t = useText();
  const success = ["saved", "linked", "unlinked"].includes(code);
  const messages: Record<Message, string> = {
    account: t("Аккаунт изменился. Перезагрузите страницу.", "Account changed. Reload this page."),
    access: t("Доступ к настройкам входа закрыт.", "Access to sign-in settings was denied."),
    rejected: t(
      "Действие отклонено. Обновите данные и проверьте пароль, права и свежий код 2FA.",
      "Action denied. Refresh and check your permissions, password and a fresh 2FA code.",
    ),
    retry: t("Слишком много попыток. Попробуйте позже.", "Too many attempts. Try later."),
    unconfirmed: t(
      "Результат не подтверждён. Обновите данные и сверьте состояние перед повтором.",
      "Change unconfirmed. Refresh and check the current status before retrying.",
    ),
    unavailable: t(
      "Не удалось загрузить настройки. Обновите данные.",
      "Could not load settings. Refresh the page data.",
    ),
    changed: t(
      "Настройки изменились. Проверьте текущие значения.",
      "Settings changed. Review the current values.",
    ),
    linked: t("Telegram привязан.", "Telegram linked."),
    unlinked: t("Привязка снята.", "Telegram unlinked."),
    saved: t("Настройки входа сохранены.", "Sign-in settings saved."),
    linkFailed: t(
      "Привязку не удалось подтвердить. Проверьте аккаунт и повторите.",
      "Could not confirm the link. Check your account and retry.",
    ),
  };
  return (
    <p
      className={success ? s.notice : s.alert}
      data-sign-in-notice={code}
      role={success ? "status" : "alert"}
    >
      {messages[code]}
    </p>
  );
}

// A session change invalidates both the typed key and any pending confirmation.
export function SignInPanel() {
  const { me } = useSession();
  const owner = mayConfigure(me);
  return <Methods key={JSON.stringify([me?.id, owner])} id={me?.id ?? ""} owner={owner} />;
}

function Methods({ id, owner }: { id: string; owner: boolean }) {
  const t = useText();
  const { can } = useSession();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState<Message | null>(null);
  const [action, ask] = useState<Change | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const active = useRef<{ ctrl: AbortController; probe: boolean } | null>(null);
  const callback = useRef<string | null>(null);
  const data = snapshot?.settings;
  const client = draft?.client ?? data?.client_id ?? "";
  const secret = draft?.secret ?? "";
  const ready = !!data?.enabled && !!data.configured && !!data.callback;
  const dirty = !!draft;
  const conflict = !!(draft && data && !unchanged(draft.base, data));
  const issue = data && providerIssue(data, client, secret);
  const noPassword = snapshot?.password === false;
  const titles = {
    link: t("Привязать Telegram", "Link Telegram"),
    unlink: t("Отвязать Telegram", "Unlink Telegram"),
    enable: data?.enabled ? t("Сохранить настройки", "Save changes") : t("Включить вход", "Enable sign-in"),
    disable: t("Отключить вход", "Disable sign-in"),
  };
  function edit(nextClient: string, nextSecret: string) {
    if (!data?.can_manage || busy || conflict) return;
    setDraft(
      nextClient === data.client_id && !nextSecret
        ? null
        : { client: nextClient, secret: nextSecret, base: data },
    );
    notify(null);
  }
  async function sync(change?: Change, password = "", totp = "", probe = false) {
    if (active.current) {
      if (!active.current.probe || probe) return;
      active.current.ctrl.abort();
    }
    if (
      change &&
      (!snapshot ||
        conflict ||
        noPassword ||
        !password ||
        (snapshot.totp === true && !totp) ||
        (totp && !/^[0-9]{6}$/.test(totp)))
    )
      return;
    const ctrl = new AbortController();
    active.current = { ctrl, probe };
    if (!probe) {
      setBusy(true);
      notify(null);
    }
    let sent = false;
    let acknowledged = false;
    const options = () => ({
      project: "",
      signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(15000)]),
    });
    async function read(): Promise<Snapshot> {
      // Either read may revoke access. Clear sensitive controls as soon as the
      // first restriction arrives, even if the other endpoint is still busy.
      function restrict(manage: boolean, password?: boolean) {
        if (ctrl.signal.aborted || !snapshot) return;
        if (
          (!manage && snapshot.settings.can_manage) ||
          (password === false && snapshot.password !== false)
        ) {
          setDraft(null);
          ask(null);
          setSnapshot(null);
          notify(null);
        }
      }
      const [settings, account] = await Promise.all([
        request<unknown>(endpoint, options()).then((raw) => {
          const provider = parseSignIn(raw);
          restrict(provider.can_manage);
          return provider;
        }),
        request<unknown>("auth/me", options()).then((raw) => {
          const actor = accountSnapshot(raw, id);
          restrict(actor.manage, actor.password);
          return actor;
        }),
      ]);
      if (!owner || !account.manage) settings.can_manage = false;
      return { settings, password: account.password, totp: account.totp };
    }
    function apply(next: Snapshot) {
      setSnapshot(next);
      if (!next.settings.can_manage || next.password === false || !next.settings.callback) setDraft(null);
    }
    try {
      const fresh = await read();
      if (ctrl.signal.aborted) return;
      const current = fresh.settings;
      if (!change) {
        apply(fresh);
        if (snapshot && !sameSnapshot(snapshot, fresh)) {
          ask(null);
          notify("changed");
        }
        if (callback.current)
          notify(callback.current === "linked" && current.linked ? "linked" : "linkFailed");
        callback.current = null;
        return;
      }
      const payload = changeRequest(change, current, client, secret);
      if (!snapshot || !sameSnapshot(snapshot, fresh) || !payload || fresh.password === false) {
        apply(fresh);
        ask(null);
        notify("changed");
        return;
      }
      sent = true;
      const reply = await request<Record<string, unknown>>(endpoint + payload.path, {
        ...options(),
        method: "POST",
        body: { ...payload.fields, password, totp_code: totp },
      });
      if (ctrl.signal.aborted) return;
      acknowledged = true;
      ask(null);
      setDraft(null);
      if (change === "link") {
        const url = authorizationURL(reply.url, current);
        setSnapshot(null);
        location.assign(url);
        return;
      }
      const expected = change === "unlink" ? { ...current, linked: false } : parseSignIn(reply);
      if (
        (change === "unlink" && reply.linked !== false) ||
        !matchesChange(change, current, expected, client)
      )
        throw Error();
      const verified = await read();
      if (ctrl.signal.aborted) return;
      if (!unchanged(expected, verified.settings)) throw Error();
      apply(verified);
      notify(change === "unlink" ? "unlinked" : "saved");
    } catch (e) {
      if (ctrl.signal.aborted) return;
      const status = e instanceof APIError ? e.status : 0;
      // Do not retain a provider secret across an operation with unknown outcome or access.
      setDraft(null);
      ask(null);
      setSnapshot(null);
      notify(
        e instanceof AccountChanged
          ? "account"
          : acknowledged
            ? "unconfirmed"
            : status === 401 || status === 403
              ? sent
                ? "rejected"
                : "access"
              : status === 429
                ? "retry"
                : sent
                  ? "unconfirmed"
                  : "unavailable",
      );
    } finally {
      if (active.current?.ctrl === ctrl) {
        ctrl.abort();
        active.current = null;
        if (!probe) setBusy(false);
      }
    }
  }

  useEffect(() => {
    callback.current ??= returnedFromTelegram();
    void sync();
    return () => {
      active.current?.ctrl.abort();
      active.current = null;
    };
  }, []);
  useEffect(() => {
    if (!snapshot) return;
    const check = () => {
      if (!document.hidden) void sync(undefined, "", "", true);
    };
    document.addEventListener("visibilitychange", check);
    const timer = action || dirty ? setInterval(check, 30000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", check);
      clearInterval(timer);
    };
  }, [snapshot, action, dirty]);

  const personal = data?.linked ? "unlink" : "link";
  const hints = {
    link: t(
      "Подтвердите пароль панели и выберите аккаунт в Telegram в течение 5 минут.",
      "Confirm your panel password and choose your account in Telegram within 5 minutes.",
    ),
    unlink: t(
      "Следующий вход в панель потребует пароль. Другие аккаунты сохранят свои привязки.",
      "Use your password next time you sign in. Other accounts keep their links.",
    ),
    disable: t(
      "Вход через Telegram станет недоступен для всех. Панель сохранит ключ и привязки.",
      "Telegram sign-in will be unavailable to everyone. The panel will keep the key and account links.",
    ),
    enable:
      data?.configured && client !== data.client_id
        ? t(
            "После смены Client ID пользователям нужно снова привязать Telegram.",
            "After changing the Client ID, users will have to link Telegram again.",
          )
        : t(
            "Настройки входа изменятся для всех пользователей панели.",
            "This change applies to everyone on the panel.",
          ),
  };
  return (
    <section
      className={s.root}
      data-engine-screen="auth"
      data-sign-in={data ? "ready" : message ? "error" : "loading"}
      data-settings-dirty={dirty}
    >
      <SectionIntro
        compact
        nested
        art="key"
        title={t("Способы входа", "Sign-in methods")}
        description={t(
          "Свяжите свой аккаунт с Telegram. Если у вас включена 2FA, после Telegram понадобится код.",
          "Link your Telegram account. If two-factor authentication is enabled, you’ll also need your code.",
        )}
        actions={
          <Button
            variant="outline"
            type="button"
            disabled={busy || !!action}
            onClick={() => void sync()}
            leftIcon={<RefreshCw size={15} aria-hidden />}
          >
            {t("Обновить", "Refresh")}
          </Button>
        }
      />
      {message && <Result code={message} />}
      {!data && !message && <InlineLoader />}
      {snapshot && data && (
        <div className={s.columns} data-managed={data.can_manage}>
          <div className={s.personal}>
            <section className={s.card} data-binding={data.linked ? "linked" : "unlinked"}>
              <header>
                <h3>
                  <UserRound aria-hidden />
                  {t("Мой Telegram", "My Telegram")}
                </h3>
                <Status
                  on={data.linked}
                  label={data.linked ? t("Привязан", "Linked") : t("Не привязан", "Not linked")}
                />
              </header>
              <dl className={s.methods}>
                <div data-signin-method="password">
                  <dt>{t("Пароль панели", "Panel password")}</dt>
                  <dd>
                    {snapshot.password === undefined
                      ? t("Нет данных", "Unknown")
                      : snapshot.password
                        ? t("Задан", "Set")
                        : t("Не задан", "Not set")}
                  </dd>
                </div>
                <div data-signin-method="totp">
                  <dt>2FA</dt>
                  <dd>
                    {snapshot.totp === undefined
                      ? t("Нет данных", "Unknown")
                      : snapshot.totp
                        ? t("Включена", "Enabled")
                        : t("Выключена", "Off")}
                  </dd>
                </div>
                <div data-signin-method="telegram">
                  <dt>{t("Вход через Telegram", "Telegram sign-in")}</dt>
                  <dd>
                    {!ready
                      ? t("Недоступен", "Unavailable")
                      : data.linked
                        ? t("Доступен", "Available")
                        : t("Нужна привязка", "Link required")}
                  </dd>
                </div>
              </dl>
              <p>
                {noPassword
                  ? t(
                      "Для подтверждения действий нужен пароль панели. Проверьте настройки в профиле.",
                      "Set a panel password in your profile to confirm changes.",
                    )
                  : dirty
                    ? t(
                        "Чтобы изменить привязку, сохраните или сбросьте правки для всей панели.",
                        "Save or discard the panel settings before changing your link.",
                      )
                    : !ready
                      ? data.linked
                        ? t(
                            "Привязка сохранена. Пока вход через Telegram отключён, используйте пароль.",
                            "Your account is still linked. Use your password while Telegram sign-in is unavailable.",
                          )
                        : data.can_manage
                          ? t(
                              "Сначала настройте и включите Telegram для панели.",
                              "Set up and enable Telegram for the panel first.",
                            )
                          : t(
                              "Обратитесь к администратору панели, чтобы включить вход через Telegram.",
                              "Ask your panel administrator to enable Telegram sign-in.",
                            )
                      : data.linked
                        ? t(
                            "Вы можете выбрать Telegram на странице входа.",
                            "You can choose Telegram on the sign-in page.",
                          )
                        : t(
                            "Подтвердите пароль панели и выберите аккаунт Telegram.",
                            "Confirm your panel password and choose your Telegram account.",
                          )}
              </p>
              {(ready || data.linked) && (
                <Button
                  variant={data.linked ? "outline" : "primary"}
                  type="button"
                  disabled={busy || dirty || noPassword}
                  onClick={() => ask(personal)}
                >
                  {titles[personal]}
                </Button>
              )}
            </section>
            <nav className={s.links} aria-label={t("Связанные настройки", "Related settings")}>
              <a href="/new/profile">
                <KeyRound aria-hidden />
                {t("Пароль и 2FA", "Password and 2FA")}
                <ArrowUpRight aria-hidden />
              </a>
              {operationsAccess(can).telegram && (
                <a href="/new/settings?tab=telegram">
                  <Send aria-hidden />
                  {t("Уведомления Telegram", "Telegram alerts")}
                  <ArrowUpRight aria-hidden />
                </a>
              )}
            </nav>
          </div>
          {data.can_manage && (
            <section
              className={s.card}
              data-provider-login={ready ? "on" : "off"}
              data-provider-draft={conflict ? "conflict" : dirty ? "dirty" : "clean"}
            >
              <header>
                <h3>
                  <Send aria-hidden />
                  {t("Вход для всей панели", "Panel-wide sign-in")}
                </h3>
                <Status
                  on={ready}
                  label={
                    ready
                      ? t("Включён", "Enabled")
                      : data.enabled
                        ? t("Недоступен", "Unavailable")
                        : t("Выключен", "Disabled")
                  }
                />
              </header>
              {data.callback ? (
                <>
                  <div className={s.step}>
                    <h4>
                      <span>1</span>
                      {t("Адреса для BotFather", "BotFather URLs")}
                    </h4>
                    <p>
                      {t(
                        "В разделе Web Login укажите адрес панели и адрес возврата.",
                        "Enter the panel origin and callback URL in Web Login.",
                      )}
                    </p>
                    <div className={s.addresses} key={data.callback}>
                      <Address value={originFor(data.callback)} kind="origin" />
                      <Address value={data.callback} kind="callback" />
                    </div>
                  </div>
                  <div className={s.step}>
                    <h4>
                      <span>2</span>
                      {t("Ключи входа", "Sign-in credentials")}
                    </h4>
                    <div className={s.fields}>
                      <FormField label="Client ID" htmlFor="signin-client">
                        <Input
                          id="signin-client"
                          inputMode="numeric"
                          autoComplete="off"
                          disabled={busy || noPassword || conflict}
                          value={client}
                          onChange={(e) => edit(e.target.value.trim(), secret)}
                          invalid={dirty && issue === "client"}
                          aria-describedby="signin-help"
                        />
                      </FormField>
                      <FormField label="Client Secret" htmlFor="signin-secret">
                        <Input
                          id="signin-secret"
                          type="password"
                          autoComplete="new-password"
                          value={secret}
                          disabled={busy || noPassword || conflict}
                          onChange={(e) => edit(client, e.target.value)}
                          invalid={dirty && issue === "secret"}
                          aria-describedby="signin-help"
                        />
                      </FormField>
                    </div>
                    <p className={s.help} id="signin-help" aria-live="polite">
                      {issue === "client"
                        ? t("Client ID содержит от 4 до 24 цифр.", "Client ID must be 4 to 24 digits.")
                        : issue === "secret"
                          ? t(
                              "Укажите ключ для этого Client ID. Минимум 16 байт без пробелов.",
                              "Enter the key for this Client ID. At least 16 bytes without spaces.",
                            )
                          : secret
                            ? t(
                                "Новый ключ заменит сохранённый после подтверждения.",
                                "The new key will be stored after confirmation.",
                              )
                            : t(
                                "Ключ сохранён. Оставьте поле пустым, чтобы использовать его снова.",
                                "Key stored. Leave blank to keep it.",
                              )}
                    </p>
                  </div>
                </>
              ) : (
                <p className={s.prompt}>
                  {t(
                    "Укажите публичный HTTPS-адрес панели в AXOTTLE_PUBLIC_URL.",
                    "Set the public HTTPS address in AXOTTLE_PUBLIC_URL.",
                  )}
                </p>
              )}
              {dirty && (
                <div className={s.prompt} role="status">
                  <strong>
                    {conflict
                      ? t("Настройки изменились в другой вкладке.", "Settings changed elsewhere.")
                      : t("Изменения не сохранены", "Unsaved changes")}
                  </strong>
                  {data.client_id && (
                    <div>
                      {t("Действующий Client ID", "Current client ID")} · {data.client_id}
                    </div>
                  )}
                  {conflict
                    ? t(
                        "Сбросьте правки и проверьте новые настройки.",
                        "Discard edits to review the updated settings.",
                      )
                    : data.configured && client !== data.client_id && hints.enable}
                </div>
              )}
              <div className={s.actions}>
                {data.callback && (
                  <Button
                    type="button"
                    disabled={busy || noPassword || !!issue || conflict || (data.enabled && !dirty)}
                    onClick={() => ask("enable")}
                  >
                    {titles.enable}
                  </Button>
                )}
                {dirty ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setDraft(null);
                      notify(null);
                    }}
                  >
                    {t("Сбросить", "Discard")}
                  </Button>
                ) : (
                  data.enabled && (
                    <Button
                      type="button"
                      disabled={busy || noPassword}
                      variant="outline"
                      onClick={() => ask("disable")}
                    >
                      {titles.disable}
                    </Button>
                  )
                )}
              </div>
            </section>
          )}
        </div>
      )}
      {action && snapshot && (
        <Dialog open size="sm" title={titles[action]} onClose={() => !busy && ask(null)}>
          <form
            className={s.confirm}
            data-signin-confirm={action}
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              const form = event.currentTarget;
              const fields = new FormData(form);
              form.reset();
              void sync(action, String(fields.get("password") || ""), String(fields.get("totp") || ""));
            }}
          >
            <div className={s.scope}>
              <strong>
                {action === "enable" || action === "disable"
                  ? t("Вся панель", "All panel users")
                  : t("Только мой аккаунт", "My account only")}
              </strong>
              {action === "enable" && <div>Client ID · {client}</div>}
              <p>{hints[action]}</p>
            </div>
            <FormField label={t("Текущий пароль", "Current password")} htmlFor="signin-password">
              <Input
                required
                type="password"
                id="signin-password"
                name="password"
                autoComplete="current-password"
                disabled={busy}
              />
            </FormField>
            {snapshot.totp !== false && (
              <FormField
                label={
                  snapshot.totp
                    ? t("Свежий код 2FA", "Fresh 2FA code")
                    : t("Код 2FA, если включена", "2FA code, if enabled")
                }
                htmlFor="signin-code"
              >
                <Input
                  id="signin-code"
                  name="totp"
                  type="password"
                  required={snapshot.totp === true}
                  pattern="[0-9]{6}"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  disabled={busy}
                />
              </FormField>
            )}
            <div className={s.actions}>
              <Button type="button" variant="outline" onClick={() => ask(null)} disabled={busy}>
                {t("Отмена", "Cancel")}
              </Button>
              <Button type="submit" disabled={busy} loading={busy}>
                {t("Подтвердить", "Confirm")}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}

function Address({ value, kind }: { value: string; kind: "origin" | "callback" }) {
  const t = useText();
  const [copy, setCopy] = useState<"ok" | "failed">();
  const label = kind === "origin" ? t("Адрес панели", "Panel origin") : t("Адрес возврата", "Callback URL");
  useEffect(() => {
    if (!copy) return;
    const timer = setTimeout(() => setCopy(undefined), 3500);
    return () => clearTimeout(timer);
  }, [copy]);
  return (
    <div className={s.address}>
      <div>
        <p>{label}</p>
        <code>{value}</code>
      </div>
      <Button
        type="button"
        size="icon"
        variant="outline"
        data-signin-copy={kind}
        aria-label={
          kind === "origin"
            ? t("Скопировать адрес панели", "Copy panel origin")
            : t("Скопировать адрес", "Copy address")
        }
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopy("ok");
          } catch {
            setCopy("failed");
          }
        }}
      >
        {copy === "ok" ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
      </Button>
      {copy && (
        <p role="status">
          {copy === "ok"
            ? t("Скопировано", "Copied")
            : t("Выделите адрес и скопируйте вручную.", "Select and copy the address manually.")}
        </p>
      )}
    </div>
  );
}
