"use client";
import { useEffect, useState } from "react";
import { usePresentation } from "@/lib/presentation";
import { TOTPWizard } from "@/components/totp-wizard";
import { Monitor, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/new/button";
import { Card, CardHeader } from "@/components/new/card";
import { FormField, Input } from "@/components/new/input";
import { PageHeader } from "@/components/new/feedback";
import { ErrorState, InlineLoader } from "@/components/new/state";
import { useToast } from "@/components/new/toast";
import { request } from "@/lib/api";
import { useResource, useSession, useText } from "@/lib/state";
export default function Profile() {
  const available = usePresentation().workspace_tools === "enabled";
  const text = useText(),
    { me } = useSession(),
    toast = useToast(),
    status = useResource<{ enabled: boolean; pending: boolean }>("auth/totp");
  const [old, setOld] = useState(""),
    [password, setPassword] = useState(""),
    [repeat, setRepeat] = useState(""),
    [code, setCode] = useState(""),
    [confirmPassword, setConfirmPassword] = useState(""),
    [totpOpen, setTotpOpen] = useState(false),
    [passwordBusy, setPasswordBusy] = useState(false),
    [mfaBusy, setMFABusy] = useState(false),
    [error, setError] = useState(""),
    [loginRevision, updateLogin] = useState(0);
  async function change(e: React.FormEvent) {
    e.preventDefault();
    if (passwordBusy) return;
    setError("");
    const n = new TextEncoder().encode(password).length;
    if (n < 8 || n > 72 || password !== repeat) {
      setError(
        text(
          "Проверьте длину нового пароля и повторный ввод",
          "Check the new password length and confirmation",
        ),
      );
      return;
    }
    setPasswordBusy(true);
    try {
      await request("auth/change-password", {
        method: "POST",
        body: { old_password: old, new_password: password },
      });
      setOld("");
      setPassword("");
      setRepeat("");
      updateLogin((n) => n + 1);
      toast.success(text("Пароль изменён", "Password changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPasswordBusy(false);
    }
  }
  async function mfa() {
    if (mfaBusy) return;
    setMFABusy(true);
    setError("");
    try {
      await request("auth/totp", { method: "DELETE", body: { password: confirmPassword, code } });
      setCode("");
      setConfirmPassword("");
      status.refresh();
      toast.success(text("Настройки защиты сохранены", "Security settings saved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMFABusy(false);
    }
  }

  return (
    <>
      <TOTPWizard
        open={totpOpen}
        onClose={() => setTotpOpen(false)}
        onEnabled={() => {
          setTotpOpen(false);
          status.refresh();
        }}
      />
      <PageHeader
        art="shield"
        title={text("Мой аккаунт", "My account")}
        description={me?.display_name || me?.username}
      />
      {error && (
        <p role="alert" className="mb-5 text-sm text-[var(--axo-status-crit)]">
          {error}
        </p>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title={text("Сменить пароль", "Change password")} />
          <form onSubmit={change} className="space-y-4">
            <FormField label={text("Текущий пароль", "Current password")} htmlFor="old-password">
              <Input
                id="old-password"
                type="password"
                autoComplete="current-password"
                value={old}
                onChange={(e) => setOld(e.target.value)}
                required
                disabled={passwordBusy}
              />
            </FormField>
            <FormField label={text("Новый пароль", "New password")} htmlFor="new-password">
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                disabled={passwordBusy}
              />
            </FormField>
            <FormField label={text("Повторите пароль", "Confirm password")} htmlFor="repeat-password">
              <Input
                id="repeat-password"
                type="password"
                autoComplete="new-password"
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
                required
                disabled={passwordBusy}
              />
            </FormField>
            <Button type="submit" loading={passwordBusy}>
              {text("Изменить пароль", "Change password")}
            </Button>
          </form>
        </Card>
        <Card>
          <CardHeader
            title={text("Двухфакторная защита", "Two-factor protection")}
            action={<ShieldCheck size={22} />}
          />
          {status.loading ? (
            <InlineLoader />
          ) : status.error ? (
            <ErrorState message={status.error} onRetry={status.refresh} />
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-[var(--axo-text-muted)]">
                {status.data?.enabled
                  ? text(
                      "Защита включена. Для входа требуется код из приложения.",
                      "Protection is enabled. Sign-in requires an authenticator code.",
                    )
                  : text(
                      "Добавьте одноразовый код к вашему паролю.",
                      "Add an authenticator code to your password.",
                    )}
              </p>
              {status.data?.enabled ? (
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void mfa();
                  }}
                >
                  {status.data?.enabled && (
                    <FormField label={text("Текущий пароль", "Current password")} htmlFor="disable-password">
                      <Input
                        id="disable-password"
                        type="password"
                        autoComplete="current-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        required
                        disabled={mfaBusy}
                      />
                    </FormField>
                  )}
                  <FormField label={text("Код из приложения", "Authenticator code")} htmlFor="mfa-code">
                    <Input
                      id="mfa-code"
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      required
                      disabled={mfaBusy}
                    />
                  </FormField>
                  <Button
                    type="submit"
                    variant={status.data?.enabled ? "danger" : "primary"}
                    loading={mfaBusy}
                  >
                    {status.data?.enabled
                      ? text("Отключить защиту", "Disable protection")
                      : text("Подтвердить и включить", "Confirm and enable")}
                  </Button>
                </form>
              ) : (
                <Button onClick={() => setTotpOpen(true)} loading={mfaBusy}>
                  {text("Настроить защиту", "Set up protection")}
                </Button>
              )}
            </div>
          )}
        </Card>
      </div>
      {available && <AccountSessions key={loginRevision} />}
    </>
  );
}

type SessionList = {
  total: number;
  items: { current: boolean; started_at: string; expires_at: string }[];
};

function AccountSessions() {
  const t = useText();
  const toast = useToast();
  const { data, loading, error, refresh } = useResource<SessionList>("auth/sessions");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const onFocus = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", onFocus);
    return () => document.removeEventListener("visibilitychange", onFocus);
  }, [refresh]);
  async function closeOthers() {
    if (busy || loading || !data || data.total < 2) return;
    if (
      !confirm(
        t(
          "Завершить все другие сеансы? На остальных устройствах понадобится снова войти. Этот сеанс останется открытым.",
          "Sign out all other sessions? Other devices will have to sign in again. This session will stay open.",
        ),
      )
    )
      return;
    setBusy(true);
    setNotice("");
    try {
      const result = await request<{ revoked: number }>("auth/sessions/others", { method: "DELETE" });
      toast.success(t("Завершено сеансов", "Sessions closed") + " · " + result.revoked);
    } catch (e) {
      setNotice(
        e instanceof Error ? e.message : t("Не удалось завершить сеансы.", "Could not close sessions."),
      );
    } finally {
      refresh();
      setBusy(false);
    }
  }
  const format = (date: string) =>
    new Date(date).toLocaleString(t("ru-RU", "en-GB"), {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  return (
    <Card className="mt-5" data-account-sessions="">
      <CardHeader
        title={t("Активные сеансы", "Active sessions")}
        description={t("Время указано для вашего устройства.", "Times are shown in your local time zone.")}
        action={
          <Button
            size="icon"
            variant="outline"
            aria-label={t("Обновить сеансы", "Refresh sessions")}
            onClick={refresh}
            disabled={loading || busy}
          >
            <RefreshCw size={16} />
          </Button>
        }
      />
      {notice && <p role="alert">{notice}</p>}
      {loading ? (
        <InlineLoader />
      ) : error || !data?.items?.length ? (
        <ErrorState
          message={error || t("Не удалось получить сеансы.", "Session list unavailable.")}
          onRetry={refresh}
        />
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.items.map((row, i) => (
              <li key={i} className="rounded-2xl border border-[var(--axo-divider)] p-4 text-[13px]">
                <strong className="mb-2 flex items-center gap-2">
                  <Monitor size={16} aria-hidden="true" />
                  {row.current ? t("Этот сеанс", "Current session") : t("Другой сеанс", "Other session")}
                </strong>
                <div>
                  {t("Вход", "Signed in")} · {format(row.started_at)}
                </div>
                <div className="text-[var(--axo-text-muted)]">
                  {t("До", "Until")} · {format(row.expires_at)}
                </div>
              </li>
            ))}
          </ul>
          {data.total > data.items.length && (
            <p className="mt-3 text-sm">
              {t("Показано", "Showing")} {data.items.length} / {data.total}
            </p>
          )}
          {data.total > 1 && (
            <Button className="mt-4 max-w-full" variant="outline" onClick={closeOthers} loading={busy}>
              {t("Завершить другие сеансы", "Sign out other sessions")}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
