"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Box, ChevronDown, Folder, RefreshCw, Search, UserRound } from "lucide-react";
import { Button } from "@/components/new/button";
import { PageHeader } from "@/components/new/feedback";
import { Input } from "@/components/new/input";
import { pollVisible } from "@/components/new/operations/poll.cjs";
import { StatusLabel } from "@/components/new/section-nav";
import { InlineLoader } from "@/components/new/state";
import { request } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { usePresentation } from "@/lib/presentation";
import { useSession, useText } from "@/lib/state";
import { actionName, actorName, auditFeed, initial, outcome, outcomes, type Entry } from "./feed";
import s from "./audit.module.css";

type T = ReturnType<typeof useText>;
const results = (t: T) => ({
  all: t("Все", "All"), ok: t("Успешно", "Success"), failed: t("Ошибка", "Failed"), unknown: t("Неизвестно", "Unknown"),
});
function localTime(zone: string, ru: boolean) {
  const format = (timeZone: string) => new Intl.DateTimeFormat(ru ? "ru-RU" : "en-GB",
    { dateStyle: "medium", timeStyle: "medium", timeZone });
  try { return format(zone || "UTC"); }
  catch { return format("UTC"); }
}
function AuditCard({ entry: e, ru, format, projectName, search }: {
  entry: Entry; ru: boolean; format: Intl.DateTimeFormat;
  projectName?: string; search: (term: string) => void;
}) {
  const t = useText();
  const status = outcome(e.status);
  const title = actionName(e.action, ru) || t("Действие без названия", "Unnamed action");
  const { type: actor, name: who } = actorName(e, ru);
  const types = new Map([
    ["node", t("Нода", "Node")], ["project", t("Проект", "Project")], ["admin", t("Пользователь", "User")],
    ["connection_unit", "Flow"], ["settings", t("Настройки", "Settings")],
    ["franchise", t("Франшиза", "Franchise")], ["agent", t("Агент", "Agent")],
  ]);
  const resource = types.get(e.resource_type) || e.resource_type;
  const what = [resource, e.resource_name || e.resource_id].filter(Boolean).join(" · ");
  const place = e.project_id === undefined ? "" : e.project_id
    ? projectName || e.project_id : t("Без проекта", "No project");
  return <details className={s.event} data-entry-id={e.id} data-entry-project={e.project_id}>
    <summary className={s.eventTitle}>
      <span className={s.heading}>
        <strong>{title}</strong>
        <span className={s.people}>
          <span><UserRound size={15} aria-hidden /><span>{who || t("Не указан", "Unspecified")}</span></span>
          {place && <span><Folder size={15} aria-hidden /><span>{place}</span></span>}
          {what && <span><Box size={15} aria-hidden /><span>{what}</span></span>}
        </span>
      </span>
      <span data-entry-result={status} className={s.result}>
        <StatusLabel tone={status === "ok" ? "ok" : status === "failed" ? "crit" : "muted"}>
          {results(t)[status]}
        </StatusLabel>
      </span>
      <span className={s.time}>{e.created_at
        ? <time dateTime={e.created_at}>{format.format(new Date(e.created_at))}</time>
        : t("Время не указано", "Time unavailable")}</span>
      <ChevronDown size={18} aria-hidden className={s.chevron} />
    </summary>
    <div className={s.detail}>
      {e.summary && e.summary !== title && <p>{e.summary}</p>}
      <dl>
        {place && <div><dt>{t("Проект", "Project")}</dt><dd>{place}</dd></div>}
        {e.project_id && <div><dt>{t("ID проекта", "Project ID")}</dt><dd>{e.project_id}</dd></div>}
        <div><dt>{t("Событие", "Event")}</dt><dd>#{e.id}</dd></div>
        <div><dt>{t("Код действия", "Action code")}</dt><dd>{e.action || "—"}</dd></div>
        <div><dt>{t("Результат", "Result")}</dt><dd>{e.status || results(t).unknown}</dd></div>
        <div><dt>{t("Инициатор", "Actor")}</dt><dd>{[actor, who !== actor && who].filter(Boolean).join(" · ") || "—"}</dd></div>
        <div><dt>{t("Объект", "Resource")}</dt><dd>{[resource, e.resource_name].filter(Boolean).join(" · ") || "—"}</dd></div>
        <div><dt>{t("ID объекта", "Resource ID")}</dt><dd>{e.resource_id || "—"}</dd></div>
      </dl>
      <div className={s.related}>
        {e.action && <Button type="button" variant="outline" data-audit-related="action"
          onClick={() => search(e.action)}>{t("Поиск по действию", "Search by action")}</Button>}
        {e.actor_id && !e.actor_id.includes("…") && <Button type="button" variant="outline" data-audit-related="actor"
          onClick={() => search(e.actor_id)}>{t("Поиск по инициатору", "Search by actor")}</Button>}
        {e.resource_id && !e.resource_id.includes("…") && <Button type="button" variant="outline" data-audit-related="object"
          onClick={() => search(e.resource_id)}>{t("Поиск по ID объекта", "Search by resource ID")}</Button>}
      </div>
    </div>
  </details>;
}

export default function Audit() {
  const session = useSession();
  return <Journal key={session.scope} project={session.project?.id || ""} allowed={session.can("audit.view")} />;
}

function Journal({ project, allowed }: { project: string; allowed: boolean }) {
  const t = useText();
  const { timezone } = usePresentation();
  const { projects, project: current } = useSession();
  const projectNames = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects]);
  const input = useRef<HTMLInputElement>(null);
  const ru = useI18n().lang === "ru";
  const format = useMemo(() => localTime(timezone, ru), [timezone, ru]);
  const feed = useRef<ReturnType<typeof auditFeed> | null>(null);
  const [view, update] = useState(initial);
  const pageStart = useRef<HTMLElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!allowed) return;
    const client = auditFeed(request, project, update);
    feed.current = client;
    const stop = pollVisible(client.poll, 60000);
    return () => { stop(); client.dispose(); feed.current = null; };
  }, [project, allowed]);
  useEffect(() => {
    if (moved.current && view.phase !== "loading") {
      moved.current = false;
      pageStart.current?.focus({ preventScroll: true });
      pageStart.current?.scrollIntoView({ block: "start" });
    }
  }, [view.phase, view.page]);

  const labels = results(t);
  const denied = !allowed || view.phase === "denied";
  const filter = view.currentOnly || !!view.query || view.outcome !== "all";
  const retry = <Button variant="outline" type="button" data-action="retry" onClick={() => feed.current?.retry()}>
    {t("Повторить", "Retry")}
  </Button>;
  function related(term: string) {
    feed.current?.filter(term, view.outcome);
    input.current?.focus({ preventScroll: true });
    input.current?.scrollIntoView({ block: "center" });
  }
  function navigate(forward: boolean) {
    moved.current = true;
    void feed.current?.move(forward);
  }
  return <div className={s.page} data-audit={denied ? "denied" : view.phase} data-audit-mode={view.mode}>
    <PageHeader art="book" title={t("Журнал действий", "Audit journal")}
      description={t("Ищите события по действию, инициатору или объекту. В записи можно перейти к связанным событиям.",
        "Search by action, actor or resource. Open an event to look up related activity.")}
      actions={!denied && <Button variant="outline" type="button" data-action="refresh"
        leftIcon={<RefreshCw size={16} aria-hidden />} disabled={view.checking || view.phase === "invalid"}
        onClick={() => feed.current?.refresh()}>{t("Обновить", "Refresh")}</Button>} />
    {denied ? <section className={s.alert} role="alert">
      <p>{t("Нет доступа к журналу действий.", "No access to the audit journal.")}</p>
      {allowed && retry}
    </section> : <div className={s.stack}>
      <section className={s.filters} aria-label={t("Фильтры", "Filters")}>
        {view.canScope && current && <div className={s.scope} role="group" aria-label={t("Область журнала", "Journal scope")}>
          <button type="button" data-audit-scope="all" aria-pressed={!view.currentOnly}
            onClick={() => feed.current?.scope(false)}>{t("Все доступные события", "All accessible events")}</button>
          <button type="button" data-audit-scope="current" aria-pressed={view.currentOnly}
            onClick={() => feed.current?.scope(true)}><Folder size={16} aria-hidden/>
            <span>{t("Только проект", "Only project")} · {current.name}</span>
          </button>
        </div>}
        <div className={s.search}>
          <Input ref={input} type="search" data-audit-search="" aria-label={t("Поиск в журнале", "Search journal")}
            value={view.query} placeholder={t("Поиск по журналу", "Search journal")}
            autoComplete="off" leftIcon={<Search size={16} aria-hidden />} invalid={view.phase === "invalid"}
            onChange={e => feed.current?.filter(e.target.value, view.outcome, true)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !view.checking)
                void feed.current?.filter(view.query, view.outcome);
            }} />
          {filter && <Button type="button" variant="ghost" data-action="clear"
            onClick={() => feed.current?.clear()}>{t("Сбросить", "Clear")}</Button>}
        </div>
        <div className={s.choices} role="group" aria-label={t("Результат", "Result")}>
          {outcomes.map(k => <button key={k} type="button" data-outcome={k} aria-pressed={view.outcome === k}
            onClick={() => feed.current?.filter(view.query, k)}>{labels[k]}</button>)}
        </div>
      </section>
      {view.mode === "legacy" && view.available !== undefined && <div className={s.legacy} role="status">
        <strong>{t("Ограниченная история", "Limited history")}</strong>
        <p>{t("Эта версия панели поддерживает поиск только по последним 100 событиям. Загружено",
          "This version can only search the latest 100 events. Loaded")} · {view.available}</p>
      </div>}
      <section ref={pageStart} tabIndex={-1} className={s.stack} aria-busy={view.checking}>
        {view.phase === "loading" && <InlineLoader />}
        {view.phase === "invalid" && <p role="alert" className={s.alert}>
          {/[\0\x1f]/.test(view.query) ? t("В запросе есть недопустимый символ.", "Your search contains an invalid character.")
            : t("Сократите запрос до 256 байт.", "Shorten your search to 256 bytes.")}
        </p>}
        {view.phase === "error" && <div role="alert" className={s.alert}>
          <p>{t("Не удалось загрузить журнал. Повторите запрос.", "Could not load the journal. Try again.")}</p>{retry}
        </div>}
        {view.phase === "ready" && <>
          <div className={s.line}>
            <h2 aria-live="polite">{t("Событий на странице", "Events on this page")} · {view.entries.length}</h2>
            <span className={s.note}>{t("Часовой пояс", "Time zone")} · {format.resolvedOptions().timeZone}</span>
          </div>
          {view.entries.map(e => <AuditCard key={e.id} entry={e} ru={ru} format={format}
            projectName={e.project_id ? projectNames.get(e.project_id) : undefined} search={related} />)}
          {!view.entries.length && <div className={s.empty}>
            {filter ? t("По этим условиям событий нет.", "No events match these filters.")
              : t("В журнале пока нет записей.", "No events yet.")}
          </div>}
          <nav className={s.pagination} aria-label={t("Страницы журнала", "Journal pages")}>
            <Button type="button" variant="outline" data-action="prev" disabled={view.page === 1 || view.checking}
              leftIcon={<ArrowLeft size={16} aria-hidden />} onClick={() => navigate(false)}>{t("Назад", "Previous")}</Button>
            <span data-audit-page={view.page}>{t("Страница", "Page")} {view.page}</span>
            <Button type="button" variant="outline" data-action="next" disabled={!view.more || view.checking}
              rightIcon={<ArrowRight size={16} aria-hidden />} onClick={() => navigate(true)}>{t("Вперёд", "Next")}</Button>
          </nav>
        </>}
      </section>
    </div>}
  </div>;
}
