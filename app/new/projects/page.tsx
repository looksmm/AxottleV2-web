"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Check, Folder, FolderOpen, Pencil, Plus, RefreshCw, Search, X } from "lucide-react";
import { Button } from "@/components/new/button";
import { Dialog } from "@/components/new/dialog";
import { PageHeader } from "@/components/new/feedback";
import { FormField, Input, Textarea } from "@/components/new/input";
import { StatusLabel } from "@/components/new/section-nav";
import { InlineLoader } from "@/components/new/state";
import { request, type Project } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { usePresentation } from "@/lib/presentation";
import { useSession, useText } from "@/lib/state";
import { allowed, fields, initial, matching, nodeCount, projectController, type Form, type View } from "./model";
import s from "./projects.module.css";

type Controller = ReturnType<typeof projectController>;

function projectDate(zone: string, ru: boolean) {
  function create(timeZone: string) {
    return new Intl.DateTimeFormat(ru ? "ru-RU" : "en-GB", { dateStyle: "medium", timeZone });
  }
  try { return create(zone || "UTC"); }
  catch { return create("UTC"); }
}

function Tile({ project: p, current, format, disabled, edit, select }: {
  project: Project; current: boolean; format: Intl.DateTimeFormat; disabled: boolean;
  edit?: () => void; select: (open: boolean) => void;
}) {
  const t = useText();
  const [expanded, expand] = useState(false);
  const description = p.description?.trim() || "";
  const long = description.length > 150 || description.split("\n").length > 3;
  const count = nodeCount(useSession(), p);
  const date = Number.isFinite(Date.parse(p.updated_at));
  const Icon = current ? FolderOpen : Folder;
  return <article className={s.card + " core-project-tile"} data-project-id={p.id} data-current={current}>
    <div className={s.heading}>
      <span className={s.folder}><Icon size={20} aria-hidden /></span>
      <div>
        <h2>{p.name}</h2>
        {current && <span className={s.selected}><Check size={15} aria-hidden />{t("Текущий", "Current")}</span>}
      </div>
      {edit && <Button variant="outline" type="button" size="icon" data-action="edit"
        aria-label={t("Изменить проект", "Edit project") + " " + p.name} disabled={disabled} onClick={edit}>
        <Pencil size={16} aria-hidden />
      </Button>}
    </div>
    <div className={s.notes}>
      <p className={long && !expanded ? s.collapsed : ""}>
        {description || t("Нет описания", "No description")}
      </p>
      {long && <button className={s.more + " axo-focus-ring"} type="button" aria-expanded={expanded}
        onClick={() => expand(!expanded)}>
        {expanded ? t("Свернуть", "Show less") : t("Читать полностью", "Read more")}
      </button>}
    </div>
    {(count !== undefined || date) && <dl className={s.facts}>
      {count !== undefined && <div><dt>{t("Ноды", "Nodes")}</dt><dd>{count}</dd></div>}
      {date && <div><dt>{t("Обновлён", "Updated")}</dt>
        <dd><time dateTime={p.updated_at}>{format.format(new Date(p.updated_at))}</time></dd></div>}
    </dl>}
    <div className={s.actions}>
      {!current && <Button data-action="choose" type="button" variant="outline" disabled={disabled}
        onClick={() => select(false)}>{t("Выбрать", "Select")}</Button>}
      <Button data-action="open" variant={current ? "primary" : "secondary"} type="button" disabled={disabled}
        rightIcon={<ArrowUpRight size={16} aria-hidden />} onClick={() => select(true)}>
        {t("Открыть", "Open")}
      </Button>
    </div>
  </article>;
}

function Editor({ form, phase, controller }: { form: Form; phase: View["phase"]; controller: Controller }) {
  const t = useText();
  const { source, draft, problem, latest, discard } = form;
  const { n, d, changed, valid } = fields(form);
  const busy = phase !== "idle";
  const conflict = problem === "conflict" || problem === "unavailable";
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = target.current?.parentElement;
    if (body && (discard || problem)) body.scrollTop = 0;
  }, [discard, problem, latest]);
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  const nameError = n > 120 ? t("До 120 символов", "Up to 120 characters")
    : !n && problem === "invalid" ? t("Укажите название", "Enter a name") : "";
  const descriptionError = d > 2000 ? t("До 2000 символов", "Up to 2000 characters") : "";
  return <Dialog open onClose={controller.cancel}
    title={discard ? t("Сбросить изменения?", "Discard changes?")
      : source ? t("Изменить проект", "Edit project") : t("Новый проект", "New project")}
    footer={<div className={s.footer}>
      {discard ? <>
        <Button type="button" data-action="resume" variant="outline" onClick={controller.cancel}>
          {t("Вернуться", "Go back")}
        </Button>
        <Button type="button" data-action="discard" variant="danger" onClick={controller.discard}>
          {t("Сбросить", "Discard")}
        </Button>
      </> : <>
        <Button type="button" data-action="cancel" variant="ghost" disabled={busy} onClick={controller.cancel}>
          {t("Отмена", "Cancel")}
        </Button>
        <Button type="submit" form="project-form" data-action="save" loading={phase === "writing"}
          disabled={busy || conflict || (!!source && !changed) || (!valid && problem === "invalid")}>
          {source ? t("Сохранить", "Save") : t("Создать", "Create")}
        </Button>
      </>}
    </div>}>
    <div className={s.editor} ref={target} data-project-dialog={source ? "edit" : "create"}>
      {discard ? <p>{t("Правки в этом окне будут потеряны.", "Changes in this window will be lost.")}</p> :
      <form className={s.stack} id="project-form" noValidate onSubmit={event => {
        event.preventDefault();
        void controller.save();
      }}>
        {problem === "rejected" && <p className={s.warning} role="alert">
          {t("Не удалось сохранить проект. Проверьте значения полей.", "Could not save this project. Check the fields.")}
        </p>}
        {conflict && <section className={s.conflict} role="alert" data-project-conflict="">
          <strong>{t("Проект изменился", "Project changed")}</strong>
          {phase === "reading" ? <InlineLoader /> : latest ? <>
            <span>{t("Сейчас на сервере", "Current server version")}</span>
            <div className={s.version}>
              <strong>{latest.name}</strong>
              <p>{latest.description || t("Нет описания", "No description")}</p>
            </div>
            <p>{t("Ваши правки останутся в форме. Остальные поля обновятся с сервера.",
              "Your edits will stay in the form. Untouched fields will update from the server.")}</p>
            <Button type="button" data-action="rebase" variant="outline" onClick={controller.rebase}>
              {t("Объединить правки", "Merge changes")}
            </Button>
          </> : <>
            <p>{t("Не удалось получить новую версию. Черновик сохранён в форме.",
              "Could not load the latest version. Your draft is still in the form.")}</p>
            <Button type="button" data-action="retry-read" variant="outline" onClick={controller.retryRead}>
              {t("Проверить ещё раз", "Check again")}
            </Button>
          </>}
        </section>}
        <FormField required htmlFor="project-name" label={t("Название", "Name")} error={nameError}
          hint={<span className={s.count}>{n} / 120</span>}>
          <Input id="project-name" value={draft.name} autoFocus autoComplete="off" disabled={busy}
            aria-required="true" invalid={!!nameError} onChange={e => controller.change("name", e.target.value)} />
        </FormField>
        <FormField htmlFor="project-description" label={t("Описание", "Description")} error={descriptionError}
          hint={<span className={s.count}>{d} / 2000</span>}>
          <Textarea id="project-description" rows={5} value={draft.description} disabled={busy}
            invalid={!!descriptionError} onChange={e => controller.change("description", e.target.value)} />
        </FormField>
      </form>}
    </div>
  </Dialog>;
}

export default function Projects() {
  const { me } = useSession();
  return <Workspace key={me?.id} />;
}

function Workspace() {
  const session = useSession();
  const t = useText();
  const router = useRouter();
  const { timezone } = usePresentation();
  const ru = useI18n().lang === "ru";
  const format = useMemo(() => projectDate(timezone, ru), [timezone, ru]);
  const [query, search] = useState("");
  const [view, update] = useState(initial);
  const controller = useRef<Controller | null>(null);
  const current = useRef(session);
  useEffect(() => {
    current.current = session;
    controller.current?.revoked();
  }, [session]);
  useEffect(() => {
    const client = projectController(request, () => current.current, next => {
      if (next.notice === "created" || next.notice === "saved" || next.notice === "denied") search("");
      update(next);
    });
    controller.current = client;
    return () => { client.close(); controller.current = null; };
  }, []);

  const { me, projects, project, ready } = session;
  const owner = me?.is_bootstrap_superuser === true;
  const canEdit = session.can("settings.manage");
  const { phase, stale, notice, form } = view;
  const hidden = notice === "denied" && (stale || phase === "refreshing");
  const denied = !me || hidden || (!owner && !projects.length);
  const failed = stale || !!session.error;
  const state = !ready ? "loading" : denied ? "denied" : failed ? "error" : projects.length ? "ready" : "empty";
  const busy = phase !== "idle";
  const disabled = busy || failed;
  const visible = matching(projects, query, project?.id);
  const notes = {
    created: t("Проект создан.", "Project created."),
    saved: t("Изменения сохранены.", "Changes saved."),
    unconfirmed: t("Панель не подтвердила запись. Проверьте список перед повтором.",
      "The panel did not confirm the change. Check the list before trying again."),
    denied: t("Проект недоступен или права изменились.", "The project is unavailable or your permissions changed."),
    missing: t("Проект создан, но недоступен для выбора.", "Project created but unavailable for selection."),
  };
  function select(id: string, open: boolean) {
    if (disabled) return;
    if (!session.choose(id)) return;
    if (open) router.push("/new/");
  }
  const refresh = () => controller.current?.refresh();
  const refreshButton = <Button type="button" variant="outline" data-action={failed || denied ? "retry" : "refresh"}
    disabled={busy} loading={phase === "refreshing"} onClick={refresh} leftIcon={<RefreshCw size={16} aria-hidden />}>
    {failed || denied ? t("Повторить", "Retry") : t("Обновить", "Refresh")}
  </Button>;
  return <div data-projects={state} className={s.page}>
    <PageHeader art="folder" title={t("Проекты", "Projects")}
      description={t("Выберите проект для работы или откройте его обзор.",
        "Select your working project or open its overview.")}
      actions={ready && owner && !denied &&
        <Button type="button" data-action="create" leftIcon={<Plus size={17} aria-hidden />}
          onClick={() => controller.current?.begin(null)} disabled={disabled}>
          {t("Создать проект", "Create project")}
        </Button>} />
    {!ready ? <InlineLoader /> : <div className={s.stack}>
      {notice && <p data-project-notice={notice} className={notice === "saved" || notice === "created" ? s.saved : s.warning}
        role={notice === "saved" || notice === "created" ? "status" : "alert"}>{notes[notice]}</p>}
      {failed && <div role="alert" className={s.warning}>
        <p>{t("Не удалось обновить список. Повторите загрузку, чтобы продолжить.",
          "Could not refresh projects. Reload the list to continue.")}</p>
        {refreshButton}
      </div>}
      {denied ? !failed && <section className={s.empty}>
        <h2>{t("Нет доступа к проектам", "No project access")}</h2>
        <p>{t("Попросите владельца панели предоставить доступ.", "Ask the panel owner to grant access.")}</p>
        {refreshButton}
      </section> : !projects.length ? !failed && <section className={s.empty}>
        <FolderOpen size={26} aria-hidden />
        <h2>{t("Здесь появятся проекты", "No projects yet")}</h2>
        <p>{t("Создайте первый проект для нод и настроек.", "Create your first project for nodes and settings.")}</p>
        {refreshButton}
      </section> : <>
        <div className={s.toolbar}>
          <div className={s.search}>
            <Input data-project-search="" type="search" value={query} onChange={event => search(event.target.value)}
              placeholder={t("Поиск проектов", "Search projects")} leftIcon={<Search size={16} aria-hidden />}
              aria-label={t("Поиск по названию и описанию проекта", "Search projects by name and description")} />
            {query && <Button data-action="clear" type="button" variant="ghost" size="icon"
              aria-label={t("Очистить поиск", "Clear search")} onClick={() => search("")}><X size={16} aria-hidden /></Button>}
          </div>
          <div className={s.totals}>
            <span className={s.count} role="status">{t("Проекты", "Projects")} · {visible.length} / {projects.length}</span>
            {!canEdit && <StatusLabel tone="muted">{t("Только чтение", "Read only")}</StatusLabel>}
            {!failed && refreshButton}
          </div>
        </div>
        {!visible.length ? <section className={s.empty}>
          <h2>{t("Проекты не найдены", "No matching projects")}</h2>
          <Button type="button" variant="outline" onClick={() => search("")}>{t("Показать все", "Show all")}</Button>
        </section> : <div className={s.grid}>
          {visible.map(p => <Tile project={p} key={p.id} format={format} current={p.id === project?.id}
            disabled={disabled} select={open => select(p.id, open)}
            edit={canEdit ? () => controller.current?.begin(p) : undefined} />)}
        </div>}
      </>}
      {form && controller.current && allowed(session, form.source) &&
        <Editor form={form} phase={phase} controller={controller.current} />}
    </div>}
  </div>;
}
