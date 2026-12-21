"use client";

import { useLayoutEffect, useRef, useState } from "react";
import {
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UsersRound,
  UserCheck,
  UserMinus,
  UserPlus,
  Folder,
  LockKeyhole,
} from "lucide-react";
import { Button } from "@/components/new/button";
import { PageHeader } from "@/components/new/feedback";
import { Input } from "@/components/new/input";
import { StatusLabel } from "@/components/new/section-nav";
import { Select } from "@/components/new/select";
import { InlineLoader } from "@/components/new/state";
import { pollVisible } from "@/components/new/operations/poll.cjs";
import { request, type Project } from "@/lib/api";
import { useSession, useText } from "@/lib/state";
import { directoryController, type Notice, type Phase, type Problem } from "./directory";
import { AccountEditor, accessText, statusText, permissions, grantText } from "./editor";
import {
  allProjects,
  matching,
  protectedAccess,
  sameActor,
  type Actor,
  type Directory,
  type Intent,
} from "./model";
import s from "./accounts.module.css";

export default function Accounts() {
  const session = useSession(),
    t = useText();
  if (
    !session.me ||
    !session.can("accounts.manage") ||
    (!session.me.is_bootstrap_superuser && !session.project)
  ) {
    return (
      <section className={s.panel} data-accounts="denied" role="alert">
        {t("Нет доступа к управлению пользователями.", "No access to user management.")}
      </section>
    );
  }
  return (
    <Users
      key={JSON.stringify([session.scope, session.project?.id])}
      actor={session.me}
      project={session.project?.id || ""}
      projects={session.projects}
    />
  );
}

function Users({ actor, project, projects }: { actor: Actor; project: string; projects: Project[] }) {
  const t = useText();
  const controller = useRef<ReturnType<typeof directoryController> | null>(null);
  const [data, setData] = useState<Directory>();
  const [phase, setPhase] = useState<Phase>("idle");
  const [problem, setProblem] = useState<Problem>();
  const [notice, setNotice] = useState<Notice>();
  const [state, setState] = useState<"loading" | "ready" | "denied" | "stale">("loading");
  const [editor, setEditor] = useState<{ intent: Intent; actor: Actor }>();
  const editing = useRef(editor);
  const principal = useRef(actor);
  function open(next?: typeof editor) {
    editing.current = next;
    setEditor(next);
  }
  const [query, search] = useState(""),
    [status, filter] = useState(""),
    [scope, select] = useState("");
  const owner = actor.is_bootstrap_superuser;
  useLayoutEffect(() => {
    function finish(message: Notice) {
      setNotice(message);
      open(undefined);
      setProblem(undefined);
    }
    const current = directoryController(request, principal.current, project, {
      activity: setPhase,
      restricted(ids) {
        const target = editing.current?.intent.row;
        if (target && ids.includes(target.id)) finish("unavailable");
        const restricted = new Set(ids);
        setData((old) => {
          if (!old?.accounts.some((a) => a.can_manage !== false && restricted.has(a.id))) return old;
          return {
            ...old,
            accounts: old.accounts.map((a) => (restricted.has(a.id) ? { ...a, can_manage: false } : a)),
          };
        });
      },
      loaded(next) {
        setData(next);
        setState("ready");
        const editor = editing.current;
        if (editor && !sameActor(editor.actor, next.actor)) finish("accessChanged");
        else if (editor?.intent.row && !next.accounts.some((row) => row.id === editor.intent.row?.id))
          finish("unavailable");
      },
      failed(value) {
        setState(value);
        if (value === "denied") {
          setData(undefined);
          open(undefined);
          setProblem(undefined);
          setNotice(undefined);
          search("");
          filter("");
          select("");
        }
      },
      problem: setProblem,
      finish,
    });
    controller.current = current;
    const stop = pollVisible(current.refresh, 30000);
    return () => {
      stop();
      current.close();
      controller.current = null;
    };
  }, [project]);

  const accounts = data?.accounts || [];
  const words = permissions(t);
  const matches = matching(accounts, query, "", scope, projects, (row) =>
    row.is_bootstrap_superuser
      ? t("Владелец панели Все права панели", "Panel owner All panel permissions")
      : row.permissions.map((k) => grantText(k, words)).join(" "),
  );
  const visible = status ? matches.filter((a) => a.status === status) : matches;
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const labels = statusText(t);
  const stateLabel = (key: string) => labels[key as keyof typeof labels];
  const counts = [
    { key: "", title: t("Всего", "Total"), icon: UsersRound },
    { key: "active", title: t("Активны", "Active"), icon: UserCheck },
    { key: "invited", title: t("Приглашены", "Invited"), icon: UserPlus },
    { key: "disabled", title: t("Отключены", "Disabled"), icon: UserMinus },
  ];
  const notices: Record<Notice, string> = {
    saved: t("Пользователь сохранён.", "User saved."),
    deleted: t("Пользователь удалён.", "User deleted."),
    uncertain: t(
      "Панель не подтвердила запись. Проверьте обновлённый список перед повтором.",
      "The panel did not confirm the change. Check the refreshed list before trying again.",
    ),
    unavailable: t(
      "Изменить эту запись больше нельзя. Проверьте проект и доступ.",
      "You can no longer edit this account. Check the project and access.",
    ),
    accessChanged: t(
      "Ваши права изменились. Откройте редактор заново.",
      "Your permissions changed. Reopen the editor.",
    ),
  };
  const locked = state !== "ready" || phase === "write";
  const refresh = () => controller.current?.refresh();
  const begin = (intent: Intent) => {
    if (!data || locked || intent.row?.can_manage === false) return;
    setProblem(undefined);
    setNotice(undefined);
    open({ intent, actor: data.actor });
  };
  const clear = () => {
    search("");
    filter("");
    select("");
  };
  const signal = notice === "saved" || notice === "deleted";
  const allowedProjects = owner ? projects : projects.filter((p) => p.id === project);
  return (
    <div className={s.page} data-accounts={state}>
      <PageHeader
        art="people"
        title={t("Пользователи", "Users")}
        description={
          owner
            ? t("Учётные записи команды во всех проектах.", "Team accounts across all projects.")
            : t("Пользователи выбранного проекта.", "Users in the selected project.")
        }
        actions={
          data && (
            <Button
              data-action="add"
              leftIcon={<Plus size={17} />}
              disabled={locked || !allowedProjects.length}
              onClick={() => begin({ kind: "create" })}
            >
              {t("Добавить пользователя", "Add user")}
            </Button>
          )
        }
      />
      <div className={s.stack}>
        {state === "loading" && <InlineLoader />}
        {notice && (
          <p className={s.notice} role={signal ? "status" : "alert"}>
            {notices[notice]}
          </p>
        )}
        {(state === "denied" || state === "stale") && (
          <section className={s.notice} role="alert">
            <span>
              {state === "denied"
                ? t(
                    "Нет доступа к пользователям. Проверьте текущий проект и права.",
                    "User access denied. Check the current project and permissions.",
                  )
                : t(
                    "Не удалось обновить список и права. Изменения временно недоступны.",
                    "Could not refresh users and permissions. Editing is temporarily unavailable.",
                  )}
            </span>
            <Button variant="outline" onClick={refresh} disabled={phase !== "idle"}>
              {t("Повторить", "Retry")}
            </Button>
          </section>
        )}
        {data && (
          <>
            <div
              className={s.summary}
              data-account-summary=""
              role="group"
              aria-label={t("По статусу", "Filter by status")}
            >
              {counts.map(({ key, title, icon: Icon }) => (
                <button
                  type="button"
                  key={key}
                  data-status={key || "all"}
                  aria-pressed={status === key}
                  onClick={() => filter(status === key ? "" : key)}
                >
                  <span>{title}</span>
                  <strong>{key ? matches.filter((a) => a.status === key).length : matches.length}</strong>
                  <Icon size={18} aria-hidden />
                </button>
              ))}
            </div>
            <section className={s.panel}>
              <div className={s.line}>
                <div className={s.details}>
                  <h2>
                    {t("Команда", "Team")} · {visible.length}
                  </h2>
                  <span data-account-scope="" className={s.method}>
                    <Folder size={15} aria-hidden />
                    {owner
                      ? scope === "unassigned"
                        ? t("Без проекта", "Unassigned")
                        : scope
                          ? names.get(scope.slice(3))
                          : t("Все проекты", "All projects")
                      : names.get(project) || project}
                  </span>
                </div>
                <div className={s.actions}>
                  {(query || status || scope) && (
                    <Button variant="ghost" onClick={clear}>
                      {t("Сбросить", "Clear")}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    data-action="refresh"
                    leftIcon={<RefreshCw size={15} />}
                    onClick={refresh}
                    disabled={phase !== "idle"}
                  >
                    {t("Обновить", "Refresh")}
                  </Button>
                </div>
              </div>
              {!allowedProjects.length && (
                <p className={s.notice}>
                  {t("Создайте проект, чтобы добавить пользователя.", "Create a project to add a user.")}
                </p>
              )}
              <div className={s.toolbar}>
                <Input
                  type="search"
                  data-account-search=""
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  leftIcon={<Search size={16} aria-hidden />}
                  aria-label={t(
                    "Поиск пользователей по имени, логину, проекту или праву",
                    "Search users by name, login, project or permission",
                  )}
                  placeholder={t("Поиск по команде", "Search accounts")}
                />
                {owner && (
                  <div className={s.controls}>
                    <Select
                      ariaLabel={t("Проект", "Project")}
                      value={scope}
                      onChange={select}
                      options={[
                        { value: "", label: t("Все проекты", "All projects") },
                        { value: "unassigned", label: t("Без проекта", "Unassigned") },
                        ...projects.map((p) => ({ value: "id:" + p.id, label: p.name })),
                      ]}
                    />
                  </div>
                )}
              </div>
              {!visible.length && (
                <p className={s.note}>
                  {accounts.length
                    ? t("Пользователей с такими параметрами нет.", "No users match these filters.")
                    : t("В списке пока нет пользователей.", "No users yet.")}
                </p>
              )}
              {visible.map((a) => (
                <article
                  key={a.id}
                  className={s.row}
                  data-account-id={a.id}
                  data-account-access={
                    a.can_manage === false
                      ? "readonly"
                      : protectedAccess(a, data.actor)
                        ? "profile"
                        : "manage"
                  }
                >
                  <div className={s.person}>
                    <span className={s.avatar} aria-hidden>
                      {a.is_bootstrap_superuser ? (
                        <ShieldCheck size={20} />
                      ) : (
                        Array.from(a.display_name || a.username)[0]?.toUpperCase()
                      )}
                    </span>
                    <div className={s.details}>
                      <h3>{a.display_name || a.username}</h3>
                      <span className={s.note}>
                        @{a.username}
                        {a.id === actor.id && t(" · Вы", " · You")}
                      </span>
                      <StatusLabel
                        tone={a.status === "active" ? "ok" : a.status === "invited" ? "warn" : "idle"}
                      >
                        {stateLabel(a.status)}
                      </StatusLabel>
                    </div>
                  </div>
                  <div className={s.details}>
                    <p className={s.note}>{t("Проекты", "Projects")}</p>
                    <div className={s.tags}>
                      {allProjects(a) ? (
                        <span data-project-scope="all">{t("Все проекты", "All projects")}</span>
                      ) : a.project_ids.length ? (
                        a.project_ids.map((id) => (
                          <span key={id} data-selected={id === project}>
                            {names.get(id) || id}
                          </span>
                        ))
                      ) : (
                        t("Без проекта", "Unassigned")
                      )}
                    </div>
                  </div>
                  <div className={s.details}>
                    <p className={s.note}>{t("Доступ", "Access")}</p>
                    <details>
                      <summary>
                        {a.is_bootstrap_superuser
                          ? t("Владелец панели", "Panel owner")
                          : accessText(a.permissions, t)}
                      </summary>
                      <div className={s.tags}>
                        {a.permissions.map((p) => (
                          <span key={p}>
                            {a.is_bootstrap_superuser && p === "*"
                              ? t("Все права панели", "All panel permissions")
                              : grantText(p, words)}
                            {grantText(p, words) !== p && <small>{p}</small>}
                          </span>
                        ))}
                      </div>
                    </details>
                    {a.auth_methods && typeof a.auth_methods.totp === "boolean" && (
                      <span className={s.method}>
                        <KeyRound size={14} aria-hidden />
                        {a.auth_methods.totp ? t("2FA включена", "2FA on") : t("2FA выключена", "2FA off")}
                      </span>
                    )}
                  </div>
                  {a.can_manage === false ? (
                    <div className={s.readonly}>
                      <span className={s.method}>
                        <LockKeyhole size={15} aria-hidden />
                        {t("Только просмотр", "Read only")}
                      </span>
                      <span className={s.note}>
                        {t("Изменения доступны владельцу панели.", "The panel owner can make changes.")}
                      </span>
                    </div>
                  ) : (
                    <div className={s.actions}>
                      <Button
                        variant="outline"
                        data-action="edit"
                        leftIcon={<Pencil size={15} />}
                        aria-label={t("Изменить ", "Edit ") + a.username}
                        disabled={locked}
                        onClick={() => begin({ kind: "edit", row: a })}
                      >
                        {t("Изменить", "Edit")}
                      </Button>
                      {!protectedAccess(a, data.actor) && (
                        <Button
                          variant="ghost"
                          data-action="delete"
                          aria-label={t("Удалить ", "Delete ") + a.username}
                          disabled={locked}
                          onClick={() => begin({ kind: "delete", row: a })}
                        >
                          <Trash2 size={17} aria-hidden />
                        </Button>
                      )}
                    </div>
                  )}
                </article>
              ))}
            </section>
          </>
        )}
      </div>
      {data && editor && (
        <AccountEditor
          {...editor}
          directory={data}
          project={project}
          projects={allowedProjects}
          busy={phase === "write"}
          reading={phase === "read"}
          stale={state !== "ready"}
          error={problem}
          reset={() => setProblem(undefined)}
          close={() => open(undefined)}
          refresh={refresh}
          save={(input) => controller.current?.save(input)}
        />
      )}
    </div>
  );
}
