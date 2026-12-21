"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/new/button";
import { Dialog } from "@/components/new/dialog";
import { Input } from "@/components/new/input";
import { Select } from "@/components/new/select";
import type { Project } from "@/lib/api";
import { useText } from "@/lib/state";
import type { Problem, Submission } from "./directory";
import {
  canGive, changes, initialDraft, projectGrant, protectedAccess, sameTarget, statuses,
  toggle, togglePermission, validPassword, validate,
  type Actor, type Directory, type Draft, type Intent,
} from "./model";
import s from "./accounts.module.css";

type T = ReturnType<typeof useText>;
export const statusText = (t: T) => ({
  active: t("Активен", "Active"), invited: t("Приглашён", "Invited"), disabled: t("Отключён", "Disabled"),
});
export function accessText(keys: string[], t: T) {
  if (keys.includes("global.admin")) return t("Глобальный администратор", "Global administrator");
  if (keys.includes("*")) return t("Права проекта", "Project rights") + (keys.length > 1 ? " + " + (keys.length - 1) : "");
  return t("Прав · ", "Permissions · ") + keys.length;
}
const permissions = (t: T): Record<string, string> => ({
  nodes: t("Ноды", "Nodes"), connection_units: "Flow", remnawave: "Remnawave",
  subscribers: t("Подписчики", "Subscribers"), subscriber_groups: t("Группы подписчиков", "Subscriber groups"),
  geo_assets: t("Геоданные", "Geo assets"), health: t("Мониторинг", "Health"),
  abuse: "Anti Abuse", security: t("Безопасность", "Security"), selfsteal: t("Сайты нод", "Node sites"),
  backups: t("Резервные копии", "Backups"), eagent: "E-Agent", audit: t("Аудит", "Audit"),
  statuspage: t("Страница статуса", "Status page"), subscription_page: t("Страница подписки", "Subscription page"),
  settings: t("Настройки", "Settings"), accounts: t("Пользователи", "Users"),
  view: t("Просмотр", "View"), manage: t("Управление", "Manage"), create: t("Создание", "Create"),
  edit: t("Изменение", "Edit"), delete: t("Удаление", "Delete"), apply: t("Применение", "Apply"),
  operate: t("Операции", "Operations"), restore: t("Восстановление", "Restore"),
  incidents: t("Инциденты", "Incidents"), maintenance: t("Обслуживание", "Maintenance"),
  publish: t("Публикация", "Publish"), deploy: t("Развёртывание", "Deploy"),
});
type Props = {
  intent: Intent; actor: Actor; directory: Directory; project: string; projects: Project[];
  busy: boolean; reading: boolean; stale: boolean; error?: Problem;
  close: () => void; reset: () => void; refresh: () => void; save: (submission: Submission) => void;
};
type Step = "identity" | "access" | "review";

export function AccountEditor({ intent, actor, directory, project, projects, busy, reading, stale, error,
  reset, refresh, close, save }: Props) {
  const t = useText(), labels = statusText(t), words = permissions(t);
  const { row } = intent;
  const deleting = intent.kind === "delete";
  const owner = actor.is_bootstrap_superuser;
  const protectedRow = !!row && protectedAccess(row, actor);
  const conflict = row && !sameTarget(row, directory.accounts.find(v => v.id === row.id));
  const [step, go] = useState<Step>(deleting ? "review" : "identity");
  const [draft, setDraft] = useState<Draft>(() => initialDraft(row, project));
  const [confirmation, confirm] = useState("");
  const [issue, warn] = useState<Problem>();
  const [abandon, ask] = useState(false);
  const [query, search] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const locked = busy || stale || !!conflict;
  const changeset = row && changes(row, draft);
  const dirty = changeset ? !!Object.keys(changeset).length :
    !!(draft.username || draft.display_name || draft.permissions.length || password.current?.value);
  const full = draft.permissions.includes("global.admin"), wildcard = draft.permissions.includes("*");
  const projectNames = new Map(projects.map(p => [p.id, p.name]));
  const known = directory.groups.flatMap(g => g.permissions);
  const missing = draft.permissions.filter(p => p !== "*" && !known.includes(p));
  const problems: Record<Problem, string> = {
    name: t("Укажите логин.", "Enter a username."),
    password: t("Введите пароль от 8 до 72 байт.", "Enter a password of 8 to 72 bytes."),
    permission: t("Выберите хотя бы одно право.", "Select at least one permission."),
    project: t("Выберите проект.", "Choose a project."),
    changed: t("Пользователь изменился. Закройте редактор и откройте актуальную запись.",
      "The account changed. Close the editor and reopen the current record."),
    forbidden: t("Проверьте выбранные права и проекты.", "Check the selected permissions and projects."),
    noChange: t("Нет изменений для сохранения.", "No changes to save."),
    confirm: t("Введите логин без изменений.", "Enter the exact username."),
    invalid: t("Панель отклонила данные. Проверьте поля.", "The panel rejected the data. Check the fields."),
    protected: t("Панель защищает эту учётную запись от изменения.", "Account protection prevents this change."),
    duplicate: t("Этот логин уже занят. Вернитесь к данным пользователя.", "That username is taken. Go back to user details."),
  };
  const problem = conflict ? "changed" : issue || error;
  useEffect(() => {
    const body = target.current?.parentElement;
    if (body) body.scrollTop = 0;
  }, [step, problem, stale, abandon]);
  function change(patch: Partial<Draft>) {
    if (locked) return;
    reset(); warn(undefined);
    setDraft(old => ({ ...old, ...patch }));
  }
  function changeStep(next: Step) {
    warn(undefined); reset(); go(next);
  }
  function next() {
    if (locked || abandon) return;
    if (step === "identity") {
      if (!draft.username.trim()) return warn("name");
      if (!row && !validPassword(password.current?.value || "")) return warn("password");
      if (protectedRow && !dirty) return warn("noChange");
      return changeStep(protectedRow ? "review" : "access");
    }
    const invalid = validate(intent, draft, directory, project);
    if (invalid) return warn(invalid);
    if (step === "access") return changeStep("review");
    if (reading || (deleting && confirmation !== row?.username)) return;
    if (!row && !validPassword(password.current?.value || "")) return changeStep("identity");
    save({ actor, intent, draft, confirmation, password: password.current?.value || "" });
  }
  function cancel() {
    if (busy) return;
    if (deleting || conflict || !dirty) close();
    else ask(!abandon);
  }

  const grant = (key: string, label: string) => {
    const checked = draft.permissions.includes(key);
    const inherited = full && key !== "global.admin" || wildcard && projectGrant(key);
    const allowed = canGive(actor, key);
    if (!allowed && !checked && !inherited) return null;
    return <label key={key} className={s.option} data-grant={key}>
      <input type="checkbox" checked={checked || inherited} disabled={locked || inherited || !allowed}
        onChange={() => change({ permissions: togglePermission(draft.permissions, key) })} />
      <span>{label}{key !== "*" && <small>{key}</small>}</span>
    </label>;
  };
  const projectsText = (ids: string[]) => ids.map(id => projectNames.get(id) || id).join(", ") ||
    t("Без проекта", "Unassigned");
  const review = (title: string, from: string | undefined, to: string) =>
    <div><dt>{title}</dt><dd>{from !== undefined && from !== to && <del>{from || "—"}</del>}<strong>{to || "—"}</strong></dd></div>;
  const cancelLabel = t("Отмена", "Cancel");
  const buttons = <div className={s.footer}>
    {abandon ? <>
      <Button variant="outline" onClick={() => ask(false)}>{t("Продолжить", "Continue")}</Button>
      <Button variant="danger" onClick={close}>{t("Сбросить", "Discard")}</Button>
    </> : <>
      <Button variant="ghost" disabled={busy} onClick={cancel}>{cancelLabel}</Button>
      {!deleting && step !== "identity" && !conflict &&
        <Button variant="outline" disabled={busy} onClick={() => changeStep(step === "review" && !protectedRow ? "access" : "identity")}>
          {t("Назад", "Back")}
        </Button>}
      {!conflict && <Button data-next="" variant={deleting ? "danger" : "primary"} onClick={next}
        disabled={locked || (step === "review" && reading) || (deleting && confirmation !== row?.username)}
        loading={busy}>
        {deleting ? t("Удалить", "Delete") : step === "review" ? row ? t("Сохранить", "Save")
          : t("Создать пользователя", "Create user") : step === "access" || protectedRow
            ? t("Проверить", "Review") : t("Далее", "Next")}
      </Button>}
    </>}
  </div>;
  return <Dialog open onClose={cancel} size={deleting ? "md" : "lg"} footer={buttons}
    title={deleting ? t("Удалить пользователя?", "Delete user?") : row
      ? t("Настройки пользователя", "User settings") : t("Добавить пользователя", "Add user")}>
    <div ref={target} className={s.editor} data-account-dialog={intent.kind} data-step={step}>
      {stale && <div role="alert" className={s.notice}>
        <span>{t("Не удалось проверить права и актуальность записи.", "Could not verify access and current data.")}</span>
        <Button variant="outline" onClick={refresh} disabled={reading || busy}>{t("Повторить", "Retry")}</Button>
      </div>}
      {problem && <p role="alert" className={s.notice}>{problems[problem]}</p>}
      <div hidden={abandon}>
        {!deleting && <div className={s.steps}>
          <span data-active={step === "identity"}>{t("Пользователь", "User")}</span>
          {!protectedRow && <span data-active={step === "access"}>{t("Доступ", "Access")}</span>}
          <span data-active={step === "review"}>{t("Проверка", "Review")}</span>
        </div>}
        {deleting && row ? <div className={s.stack}>
          <p>{t("Пользователь потеряет доступ к панели и всем назначенным проектам.",
            "The user will lose access to the panel and every assigned project.")}</p>
          <strong>{row.display_name || row.username}</strong>
          <p className={s.note}>{projectsText(row.project_ids)}</p>
          <label className={s.field}>{t("Для удаления введите логин ", "To delete, type ")}<strong>{row.username}</strong>
            <Input id="account-delete" value={confirmation} autoComplete="off" disabled={locked} onChange={e => confirm(e.target.value)} />
          </label>
        </div> : <>
          <div hidden={step !== "identity"}>
            <div className={s.stack}>
              <label className={s.field}>{t("Имя", "Name")}<Input id="account-name" autoComplete="off"
                disabled={locked} value={draft.display_name} onChange={e => change({ display_name: e.target.value })} /></label>
              <label className={s.field}>{t("Логин", "Username")}<Input id="account-login" autoComplete="off"
                disabled={locked || !!row} value={draft.username} onChange={e => change({ username: e.target.value })} /></label>
              {!row && <label className={s.field}>{t("Пароль", "Password")}
                <Input id="account-password" ref={password} type="password" autoComplete="new-password" disabled={locked}
                  onChange={() => change({})} />
                <span className={s.note}>{t("От 8 до 72 байт. Кириллица занимает несколько байт на символ.",
                  "Use 8 to 72 bytes. Some characters use multiple bytes.")}</span>
              </label>}
              {protectedRow && <p className={s.notice}>{t("В этой записи можно изменить только имя.",
                "Only the name can be changed for this account.")}</p>}
            </div>
          </div>
          {step === "access" && <div className={s.stack}>
            {row && <div className={s.field}><strong>{t("Статус", "Status")}</strong>
              <Select value={draft.status} ariaLabel={t("Статус пользователя", "User status")} disabled={locked}
                onChange={status => change({ status })} options={statuses.map(k => ({ value: k, label: labels[k] }))} />
            </div>}
            <section className={s.group}><h3>{t("Проекты", "Projects")}</h3>
              <div className={s.options}>
                {[...new Set([...projects.map(p => p.id), ...draft.project_ids])].map(id =>
                  <label key={id} className={s.option} data-project={id}>
                    <input type="checkbox" checked={draft.project_ids.includes(id)} disabled={locked || !owner || !projectNames.has(id)}
                      onChange={() => change({ project_ids: toggle(draft.project_ids, id) })} />
                    <span>{projectNames.get(id) || id}</span>
                  </label>)}
              </div>
              {!owner && <p className={s.note}>{t("Доступ ограничен выбранным проектом. Общими аккаунтами управляет владелец.",
                "Access is limited to this project. The panel owner manages shared accounts.")}</p>}
            </section>
            <section className={s.group}><h3>{t("Права доступа", "Permissions")} · {draft.permissions.length}</h3>
              {known.includes("global.admin") && grant("global.admin", t("Глобальный администратор", "Global administrator"))}
              {full ? <p className={s.notice} role="alert">{t("Все полномочия панели, включая глобальные настройки.",
                "All panel capabilities, including global settings.")}</p> : <>
                {grant("*", t("Все права проекта", "All project capabilities"))}
                {wildcard && <p className={s.note}>{t("Включено управление пользователями, нодами, Flow, Remnawave и подписчиками.",
                  "Includes user, node, Flow, Remnawave and subscriber management.")}</p>}
                <Input type="search" aria-label={t("Поиск прав", "Find permissions")} placeholder={t("Название или код права", "Permission name or code")}
                  value={query} onChange={e => search(e.target.value)} />
                {directory.groups.map(g => {
                  const title = words[g.key] || g.key;
                  const keys = g.permissions.filter(k => k !== "global.admin" && !(wildcard && projectGrant(k)) &&
                    (canGive(actor, k) || draft.permissions.includes(k)) &&
                    [title, k, words[k.split(".").at(-1) || ""]].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
                  return keys.length > 0 && <div key={g.key} className={s.grants}>
                    <h4>{title}</h4>
                    <div className={s.options}>{keys.map(k => grant(k, words[k.split(".").at(-1) || ""] || k))}</div>
                  </div>;
                })}
                {!!missing.length && <p className={s.note}>{t("Дополнительные права", "Additional permissions")} · {missing.join(", ")}</p>}
              </>}
            </section>
          </div>}
          {step === "review" && <div className={s.stack}>
            <dl className={s.review}>
              {review(t("Логин", "Username"), undefined, draft.username.trim())}
              {review(t("Имя", "Name"), row?.display_name, row ? draft.display_name : draft.display_name.trim() || draft.username.trim())}
              {changeset?.status && review(t("Статус", "Status"), labels[row!.status as keyof typeof labels],
                labels[draft.status as keyof typeof labels])}
              {!protectedRow && <>
                {review(t("Проекты", "Projects"), row && projectsText(row.project_ids), projectsText(draft.project_ids))}
                {review(t("Права", "Permissions"), row?.permissions.join(", "), draft.permissions.join(", "))}
              </>}
            </dl>
            {!protectedRow && (full || wildcard) && <p className={s.notice} role="alert">
              {full ? t("Полные полномочия на всей панели.", "Full panel-wide authority.")
                : t("Пользователь сможет управлять другими пользователями в своих проектах.",
                  "The user will be able to manage users in their projects.")}
            </p>}
            {(changeset?.status === "disabled" || changeset?.project_ids?.length === 0) &&
              <p className={s.notice} role="alert">{t("Проверьте ограничение доступа перед сохранением.",
                "Review the access restriction before saving.")}</p>}
          </div>}
        </>}
      </div>
      {abandon && <div className={s.notice} role="alert">{t("Сбросить несохранённые изменения?", "Discard unsaved changes?")}</div>}
    </div>
  </Dialog>;
}
