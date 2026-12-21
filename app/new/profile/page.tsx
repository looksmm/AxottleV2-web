"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Clock, KeyRound, Monitor, ShieldCheck } from "lucide-react";
import { Button } from "@/components/new/button";
import { Dialog } from "@/components/new/dialog";
import { FormField, Input } from "@/components/new/input";
import { PageHeader } from "@/components/new/feedback";
import { StatusLabel } from "@/components/new/section-nav";
import { request } from "@/lib/api";
import { useSession, useText } from "@/lib/state";
import { usePresentation } from "@/lib/presentation";
import { accountClient, type AccountState, type Action, type Enrollment, type Factor, type Result } from "./account";
import s from "./profile.module.css";

type Text = ReturnType<typeof useText>;
type Submit = (action: Action) => Promise<Result | null>;
type Step = "setup" | "confirm" | "disable";
type Notice = { bad?: boolean; text: string; expected?: Factor };

function reason(result: Extract<Result, { kind: "error" }>, t: Text, password = false) {
  return {
    missing: t("Введите текущий и новый пароли.", "Enter both the current and new passwords."),
    blank: t("Новый пароль не может состоять только из пробелов.", "The new password cannot contain only spaces."),
    length: t("Длина нового пароля должна быть от 8 до 72 байт.", "The new password must be 8–72 bytes long."),
    mismatch: t("Повторный ввод не совпадает с новым паролем.", "The new passwords do not match."),
    unchanged: t("Новый пароль совпадает с текущим.", "Choose a password different from your current one."),
    code: t("Введите шесть цифр из приложения.", "Enter six digits from your authenticator."),
    limited: t("Слишком много попыток. Подождите перед повтором.", "Too many attempts. Wait before trying again."),
    rejected: password ? t("Пароль не изменён. Проверьте текущий пароль.", "Password unchanged. Check your current password.")
      : t("Проверьте пароль и используйте свежий код из приложения.", "Check the password and use a fresh authenticator code."),
    unknown: password
      ? t("Не удалось подтвердить смену пароля. Проверьте вход в другом окне, прежде чем повторять.",
        "Password change unconfirmed. Verify sign-in in another window before trying again.")
      : t("Результат не подтверждён. Сверьте состояние аккаунта перед повтором.",
        "Result unconfirmed. Check the account status before retrying."),
    changed: t("Настройки входа изменились. Проверьте актуальный статус.", "Sign-in settings changed. Review the latest status."),
    unavailable: t("Не удалось проверить аккаунт. Обновите данные.", "Could not verify the account. Refresh its details."),
  }[result.reason];
}

function Message({ value }: { value?: Notice }) {
  return value ? <p className={s.notice} role={value.bad ? "alert" : "status"}>{value.text}</p> : null;
}

function PasswordPanel({ submit, state }: { submit: Submit; state: AccountState }) {
  const t = useText();
  const [notice, setNotice] = useState<Notice>();
  const form = useRef<HTMLFormElement>(null);
  const locked = state.reading || !!state.busy;
  useEffect(() => {
    const clear = () => form.current?.reset();
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, []);
  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const field = (name: string) => (event.currentTarget.elements.namedItem(name) as HTMLInputElement).value;
    setNotice(undefined);
    const result = await submit({ kind: "password", old: field("old-password"),
      password: field("new-password"), repeat: field("repeat-password") });
    if (!result) return;
    if (result.kind === "error") {
      if (!["length", "mismatch", "unchanged", "missing", "blank"].includes(result.reason)) form.current?.reset();
      setNotice({ bad: true, text: reason(result, t, true) });
    } else {
      form.current?.reset();
      setNotice({ text: t("Пароль изменён. Остальные сеансы завершены.", "Password changed. Other sessions are signed out.") });
    }
  }
  return <section className={s.card} data-account-password="">
    <header className={s.heading}><KeyRound aria-hidden size={19} /><h2>{t("Сменить пароль", "Change password")}</h2></header>
    {!state.identity?.has_password ? <p className={s.note}>{t(
      "Для этого аккаунта не задан пароль. Обратитесь к администратору, чтобы добавить вход по паролю.",
      "This account has no password. Ask your administrator to enable password sign-in.")}</p> :
      <form className={s.stack} data-password-form="" ref={form} onSubmit={change} onInput={() => setNotice(undefined)}>
        <FormField label={t("Текущий пароль", "Current password")} htmlFor="old-password">
          <Input id="old-password" type="password" autoComplete="current-password" required disabled={!!state.busy} />
        </FormField>
        <FormField label={t("Новый пароль", "New password")} htmlFor="new-password" hint={t(
          "От 8 до 72 байт. Буква кириллицы обычно занимает два байта.",
          "8 to 72 bytes. Some characters take more than one byte.")}>
          <Input id="new-password" type="password" autoComplete="new-password" required disabled={!!state.busy} />
        </FormField>
        <FormField label={t("Повторите пароль", "Confirm password")} htmlFor="repeat-password">
          <Input id="repeat-password" type="password" autoComplete="new-password" required disabled={!!state.busy} />
        </FormField>
        <p className={s.inset}>{t("После смены пароля все другие сеансы завершатся. Этот останется открытым.",
          "Changing the password ends all other sessions. This one stays open.")}</p>
        <Message value={notice} />
        <Button type="submit" className={s.cta} loading={state.busy === "password"} disabled={locked}>
          {t("Изменить пароль", "Change password")}
        </Button>
      </form>}
  </section>;
}

type FactorProps = {
  step: Step;
  state: AccountState;
  submit: Submit;
  finish: (notice?: Notice) => void;
};

function FactorDialog({ step, state, submit, finish }: FactorProps) {
  const t = useText();
  const password = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  const enrollment = useRef<Enrollment | null>(null);
  const [scanning, scan] = useState(false);
  const [manual, reveal] = useState(false);
  const [message, show] = useState<Notice>();
  const disable = step === "disable";
  const setup = step === "setup" && !scanning;
  const locked = state.reading || !!state.busy;
  const pending = state.factor === "pending";

  useEffect(() => {
    if (scanning && !pending) finish({ bad: true, text: reason({ kind: "error", reason: "changed" }, t) });
  }, [scanning, pending, finish, t]);

  useEffect(() => {
    const clear = () => {
      if (password.current) password.current.value = "";
      if (code.current) code.current.value = "";
      enrollment.current = null;
    };
    const close = () => { clear(); finish(); };
    const hide = () => { if (document.hidden) reveal(false); };
    window.addEventListener("pagehide", close);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clear();
      window.removeEventListener("pagehide", close);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [finish]);
  async function next(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !password.current) return;
    const current = password.current.value;
    show(undefined);
    const result = await submit(setup ? { kind: "setup", password: current }
      : { kind: disable ? "disable" : "confirm", password: current, code: code.current?.value || "" });
    if (!result || !password.current) return;
    if (result.kind === "setup") {
      enrollment.current = result.enrollment;
      scan(true);
      return;
    }
    password.current.value = "";
    if (code.current) code.current.value = "";
    reveal(false);
    if (result.kind === "error") {
      const problem = { bad: true, text: setup && result.reason === "rejected"
        ? t("Не удалось начать настройку. Проверьте пароль.", "Could not start setup. Check your password.")
        : reason(result, t) };
      if (["changed", "unknown", "unavailable"].includes(result.reason)) finish(problem);
      else show(problem);
    } else finish({ expected: disable ? "off" : "enabled",
      text: disable ? t("Двухфакторная защита отключена.", "Two-factor protection disabled.")
      : t("Вход с кодом из приложения включён.", "Authenticator sign-in enabled.") });
  }
  const qr = scanning && pending && enrollment.current;
  return <Dialog open size="sm" onClose={() => { if (!state.busy) finish(); }}
    title={disable ? t("Отключить защиту", "Disable protection") : t("Двухфакторная защита", "Two-factor protection")}>
    <form className={s.dialog} onSubmit={next} data-factor-form={setup ? "setup" : disable ? "disable" : "confirm"}>
      <p className={s.note}>{disable
        ? t("После отключения для входа больше не понадобится код из приложения.",
          "After disabling protection, sign-in will no longer require a code.")
        : setup ? pending ? t("Новый QR-код заменит прежний ключ настройки.", "The new QR code will replace your previous setup key.")
          : t("Подтвердите пароль, чтобы получить QR-код.", "Enter your current password to get a QR code.")
        : qr ? t("Отсканируйте QR-код в приложении-аутентификаторе. Не передавайте код и ключ другим людям.",
          "Scan the QR code in your authenticator. Keep the code and setup key private.")
          : t("Введите код из приложения, в которое уже добавили аккаунт.", "Enter a code from the app where you added this account.")}</p>
      <FormField label={t("Текущий пароль", "Current password")}>
        <Input ref={password} id={disable ? "disable-password" : "enroll-password"} type="password"
          autoComplete="current-password" required disabled={!!state.busy} />
      </FormField>
      {qr && <div className={s.setup}>
        <div className={s.qr}><QRCodeSVG value={qr.uri} size={180} title={t("Код настройки 2FA", "2FA setup code")} /></div>
        <Button type="button" variant="outline" aria-expanded={manual} disabled={locked}
          onClick={() => reveal(!manual)}>{manual ? t("Скрыть ключ", "Hide key") : t("Показать ключ", "Show key")}</Button>
        {manual && <code className={s.secret}>{qr.secret}</code>}
      </div>}
      {!setup && <FormField label={t("Код из приложения", "Authenticator code")}>
        <Input ref={code} id={disable ? "mfa-code" : "enroll-code"} type="password" inputMode="numeric"
          autoComplete="one-time-code" pattern="[0-9]{6}" required disabled={!!state.busy} />
      </FormField>}
      <Message value={message} />
      <div className={s.actions}>
        <Button type="button" variant="outline" disabled={!!state.busy} onClick={() => finish()}>{t("Отмена", "Cancel")}</Button>
        <Button type="submit" variant={disable ? "danger" : "primary"} loading={!!state.busy} disabled={locked}>
          {disable ? t("Подтвердить отключение", "Confirm disabling")
            : setup ? pending ? t("Создать новый QR-код", "Generate new QR code") : t("Продолжить", "Continue")
              : t("Подтвердить и включить", "Confirm and enable")}
        </Button>
      </div>
    </form>
  </Dialog>;
}

function FactorPanel({ state, submit, reload, tools }: {
  state: AccountState; submit: Submit; reload: () => void; tools: boolean;
}) {
  const t = useText();
  const [dialog, open] = useState<Step>();
  const [notice, setNotice] = useState<Notice>();
  const finish = useCallback((value?: Notice) => {
    open(undefined);
    setNotice(value);
  }, []);
  const locked = !!state.busy || state.reading;
  const { factor } = state;
  const labels: Record<Factor, [string, string, string]> = {
    enabled: ["ok", t("Включена", "Enabled"), t("Для входа нужен одноразовый код из приложения.",
      "Sign-in requires a one-time authenticator code.")],
    pending: ["warn", t("Ожидает подтверждения", "Awaiting confirmation"), t(
      "Защита ещё не включена. Если уже добавили аккаунт в приложение, подтвердите код. Новый QR-код заменит прежний.",
      "Protection is not active yet. Confirm a code if the app already has this account. A new QR code replaces the old key.")],
    off: ["idle", t("Выключена", "Off"), t("Добавьте код из приложения как второй шаг входа.",
      "Add an authenticator code as the second sign-in step.")],
  };
  useEffect(() => {
    if (dialog && (!factor || !state.identity?.has_password || (dialog === "disable") !== (factor === "enabled") ||
        (dialog === "confirm" && factor !== "pending"))) open(undefined);
  }, [dialog, factor, state.identity?.has_password]);
  const start = (step: Step) => {
    if (locked) return;
    setNotice(undefined);
    open(step);
  };
  return <section className={s.card} data-account-totp="" data-state={factor || (state.reading ? "loading" : "error")}>
    <header className={s.heading}><ShieldCheck aria-hidden size={19} /><h2>{t("Двухфакторная защита", "Two-factor protection")}</h2></header>
    {factor ? <>
      <div className={s.inset}>
        <StatusLabel tone={labels[factor][0]}>{labels[factor][1]}</StatusLabel>
        <p>{labels[factor][2]}</p>
      </div>
      {!state.identity?.has_password ? <p className={s.note}>
        {t("Для изменения защиты нужен пароль аккаунта.", "Changing protection requires an account password.")}
      </p> : <div className={s.actions}>
        {factor === "pending" && <Button type="button" disabled={locked} onClick={() => start("confirm")}>
          {t("Подтвердить код", "Confirm code")}
        </Button>}
        {factor === "enabled"
          ? <Button type="button" variant="outline" disabled={locked} onClick={() => start("disable")}>
            {t("Отключить защиту", "Disable protection")}
          </Button>
          : <Button type="button" variant={factor === "pending" ? "outline" : "primary"} disabled={locked} onClick={() => start("setup")}>
            {factor === "pending" ? t("Новый QR-код", "New QR code") : t("Настроить защиту", "Set up protection")}
          </Button>}
      </div>}
    </> : state.reading ? <p role="status">{t("Проверяем статус…", "Checking status…")}</p> :
      <div className={s.actions} role="alert">
        <p>{t("Не удалось проверить статус защиты.", "Could not verify protection status.")}</p>
        <Button type="button" variant="outline" disabled={locked} onClick={reload}>{t("Повторить", "Retry")}</Button>
      </div>}
    {(!notice?.expected || notice.expected === factor) && <Message value={notice} />}
    {tools && <div className={s.telegram}>
      <h3>{t("Вход через Telegram", "Sign in with Telegram")}</h3>
      <p className={s.note}>{t("Управляйте личной привязкой Telegram в настройках входа.",
        "Manage your personal Telegram connection in sign-in settings.")}</p>
      <a href="/new/settings?tab=auth">{t("Настройки входа ↗", "Sign-in settings ↗")}</a>
    </div>}
    {dialog && factor && state.identity?.has_password && <FactorDialog step={dialog} state={state} submit={submit} finish={finish} />}
  </section>;
}

function Sessions({ state, reload, submit }: { state: AccountState; submit: Submit; reload: () => void }) {
  const t = useText();
  const [notice, setNotice] = useState<Notice>();
  const locked = !!state.busy || state.reading;
  const list = state.sessions;
  const format = (date: string) => <time dateTime={date}>{new Date(date).toLocaleString(t("ru-RU", "en-GB"),
    { dateStyle: "medium", timeStyle: "short" })}</time>;
  async function revoke() {
    if (locked || !list || list.total < 2) return;
    if (!window.confirm(t(
      "Завершить все другие сеансы? На остальных устройствах понадобится снова войти. Этот сеанс останется открытым.",
      "Sign out all other sessions? Other devices will have to sign in again. This session will stay open."))) return;
    setNotice(undefined);
    const result = await submit({ kind: "revoke" });
    if (result?.kind === "complete") setNotice({ text: t("Завершено сеансов · ", "Sessions closed · ") + result.revoked });
    else if (result?.kind === "error") setNotice({ bad: true, text: result.reason === "rejected"
      ? t("Не удалось завершить другие сеансы.", "Could not sign out other sessions.") : reason(result, t) });
  }
  return <section className={s.card} data-account-sessions="" aria-busy={state.reading}>
    <header className={s.line}>
      <div className={s.heading}>
        <Clock aria-hidden size={19} />
        <h2>{t("Активные сеансы", "Active sessions")}</h2>
        {list && <StatusLabel tone="idle">{list.total}</StatusLabel>}
      </div>
      <Button type="button" variant="outline" aria-label={t("Обновить сеансы", "Refresh sessions")} onClick={reload} disabled={locked}>
        {t("Обновить", "Refresh")}
      </Button>
    </header>
    <Message value={notice} />
    {!list ? <p role={state.reading ? "status" : "alert"}>{state.reading
      ? t("Обновляем сеансы…", "Refreshing sessions…")
      : t("Список сеансов недоступен. Повторите обновление.", "Session list unavailable. Try refreshing.")}</p> : <>
      <p className={s.note}>{t("Время указано для вашего устройства.", "Times are shown in your local time zone.")}</p>
      <ul className={s.sessions} role="list">
        {list.items.map((row, i) => <li key={i} data-current={row.current}>
          <div className={s.heading}>
            <Monitor size={16} aria-hidden />
            <strong>{row.current ? t("Этот сеанс", "Current session") : t("Другой сеанс", "Other session")}</strong>
          </div>
          <dl>
            <div><dt>{t("Вход", "Signed in")}</dt><dd>{format(row.started_at)}</dd></div>
            <div><dt>{t("До", "Until")}</dt><dd>{format(row.expires_at)}</dd></div>
          </dl>
        </li>)}
      </ul>
      {list.total > list.items.length && <p className={s.note}>{t("Показано", "Showing")} {list.items.length} / {list.total}</p>}
      {list.total > 1 && <div className={s.line}>
        <p className={s.note}>{t("На остальных устройствах понадобится снова войти.", "Other devices will have to sign in again.")}</p>
        <Button type="button" variant="outline" loading={state.busy === "revoke"} onClick={revoke} disabled={locked}>
          {t("Завершить другие сеансы", "Sign out other sessions")}
        </Button>
      </div>}
    </>}
  </section>;
}

function AccountPage({ id, tools }: { id: string; tools: boolean }) {
  const t = useText();
  const [state, update] = useState<AccountState>({ reading: true });
  const client = useRef<ReturnType<typeof accountClient> | null>(null);
  useEffect(() => {
    const current = accountClient(id, tools, request, update);
    client.current = current;
    const visible = () => { if (!document.hidden) void current.read(); };
    visible();
    const timer = window.setInterval(visible, 60000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      current.dispose();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [id, tools]);
  const submit: Submit = async action => client.current?.submit(action) ?? null;
  const reload = () => { void client.current?.read(); };
  const me = state.identity;
  if (!me) return <div className={s.card} data-account-profile="" role={state.reading ? "status" : "alert"}>
    <p>{state.reading ? t("Загружаем аккаунт…", "Loading account…")
      : state.denied ? t("Сеанс изменился или завершён. Откройте аккаунт заново.", "Session changed or ended. Reopen your account.")
        : t("Не удалось получить данные аккаунта.", "Could not load your account.")}</p>
    {!state.reading && <Button variant="outline" onClick={state.denied ? () => window.location.reload() : reload}>
      {t("Повторить", "Retry")}
    </Button>}
  </div>;
  const role = me.is_bootstrap_superuser ? t("Владелец панели", "Panel owner")
    : me.role === "admin" ? t("Администратор", "Administrator")
      : me.role === "operator" ? t("Оператор", "Operator") : me.role || "—";
  return <>
    <PageHeader art="shield" title={t("Мой аккаунт", "My account")} description={me.display_name || me.username} />
    <div className={s.root} data-account-profile="">
      <dl className={s.summary}>
        <div><dt>{t("Логин", "Username")}</dt><dd>{me.username}</dd></div>
        <div><dt>{t("Роль", "Role")}</dt><dd>{role}</dd></div>
        <div><dt>{t("Пароль", "Password")}</dt><dd>{me.has_password ? t("Задан", "Set") : t("Не задан", "Not set")}</dd></div>
      </dl>
      <div className={s.panels}>
        <PasswordPanel state={state} submit={submit} />
        <FactorPanel state={state} submit={submit} reload={reload} tools={tools} />
      </div>
      {tools && <Sessions state={state} submit={submit} reload={reload} />}
    </div>
  </>;
}

export default function Profile() {
  const { me, ready } = useSession();
  const tools = usePresentation().workspace_tools === "enabled";
  const t = useText();
  if (!me?.id) return ready
    ? <p role="alert">{t("Не удалось получить данные аккаунта.", "Could not load your account.")}</p>
    : <p role="status">{t("Загружаем аккаунт…", "Loading account…")}</p>;
  return <AccountPage key={me.id + "/" + String(tools)} id={me.id} tools={tools} />;
}
