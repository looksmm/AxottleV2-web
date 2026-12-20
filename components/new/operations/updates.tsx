"use client";
import { useEffect, useState } from "react";
import { request } from "@/lib/api";
import { useResource, useSession, useText } from "@/lib/state";
import { Button } from "../button";
import { Card, CardHeader } from "../card";
import { InlineLoader, ErrorState } from "../state";

type Version = {
  current: {
    current_version: string;
    latest_version?: string;
    stamped: boolean;
    update_available: boolean;
    can_apply: boolean;
    blocked_reason?: string;
  };
  build?: { dist: string };
};
type Status = { status: string; can_trigger: boolean; blocked_reason?: string };

export function Updates() {
  const { me } = useSession();
  const t = useText();
  const admin = me?.is_bootstrap_superuser;
  const version = useResource<Version>("panel/version");
  const status = useResource<Status>(admin ? "panel/upgrade/status" : null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [queued, queue] = useState(false);
  const current = version.data?.current;
  const running = queued || status.data?.status === "running";
  const refresh = () => {
    version.refresh();
    status.refresh();
  };
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [running, version.refresh, status.refresh]);
  useEffect(() => {
    if (status.data && ["failed", "succeeded", "running"].includes(status.data.status)) queue(false);
  }, [status.data]);
  if (!current) return version.error ? <ErrorState message={version.error} onRetry={refresh} /> : <InlineLoader />;
  const reason = current.blocked_reason || status.data?.blocked_reason;
  const available = !!current.latest_version && current.update_available;
  async function act(install: boolean) {
    if (busy || running || !admin || !current?.stamped) return;
    if (install && !confirm(t("Установить обновление и перезапустить панель?", "Install the update and restart the panel?"))) return;
    setBusy(true);
    fail("");
    try {
      await request(install ? "panel/upgrade" : "panel/check", {
        method: "POST",
        body: install ? { target_version: current.latest_version } : {},
      });
      if (install) queue(true);
      refresh();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader title={t("Обновления панели", "Panel updates")} description={version.data?.build?.dist} />
      <div className="space-y-4 break-words">
        <p>{t("Установленная версия", "Installed version")} · <b>{current.current_version}</b></p>
        {current.latest_version && <p>{t("Версия в канале", "Channel version")} · <b>{current.latest_version}</b></p>}
        <p role="status">{running ? t("Обновление выполняется", "Updating") : reason ||
          (status.data?.status === "failed" ? t("Последняя установка завершилась ошибкой", "Last upgrade failed") :
          available ? t("Доступно обновление", "Update available") :
          current.latest_version === current.current_version ? t("Установлена последняя версия", "Up to date") : "")}</p>
        {(error || version.error || status.error) && <p role="alert">{error || version.error || status.error}</p>}
        {admin && (
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" disabled={!current.stamped || busy || running} onClick={() => act(false)}>
              {t("Проверить обновления", "Check for updates")}
            </Button>
            {available && <Button disabled={!current.stamped || !current.can_apply || !status.data?.can_trigger || !!reason || busy || running} onClick={() => act(true)}>
              {t("Установить", "Install")}
            </Button>}
          </div>
        )}
      </div>
    </Card>
  );
}
