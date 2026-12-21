"use client";
import { useState, useSyncExternalStore } from "react";
import { useSession, useText } from "@/lib/state";
import { UpdateMonitor, canInstall } from "./update-state";
import { Dialog } from "../dialog";
import { Button } from "../button";
import { ArrowUpRight, CheckCircle2, CircleAlert, Clock3, Download, GitBranch, GitCommitHorizontal, Monitor, RefreshCw, Wrench } from "lucide-react";
import { uiAsset } from "@/lib/ui-assets";
import s from "./updates.module.css";
import { InlineLoader, ErrorState } from "../state";

export function Updates() {
  const { me } = useSession();
  const admin = !!me?.is_bootstrap_superuser;
  return <UpdatePanel key={JSON.stringify([me?.id, admin])} admin={admin} />;
}

function UpdatePanel({ admin }: { admin: boolean }) {
  const t = useText();
  const [monitor] = useState(() => new UpdateMonitor(admin));
  const state = useSyncExternalStore(monitor.subscribe, monitor.snapshot, monitor.snapshot);
  const { version, status, busy, error, tracking } = state;
  const [target, confirmTarget] = useState("");
  const current = version?.current;
  if (!current) {
    if (busy) return <InlineLoader />;
    return <ErrorState onRetry={monitor.refresh} message={t(
      "Панель не вернула сведения о версии.", "No version information was returned."
    )} />;
  }
  const dev = !current.stamped;
  const failed = status?.status === "failed";
  const running = !!tracking;
  const owner = admin && error !== "access";
  const available = !!current.latest_version && current.update_available;
  const upToDate = !current.blocked_reason && current.latest_version === current.current_version;
  const reason = error || current.blocked_reason || status?.blocked_reason || status?.status === "unavailable";
  const messages = {
    access: t("Нет доступа к службе обновлений.", "Access to the updater was denied."),
    load: t("Не удалось обновить сведения о версии.", "Version details could not be refreshed."),
    status: t("Служба не подтвердила состояние очереди.", "The updater could not confirm the queue status."),
    manifest: t("Проверка подлинности выпуска не пройдена.", "Release verification failed."),
    channel: t("Канал обновлений недоступен. Повторите проверку позже.", "The release channel is unavailable. Try again later."),
    changed: t("Версия или очередь изменились. Обновите статус перед установкой.", "The version or queue changed. Refresh status before installing."),
    uncertain: t("Проверьте версию и журнал службы перед повторной установкой.", "Check the version and service log before retrying."),
  };
  const blocked = status?.status === "unavailable"
    ? t("Проверьте подключение службы обновлений и доступ к очереди.", "Check the updater connection and queue access.")
    : version.last_check?.status === "offline"
      ? t("Нет связи с GitHub. Повторите проверку позже.", "GitHub is unreachable. Try again later.")
      : t("Нет актуальных сведений о канале. Обновите статус.", "Channel information is missing. Refresh status.");
  const commit = version.build?.commit ?? "";
  const knownCommit = /^[0-9a-f]{40}$/.test(commit);
  const last = Date.parse(version.last_check?.created_at || "");
  const repo = "https://github.com/looksmm/AxottleV2";
  const Icon = running ? RefreshCw : dev ? Wrench : failed || reason ? CircleAlert : available ? Download : CheckCircle2;
  const title = error === "uncertain" ? t("Установка не подтверждена", "Installation unconfirmed") :
    running && status?.phase === "queued" ? t("Обновление в очереди", "Update queued") :
    running ? t("Обновление выполняется", "Updating") :
    dev ? t("Тестовая сборка", "Development build") :
    failed ? t("Не удалось установить обновление", "Installation failed") :
    reason ? t("Установка недоступна", "Installation unavailable") :
    available ? t("Доступно обновление", "Update available") :
    upToDate ? t("Установлена последняя версия", "Up to date") : t("Проверка обновлений", "Check for updates");
  const description = error ? messages[error] : running
    ? t("После установки панель перезапустится. Статус обновляется автоматически.", "The panel will restart after installation. Status refreshes automatically.")
    : dev
      ? t("Эта версия собрана из исходного кода. Установка из панели станет доступна после перехода на подписанный выпуск.", "Built from source. In-panel installation requires a signed release.")
      : reason ? blocked : (failed ? t("Обновите сведения о канале и проверьте журнал службы.", "Refresh the channel and check the service log.") :
        available && current.install_mode === "manual" ? t("Откройте описание выпуска и проверьте подпись архива перед ручной установкой.", "Read the release notes and verify the archive signature before installing manually.") :
        available ? (owner ? t("В стабильном канале есть новая версия.", "A new stable release is available.")
          : t("Установить обновление может владелец панели.", "Only the panel owner can install updates.")) :
        upToDate ? t("Новых выпусков в стабильном канале нет.", "No new stable releases.") :
        t("Запросите актуальные данные канала.", "Fetch the latest channel information."));
  return (
    <section className={s.root} data-updates aria-label={t("Обновления панели", "Panel updates")}>
      <div className={s.header}>
        <div className={s.copy}>
          <div className={s.identity}>AxottleV2 <code>{current.current_version}</code></div>
          <h2 role="status">{title}</h2>
          <p role={error ? "alert" : undefined}>{description}</p>
          {!dev && (tracking || available) && <div className={s.path} data-update-target={tracking?.target ?? current.latest_version}>
            <code>{current.current_version}</code><span aria-hidden>→</span>
            <code>{tracking?.target ?? current.latest_version}</code>
          </div>}
          <div className={s.actions}>
            {owner && !dev && available && !running && <Button leftIcon={<Download size={16} />}
              disabled={!canInstall(state)} onClick={() => confirmTarget(current.latest_version!)}>
              {t("Установить", "Install")}
            </Button>}
            {owner && !dev && !running && <Button variant="outline" leftIcon={<RefreshCw size={15} />} loading={busy === "check"}
              disabled={!!busy} onClick={monitor.check}>
              {t("Проверить обновления", "Check for updates")}
            </Button>}
            {(error || running || status?.status === "unavailable") && <Button variant="outline" disabled={!!busy}
              loading={busy === "read"} onClick={monitor.refresh}>{t("Обновить статус", "Refresh status")}</Button>}
            <a href={dev ? repo + "/commits/main/" : repo + "/releases"} target="_blank" rel="noreferrer">
              {dev ? t("История изменений", "Change history") : t("Описание выпусков", "Release notes")}
              <ArrowUpRight size={16}/>
            </a>
          </div>
          <Dialog open={!!target && canInstall(state)} onClose={() => confirmTarget("")} size="sm"
            title={t("Установить обновление?", "Install update?")}>
            <div className={s.confirm} data-upgrade-confirm={target}>
              <div className={s.path}><code>{current.current_version}</code> → <code>{target}</code></div>
              <p>{t("Панель перезапустится. Сохраните изменения в других вкладках перед установкой.",
                "The panel will restart. Save changes in other tabs before installing.")}</p>
              <div className={s.actions}>
                <Button type="button" variant="outline" onClick={() => confirmTarget("")}>{t("Отмена", "Cancel")}</Button>
                <Button type="button" onClick={() => { confirmTarget(""); void monitor.install(target); }}>
                  {t("Установить и перезапустить", "Install and restart")}
                </Button>
              </div>
            </div>
          </Dialog>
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
          <dd>{version.build?.dist?.replace("-", " · ") || "—"}</dd>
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
          <dd>{error === "uncertain" ? t("Не подтверждена", "Unconfirmed") :
            running ? t("В процессе", "In progress") : dev || current.install_mode === "manual" ? t("Вручную", "Manual") :
            reason ? t("Заблокирована", "Blocked") : failed ? t("Ошибка", "Failed") :
            owner ? t("Из панели", "In the panel") : t("У владельца", "Owner only")}</dd>
        </div>
      </dl>
    </section>
  );
}
