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
  allProjects,
  canGive,
  changes,
  initialDraft,
  projectGrant,
  protectedAccess,
  reopenDraft,
  sameTarget,
  statuses,
  toggle,
  togglePermission,
  validPassword,
  validate,
  type Actor,
  type Directory,
  type Draft,
  type Intent,
} from "./model";
import s from "./accounts.module.css";

type T = ReturnType<typeof useText>;
export const statusText = (t: T) => ({
  active: t("Активен", "Active"),
  invited: t("Приглашён", "Invited"),
  disabled: t("Отключён", "Disabled"),
});
export function accessText(keys: string[], t: T) {
  if (keys.includes("global.admin")) return t("Глобальный администратор", "Global administrator");
  if (keys.includes("*"))
    return t("Права проекта", "Project rights") + (keys.length > 1 ? " + " + (keys.length - 1) : "");
  return t("Прав · ", "Permissions · ") + keys.length;
}
export const permissions = (t: T): Record<string, string> => ({
  "*": t("Все права проекта", "All project capabilities"),
  "global.admin": t("Глобальный администратор", "Global administrator"),
  nodes: t("Ноды", "Nodes"),
  connection_units: "Flow",
  remnawave: "Remnawave",
  subscribers: t("Подписчики", "Subscribers"),
  subscriber_groups: t("Группы подписчиков", "Subscriber groups"),
  geo_assets: t("Геоданные", "Geo assets"),
  health: t("Мониторинг", "Health"),
  abuse: "Anti Abuse",
  security: t("Безопасность", "Security"),
  selfsteal: t("Сайты нод", "Node sites"),
  backups: t("Резервные копии", "Backups"),
  eagent: "E-Agent",
  audit: t("Аудит", "Audit"),
  statuspage: t("Страница статуса", "Status page"),
  subscription_page: t("Выдача подписок", "Subscription delivery"),
  settings: t("Настройки", "Settings"),
  accounts: t("Пользователи", "Users"),
  view: t("Просмотр", "View"),
  manage: t("Управление", "Manage"),
  create: t("Создание", "Create"),
  edit: t("Изменение", "Edit"),
  delete: t("Удаление", "Delete"),
  apply: t("Применение", "Apply"),
  operate: t("Операции", "Operations"),
  restore: t("Восстановление", "Restore"),
  incidents: t("Инциденты", "Incidents"),
  maintenance: t("Обслуживание", "Maintenance"),
  publish: t("Публикация", "Publish"),
  deploy: t("Развёртывание", "Deploy"),
});
export function grantText(key: string, words: Record<string, string>) {
  const [scope, action] = key.split(".");
  if (words[key]) return words[key];
  return words[scope] && words[action] ? words[scope] + " · " + words[action] : key;
}
type Props = {
  intent: Intent;
  actor: Actor;
  directory: Directory;
  project: string;
  projects: Project[];
  busy: boolean;
  reading: boolean;
  stale: boolean;
  error?: Problem;
  close: () => void;
  reset: () => void;
  refresh: () => void;
  save: (submission: Submission) => void;
};
type Step = "identity" | "access" | "review";

export function AccountEditor({
  intent: original,
  actor,
  directory,
  project,
  projects,
  busy,
  reading,
  stale,
  error,
  reset,
  refresh,
  close,
  save,
}: Props) {
  const t = useText(),
    labels = statusText(t),
    words = permissions(t);
  const [intent, setIntent] = useState(original);
  const { row } = intent;
  const deleting = intent.kind === "delete";
  const owner = actor.is_bootstrap_superuser;
  const protectedRow = !!row && protectedAccess(row, actor);
  const current = row && directory.accounts.find((v) => v.id === row.id);
  const conflict = row && (error === "changed" || !sameTarget(row, current));
  const [step, go] = useState<Step>(deleting ? "review" : "identity");
  const [draft, setDraft] = useState<Draft>(() => initialDraft(row, project));
  const [confirmation, confirm] = useState("");
  const [issue, warn] = useState<Problem>();
  const [abandon, ask] = useState(false);
  const [query, search] = useState("");
  const [onlySelected, selectOnly] = useState(false);
  const beforeFull = useRef<string[]>([]);
  const beforeWildcard = useRef<string[]>(row?.permissions.filter(projectGrant) || []);
  const password = useRef<HTMLInputElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const locked = busy || stale || !!conflict || current?.can_manage === false;
  const changeset = row && changes(row, draft);
  const dirty = changeset
    ? !!Object.keys(changeset).length
    : !!(
        draft.username ||
        draft.display_name ||
        draft.permissions.length ||
        password.current?.value ||
        draft.project_ids.join() !== initialDraft(undefined, project).project_ids.join()
      );
  const full = draft.permissions.includes("global.admin"),
    wildcard = draft.permissions.includes("*");
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const known = directory.groups.flatMap((g) => g.permissions);
  const missing = draft.permissions.filter((p) => p !== "*" && !known.includes(p));
  const problems: Record<Problem, string> = {
    name: t("Укажите логин.", "Enter a username."),
    password: t("Введите пароль от 8 до 72 байт.", "Enter a password of 8 to 72 bytes."),
    permission: t("Выберите хотя бы одно право.", "Select at least one permission."),
    project: t("Выберите проект.", "Choose a project."),
    changed: t("Запись изменилась во время редактирования.", "The account changed while you were editing."),
    forbidden: t("Проверьте выбранные права и проекты.", "Check the selected permissions and projects."),
    noChange: t("Нет изменений для сохранения.", "No changes to save."),
    confirm: t("Введите логин без изменений.", "Enter the exact username."),
    invalid: t("Панель отклонила данные. Проверьте поля.", "The panel rejected the data. Check the fields."),
    protected: t(
      "Панель защищает эту учётную запись от изменения.",
      "Account protection prevents this change.",
    ),
    duplicate: t(
      "Этот логин уже занят. Вернитесь к данным пользователя.",
      "That username is taken. Go back to user details.",
    ),
  };
  const problem = conflict ? "changed" : issue || error;
  useEffect(() => {
    const body = target.current?.parentElement;
    if (body) body.scrollTop = 0;
  }, [step, problem, stale, abandon]);
  function change(patch: Partial<Draft>) {
    if (locked) return;
    reset();
    warn(undefined);
    setDraft((old) => ({ ...old, ...patch }));
  }
  const canReopen = row && current && reopenDraft(row, current, draft, false);
  function reopen(copyName: boolean) {
    if (busy || stale || reading || !row || !current) return;
    const next = reopenDraft(row, current, draft, copyName);
    if (!next) return;
    setIntent({ kind: intent.kind, row: current });
    setDraft(next);
    confirm("");
    search("");
    ask(false);
    selectOnly(false);
    beforeFull.current = [];
    beforeWildcard.current = current.permissions.filter(projectGrant);
    changeStep(deleting ? "review" : "identity");
  }
  function changeStep(next: Step) {
    warn(undefined);
    reset();
    go(next);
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
    if (deleting || !dirty) close();
    else ask(!abandon);
  }

  function changeGrant(key: string) {
    if (locked) return;
    if (key === "global.admin") {
      if (full) return change({ permissions: beforeFull.current });
      beforeFull.current = draft.permissions;
    }
    if (key === "*") {
      if (wildcard)
        return change({
          permissions: [
            ...draft.permissions.filter((k) => k !== "*" && !projectGrant(k)),
            ...beforeWildcard.current,
          ],
        });
      beforeWildcard.current = draft.permissions.filter(projectGrant);
    }
    change({ permissions: togglePermission(draft.permissions, key) });
  }

  const grant = (key: string, label: string) => {
    const checked = draft.permissions.includes(key);
    const inherited = (full && key !== "global.admin") || (wildcard && projectGrant(key));
    const allowed = canGive(actor, key);
    if (!allowed && !checked && !inherited) return null;
    return (
      <label key={key} className={s.option} data-grant={key}>
        <input
          type="checkbox"
          checked={checked || inherited}
          disabled={locked || inherited || !allowed}
          onChange={() => changeGrant(key)}
        />
        <span>
          {label}
          {key !== "*" && <small>{key}</small>}
        </span>
      </label>
    );
  };
  const projectsText = (ids: string[]) =>
    ids.map((id) => projectNames.get(id) || id).join(", ") || t("Без проекта", "Unassigned");
  const accessList = (keys: string[]) => keys.map((k) => grantText(k, words)).join(", ") || "—";
  const permsByGroup = directory.groups
    .map((g) => {
      const title = words[g.key] || g.key;
      const keys = g.permissions.filter(
        (k) =>
          k !== "global.admin" &&
          !(wildcard && projectGrant(k)) &&
          (!onlySelected || draft.permissions.includes(k)) &&
          (canGive(actor, k) || draft.permissions.includes(k)) &&
          [title, k, grantText(k, words)].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
      );
      return { key: g.key, title, keys };
    })
    .filter((g) => g.keys.length);
  const review = (title: string, from: string | undefined, to: string) => (
    <div>
      <dt>{title}</dt>
      <dd>
        {from !== undefined && from !== to && <del>{from || "—"}</del>}
        <strong>{to || "—"}</strong>
      </dd>
    </div>
  );
  function delta(before: string[], after: string[], label: (key: string) => string) {
    const added = after.filter((k) => !before.includes(k)),
      removed = before.filter((k) => !after.includes(k));
    if (!added.length && !removed.length) return null;
    return (
      <div className={s.delta}>
        {!!added.length && (
          <div data-account-delta="added">
            <strong>{t("Добавлено", "Added")}</strong>
            <ul>
              {added.map((k) => (
                <li key={k}>{label(k)}</li>
              ))}
            </ul>
          </div>
        )}
        {!!removed.length && (
          <div data-account-delta="removed">
            <strong>{t("Снято", "Removed")}</strong>
            <ul>
              {removed.map((k) => (
                <li key={k}>{label(k)}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }
  const cancelLabel = t("Отмена", "Cancel");
  const buttons = (
    <div className={s.footer}>
      {abandon ? (
        <>
          <Button variant="outline" onClick={() => ask(false)}>
            {t("Продолжить", "Continue")}
          </Button>
          <Button variant="danger" onClick={close}>
            {t("Сбросить", "Discard")}
          </Button>
        </>
      ) : (
        <>
          <Button variant="ghost" disabled={busy} onClick={cancel}>
            {cancelLabel}
          </Button>
          {!deleting && step !== "identity" && !conflict && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => changeStep(step === "review" && !protectedRow ? "access" : "identity")}
            >
              {t("Назад", "Back")}
            </Button>
          )}
          {!conflict && (
            <Button
              data-next=""
              variant={deleting ? "danger" : "primary"}
              onClick={next}
              disabled={
                locked || (step === "review" && reading) || (deleting && confirmation !== row?.username)
              }
              loading={busy}
            >
              {deleting
                ? t("Удалить", "Delete")
                : step === "review"
                  ? row
                    ? t("Сохранить", "Save")
                    : t("Создать пользователя", "Create user")
                  : step === "access" || protectedRow
                    ? t("Проверить", "Review")
                    : t("Далее", "Next")}
            </Button>
          )}
        </>
      )}
    </div>
  );
  return (
    <Dialog
      open
      onClose={cancel}
      size={deleting ? "md" : "lg"}
      footer={buttons}
      title={
        deleting
          ? t("Удалить пользователя?", "Delete user?")
          : row
            ? t("Настройки пользователя", "User settings")
            : t("Добавить пользователя", "Add user")
      }
    >
      <div ref={target} className={s.editor} data-account-dialog={intent.kind} data-step={step}>
        {stale && (
          <div role="alert" className={s.notice}>
            <span>
              {t(
                "Не удалось проверить права и актуальность записи.",
                "Could not verify access and current data.",
              )}
            </span>
            <Button variant="outline" onClick={refresh} disabled={reading || busy}>
              {t("Повторить", "Retry")}
            </Button>
          </div>
        )}
        {problem && !conflict && (
          <p role="alert" className={s.notice}>
            {problems[problem]}
          </p>
        )}
        {conflict && row && !abandon && (
          <div className={s.stack} data-account-conflict="">
            <div className={s.notice} role="alert">
              <strong>{problems.changed}</strong>
              <span>
                {t(
                  "Изменения не отправятся повторно. Проверьте текущий доступ.",
                  "Nothing will be retried automatically. Check the current access.",
                )}
              </span>
            </div>
            {canReopen && current && !stale ? (
              <>
                <section className={s.group}>
                  <h3>
                    {t("Сейчас в панели", "Current account")} · @{current.username}
                  </h3>
                  <dl className={s.review}>
                    {review(t("Имя", "Name"), row.display_name, current.display_name)}
                    {review(
                      t("Статус", "Status"),
                      labels[row.status as keyof typeof labels],
                      labels[current.status as keyof typeof labels],
                    )}
                    {review(
                      t("Проекты", "Projects"),
                      allProjects(row) ? t("Все проекты", "All projects") : projectsText(row.project_ids),
                      allProjects(current)
                        ? t("Все проекты", "All projects")
                        : projectsText(current.project_ids),
                    )}
                    {review(
                      t("Права", "Permissions"),
                      accessList(row.permissions),
                      accessList(current.permissions),
                    )}
                  </dl>
                </section>
                {dirty && !deleting && (
                  <section className={s.group}>
                    <h3>{t("Ваши правки", "Your edits")}</h3>
                    <dl className={s.review}>
                      {changeset?.display_name !== undefined &&
                        review(t("Имя", "Name"), undefined, draft.display_name)}
                      {changeset?.status &&
                        review(t("Статус", "Status"), undefined, labels[draft.status as keyof typeof labels])}
                      {changeset?.project_ids &&
                        review(t("Проекты", "Projects"), undefined, projectsText(draft.project_ids))}
                      {changeset?.permissions &&
                        review(t("Права", "Permissions"), undefined, accessList(draft.permissions))}
                    </dl>
                    <p className={s.note}>
                      {t(
                        "После открытия текущей версии выберите изменения прав, проектов и статуса заново.",
                        "After opening the current version, reselect any changes to permissions, projects and status.",
                      )}
                    </p>
                  </section>
                )}
                <div className={s.actions}>
                  <Button
                    data-account-resolution="latest"
                    disabled={busy || reading}
                    onClick={() => reopen(false)}
                  >
                    {t("Открыть текущую версию", "Open current version")}
                  </Button>
                  {!deleting &&
                    changeset?.display_name !== undefined &&
                    draft.display_name !== current.display_name && (
                      <Button
                        data-account-resolution="name"
                        disabled={busy || reading}
                        variant="outline"
                        onClick={() => reopen(true)}
                      >
                        {t("Перенести только имя", "Keep only my name edit")}
                      </Button>
                    )}
                </div>
              </>
            ) : (
              !stale && (
                <div className={s.stack}>
                  <span>
                    {current
                      ? t(
                          "Не удалось получить новую версию записи.",
                          "A newer version could not be verified.",
                        )
                      : t(
                          "Пользователь удалён или больше недоступен.",
                          "The user was deleted or is no longer available.",
                        )}
                  </span>
                  <Button variant="outline" disabled={reading || busy} onClick={refresh}>
                    {t("Обновить", "Refresh")}
                  </Button>
                </div>
              )
            )}
          </div>
        )}
        <div hidden={abandon || !!conflict}>
          {row && !deleting && (
            <div className={s.identity} data-account-identity="">
              <strong>@{row.username}</strong>
              <span>{labels[row.status as keyof typeof labels]}</span>
              {protectedRow && (
                <span>{row.id === actor.id ? t("Вы", "You") : t("Владелец панели", "Panel owner")}</span>
              )}
            </div>
          )}
          {!deleting && (
            <div className={s.steps}>
              <span aria-current={step === "identity" ? "step" : undefined} data-active={step === "identity"}>
                {t("Пользователь", "User")}
              </span>
              {!protectedRow && (
                <span aria-current={step === "access" ? "step" : undefined} data-active={step === "access"}>
                  {t("Доступ", "Access")}
                </span>
              )}
              <span aria-current={step === "review" ? "step" : undefined} data-active={step === "review"}>
                {t("Проверка", "Review")}
              </span>
            </div>
          )}
          {deleting && row ? (
            <div className={s.stack}>
              <div className={s.notice} role="alert">
                {t(
                  "Аккаунт будет удалён, все его сеансы завершатся.",
                  "The account will be deleted and all its sessions will end.",
                )}
              </div>
              <dl className={s.review}>
                {review(t("Имя", "Name"), undefined, row.display_name || row.username)}
                {review(
                  t("Проекты", "Projects"),
                  undefined,
                  allProjects(row) ? t("Все проекты", "All projects") : projectsText(row.project_ids),
                )}
                {review(t("Доступ", "Access"), undefined, accessText(row.permissions, t))}
              </dl>
              <label className={s.field}>
                {t("Для удаления введите логин ", "To delete, type ")}
                <strong>{row.username}</strong>
                <Input
                  id="account-delete"
                  value={confirmation}
                  autoComplete="off"
                  disabled={locked}
                  onChange={(e) => confirm(e.target.value)}
                />
              </label>
            </div>
          ) : (
            <>
              <div hidden={step !== "identity"}>
                <div className={s.stack}>
                  <label className={s.field}>
                    {t("Имя", "Name")}
                    <Input
                      id="account-name"
                      autoComplete="off"
                      disabled={locked}
                      value={draft.display_name}
                      onChange={(e) => change({ display_name: e.target.value })}
                    />
                  </label>
                  <label className={s.field}>
                    {t("Логин", "Username")}
                    <Input
                      id="account-login"
                      autoComplete="off"
                      disabled={locked || !!row}
                      value={draft.username}
                      onChange={(e) => change({ username: e.target.value })}
                    />
                  </label>
                  {!row && (
                    <label className={s.field}>
                      {t("Пароль", "Password")}
                      <Input
                        id="account-password"
                        ref={password}
                        type="password"
                        autoComplete="new-password"
                        disabled={locked}
                        onChange={() => change({})}
                      />
                      <span className={s.note}>
                        {t(
                          "От 8 до 72 байт. Кириллица занимает несколько байт на символ.",
                          "Use 8 to 72 bytes. Some characters use multiple bytes.",
                        )}
                      </span>
                    </label>
                  )}
                  {protectedRow && (
                    <p className={s.notice}>
                      {t(
                        "В этой записи можно изменить только имя.",
                        "Only the name can be changed for this account.",
                      )}
                    </p>
                  )}
                </div>
              </div>
              {step === "access" && (
                <div className={s.stack}>
                  {row && (
                    <div className={s.field}>
                      <strong>{t("Статус", "Status")}</strong>
                      <Select
                        value={draft.status}
                        ariaLabel={t("Статус пользователя", "User status")}
                        disabled={locked}
                        onChange={(status) => change({ status })}
                        options={statuses.map((k) => ({ value: k, label: labels[k] }))}
                      />
                      {draft.status !== "active" && (
                        <span className={s.note}>
                          {draft.status === "disabled"
                            ? t(
                                "После отключения все сеансы пользователя завершатся.",
                                "Disabling this account ends its sessions.",
                              )
                            : t("Для входа нужен активный статус.", "The account must be active to sign in.")}
                        </span>
                      )}
                    </div>
                  )}
                  <section className={s.group}>
                    <h3>{t("Проекты", "Projects")}</h3>
                    {row && allProjects(row) ? (
                      <p className={s.note}>
                        {t(
                          "У пользователя есть доступ ко всем проектам.",
                          "This user has access to every project.",
                        )}
                      </p>
                    ) : (
                      <div className={s.options}>
                        {[...new Set([...projects.map((p) => p.id), ...draft.project_ids])].map((id) => (
                          <label key={id} className={s.option} data-project={id}>
                            <input
                              type="checkbox"
                              checked={draft.project_ids.includes(id)}
                              disabled={locked || !owner || !projectNames.has(id)}
                              onChange={() => change({ project_ids: toggle(draft.project_ids, id) })}
                            />
                            <span>
                              {projectNames.get(id) || id}
                              {project === id && <small>{t("Текущий проект", "Current project")}</small>}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                    {!owner && (
                      <p className={s.note}>
                        {t(
                          "Доступ ограничен выбранным проектом. Общими аккаунтами управляет владелец.",
                          "Access is limited to this project. The panel owner manages shared accounts.",
                        )}
                      </p>
                    )}
                  </section>
                  <section className={s.group}>
                    <h3>
                      {t("Права доступа", "Permissions")} · {draft.permissions.length}
                    </h3>
                    {known.includes("global.admin") &&
                      grant("global.admin", t("Глобальный администратор", "Global administrator"))}
                    {full ? (
                      <p className={s.notice} role="alert">
                        {t(
                          "Все полномочия панели, включая глобальные настройки.",
                          "All panel capabilities, including global settings.",
                        )}
                      </p>
                    ) : (
                      <>
                        {grant("*", t("Все права проекта", "All project capabilities"))}
                        {wildcard && (
                          <p className={s.note}>
                            {t(
                              "Включено управление пользователями, нодами, Flow, Remnawave и подписчиками.",
                              "Includes user, node, Flow, Remnawave and subscriber management.",
                            )}
                          </p>
                        )}
                        <Input
                          type="search"
                          aria-label={t("Поиск прав", "Find permissions")}
                          placeholder={t("Название или код", "Name or code")}
                          value={query}
                          onChange={(e) => search(e.target.value)}
                        />
                        <label className={s.only} data-account-selected="">
                          <input
                            type="checkbox"
                            checked={onlySelected}
                            onChange={() => selectOnly(!onlySelected)}
                          />
                          {t("Только выбранные", "Selected only")}
                        </label>
                        {!permsByGroup.length && (
                          <p className={s.note} role="status">
                            {t(
                              "Нет отдельных прав по этому фильтру.",
                              "No individual permissions match this filter.",
                            )}
                          </p>
                        )}
                        {permsByGroup.map((g) => (
                          <div key={g.key} className={s.grants}>
                            <h4>{g.title}</h4>
                            <div className={s.options}>
                              {g.keys.map((k) => grant(k, words[k.split(".").at(-1) || ""] || k))}
                            </div>
                          </div>
                        ))}
                        {!!missing.length && (
                          <p className={s.note}>
                            {t("Дополнительные права", "Additional permissions")} · {missing.join(", ")}
                          </p>
                        )}
                      </>
                    )}
                  </section>
                </div>
              )}
              {step === "review" && (
                <div className={s.stack}>
                  <dl className={s.review} data-account-review="">
                    {review(t("Логин", "Username"), undefined, draft.username.trim())}
                    {review(
                      t("Имя", "Name"),
                      row?.display_name,
                      row ? draft.display_name : draft.display_name.trim() || draft.username.trim(),
                    )}
                    {review(
                      t("Статус", "Status"),
                      row && labels[row.status as keyof typeof labels],
                      labels[draft.status as keyof typeof labels],
                    )}
                    {!protectedRow && (
                      <>
                        {review(
                          t("Проекты", "Projects"),
                          undefined,
                          row && allProjects(row)
                            ? t("Все проекты", "All projects")
                            : projectsText(draft.project_ids),
                        )}
                        {review(t("Права", "Permissions"), undefined, accessList(draft.permissions))}
                      </>
                    )}
                  </dl>
                  {row && changeset?.project_ids && (
                    <section className={s.group}>
                      <h3>{t("Изменения проектов", "Project changes")}</h3>
                      {delta(row.project_ids, draft.project_ids, (k) => projectNames.get(k) || k)}
                    </section>
                  )}
                  {row && changeset?.permissions && (
                    <section className={s.group}>
                      <h3>{t("Изменения прав", "Permission changes")}</h3>
                      {delta(row.permissions, draft.permissions, (k) => grantText(k, words))}
                    </section>
                  )}
                  {!protectedRow && (full || wildcard || draft.permissions.includes("accounts.manage")) && (
                    <p className={s.notice} role="alert">
                      {full
                        ? t("Полные полномочия на всей панели.", "Full panel-wide authority.")
                        : t(
                            "Пользователь сможет управлять другими пользователями в своих проектах.",
                            "The user will be able to manage users in their projects.",
                          )}
                    </p>
                  )}
                  {(changeset?.status === "disabled" || changeset?.project_ids?.length === 0) && (
                    <p className={s.notice} role="alert">
                      {changeset?.status === "disabled"
                        ? t(
                            "Пользователь потеряет доступ к панели, все его сеансы завершатся.",
                            "This user will lose access and all sessions will end.",
                          )
                        : t(
                            "После сохранения у пользователя не останется назначенных проектов.",
                            "No projects will be assigned to this user after saving.",
                          )}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        {abandon && (
          <div className={s.notice} role="alert">
            {t("Сбросить несохранённые изменения?", "Discard unsaved changes?")}
          </div>
        )}
      </div>
    </Dialog>
  );
}
