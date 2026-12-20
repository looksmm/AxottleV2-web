"use client";
import { useEffect, useState } from "react";
import { request } from "@/lib/api";
import { useResource, useSession, useText } from "@/lib/state";
import { Button } from "../button";
import { ArrowUpRight, CheckCircle2, CircleAlert, Clock3, Download, GitBranch, GitCommitHorizontal, Monitor, RefreshCw, Wrench } from "lucide-react";
import { uiAsset } from "@/lib/ui-assets";
import s from "./updates.module.css";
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
  build?: { dist: string; commit?: string };
  last_check?: { created_at?: string };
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
  if (!current?.current_version) {
    if (version.loading) return <InlineLoader />;
    return <ErrorState onRetry={refresh} message={version.error || t(
      "Панель не вернула сведения о версии.", "No version information was returned."
    )} />;
  }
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
  const dev = !current.stamped;
  const failed = status.data?.status === "failed";
  const upToDate = !reason && current.latest_version === current.current_version;
  const commit = version.data?.build?.commit ?? "";
  const knownCommit = /^[0-9a-f]{40}$/.test(commit);
  const last = Date.parse(version.data?.last_check?.created_at || "");
  const repo = "https://github.com/looksmm/AxottleV2";
  const Icon = running ? RefreshCw : dev ? Wrench : failed || reason ? CircleAlert : available ? Download : CheckCircle2;
  const title = running ? t("Обновление выполняется", "Updating") :
    dev ? t("Тестовая сборка", "Development build") :
    failed ? t("Не удалось установить обновление", "Installation failed") :
    reason ? t("Установка недоступна", "Installation unavailable") :
    available ? t("Доступно обновление", "Update available") :
    upToDate ? t("Установлена последняя версия", "Up to date") : t("Проверка обновлений", "Check for updates");
  const description = running
    ? t("Панель перезапустится после установки. Статус обновится автоматически.", "The panel will restart after installation. Status refreshes automatically.")
    : dev
      ? t("Эта версия собрана из исходного кода. Установка из панели станет доступна после перехода на подписанный выпуск.", "Built from source. In-panel installation requires a signed release.")
      : reason || (failed ? t("Обновите сведения о канале и проверьте журнал службы.", "Refresh the channel and check the service log.") :
        available ? t("Версия в канале", "Channel version") + " · " + current.latest_version :
        upToDate ? t("Новых выпусков в стабильном канале нет.", "No new stable releases.") :
        t("Запросите актуальные данные канала.", "Fetch the latest channel information."));
  return (
    <section className={s.root} data-updates aria-label={t("Обновления панели", "Panel updates")}>
      <div className={s.header}>
        <div className={s.copy}>
          <div className={s.identity}>AxottleV2 <code>{current.current_version}</code></div>
          <h2 role="status">{title}</h2>
          <p>{description}</p>
          <div className={s.actions}>
            {admin && available && <Button leftIcon={<Download size={16} />}
              disabled={dev || !current.can_apply || !status.data?.can_trigger || !!reason || busy || running}
              onClick={() => act(true)}>{t("Установить", "Install")}</Button>}
            {admin && !dev && <Button variant="outline" leftIcon={<RefreshCw size={15} />} loading={busy}
              disabled={busy || running} onClick={() => act(false)}>
              {t("Проверить обновления", "Check for updates")}
            </Button>}
            <a href={dev ? repo + "/commits/main/" : repo + "/releases"} target="_blank" rel="noreferrer">
              {dev ? t("История изменений", "Change history") : t("Описание выпусков", "Release notes")}
              <ArrowUpRight size={16}/>
            </a>
          </div>
          {(error || version.error || status.error) && <p role="alert">{error || version.error || status.error}</p>}
        </div>
        <div className={s.art} aria-hidden="true">
          <img src={uiAsset("/mascots/axolotl-components.png")} alt="" width={300} height={300} />
        </div>
      </div>
      <dl className={s.facts}>
        <div>
          <dt><GitBranch size={16}/>{t("Канал", "Channel")}</dt>
          <dd>{dev ? t("Разработка", "Development") : t("Стабильный", "Stable")}</dd>
        </div>
        <div>
          <dt><Monitor size={16}/>{t("Платформа", "Platform")}</dt>
          <dd>{version.data?.build?.dist?.replace("-", " · ") || "—"}</dd>
        </div>
        {dev && knownCommit ? (
          <div>
            <dt><GitCommitHorizontal size={16}/>{t("Коммит", "Commit")}</dt>
            <dd><a href={repo + "/commit/" + commit} target="_blank" rel="noreferrer"><code>{commit.slice(0, 9)}</code><ArrowUpRight size={14}/></a></dd>
          </div>
        ) : (
          <div>
            <dt><Clock3 size={16}/>{t("Последняя проверка", "Last checked")}</dt>
            <dd>{Number.isFinite(last) && last > 0 ? new Date(last).toLocaleString() : t("Не проводилась", "Not checked")}</dd>
          </div>
        )}
        <div>
          <dt><Icon size={16}/>{t("Установка", "Installation")}</dt>
          <dd>{running ? t("В процессе", "In progress") : dev ? t("Вручную", "Manual") :
            reason ? t("Заблокирована", "Blocked") : t("Из панели", "In the panel")}</dd>
        </div>
      </dl>
    </section>
  );
}
