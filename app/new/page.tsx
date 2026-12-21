"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity, ArrowUpRight, Cable, ChevronDown, CircleAlert, CircleCheck, CircleDashed, FolderOpen,
  KeyRound, ListChecks, Network, Plus, RefreshCw, Server, ShieldCheck, Store, UsersRound,
} from "lucide-react";
import { Button } from "@/components/new/button";
import { Facts, SectionIntro } from "@/components/new/section-intro";
import { request, type Project } from "@/lib/api";
import { usePresentation } from "@/lib/presentation";
import { useSession, useText } from "@/lib/state";
import {
  checklistClient, overviewAccess, projectNodeCount, type Access, type Checklist, type Step,
} from "./overview";
import s from "./overview.module.css";

function ProjectLink({ create = false }: { create?: boolean }) {
  const t = useText();
  const Icon = create ? Plus : FolderOpen;
  return <Link className={s.link} href="/new/projects" prefetch={false} data-overview-action={create ? "create" : "projects"}>
    <Icon aria-hidden size={16} />
    {create ? t("Создать проект", "Create a project") : t("Все проекты", "All projects")}
    <ArrowUpRight aria-hidden size={15} />
  </Link>;
}

function ProjectHeader({ project, access, status }: { project: Project; access: Access; status: Checklist }) {
  const { projects } = useSession();
  const { name } = usePresentation();
  const t = useText();
  const description = project.description?.trim();
  const count = status.status === "ready" ? status.count :
    status.status === "disabled" ? projectNodeCount(project, access) : null;
  const items: [string, React.ReactNode][] = [
    [t("Доступно проектов", "Available projects"), <span key="projects" className={s.projects}>
      {projects.length}<ProjectLink />
    </span>],
  ];
  if (access.count) items.push([t("Нод в проекте", "Nodes in project"),
    <span key="nodes" data-overview-node-count="">{count ?? "—"}</span>]);
  if (Number.isFinite(Date.parse(project.created_at))) {
    items.push([t("Проект создан", "Project created"), <time key="created" dateTime={project.created_at}>
      {new Date(project.created_at).toLocaleDateString(t("ru-RU", "en-GB"), { dateStyle: "medium" })}
    </time>]);
  }
  return <SectionIntro art="home" context={name} title={project.name} footer={<Facts items={items} />}
    description={!description ? t("Обзор проекта", "Project overview") : description.length <= 180
      ? description : <details className={s.description}>
        <summary>{t("Описание проекта", "Project description")}</summary><p>{description}</p>
      </details>} />;
}

function Account({ access, status }: { access: Access; status?: Checklist }) {
  const { me } = useSession();
  const t = useText();
  const totp = status?.status === "ready" ? status.totp : undefined;
  const canManageTeam = access.accounts && (status ? status.status !== "denied" : me?.is_bootstrap_superuser === true);
  return <section className={s.card} data-overview-account="">
    <div className={s.title}><KeyRound size={19} aria-hidden /><h2>{t("Мой аккаунт", "My account")}</h2></div>
    <div className={s.identity}>
      <strong>{me?.display_name || me?.username}</strong>
      {me?.display_name && me.username !== me.display_name && <span>{me.username}</span>}
    </div>
    {totp !== undefined && <div className={s.line} data-overview-step="totp" data-done={totp}>
      <span>{t("Двухфакторная защита", "Two-factor protection")}</span>
      <span className={s.badge}>{totp ? t("Включена", "On") : t("Выключена", "Off")}</span>
    </div>}
    <Link href="/new/profile" prefetch={false} data-overview-action="profile" className={s.link}>
      {t("Пароль и вход", "Password and sign-in")}<ArrowUpRight size={16} aria-hidden />
    </Link>
    {canManageTeam && <div className={s.team}>
      <div className={s.title}><UsersRound size={18} aria-hidden /><h3>{t("Доступ команды", "Team access")}</h3></div>
      <Link href="/new/accounts" prefetch={false} data-overview-action="accounts" className={s.link}>
        {t("Управлять пользователями", "Manage users")}<ArrowUpRight size={16} aria-hidden />
      </Link>
    </div>}
  </section>;
}

function Shortcuts({ access }: { access: Access }) {
  const t = useText();
  const links = [
    { id: "nodes", name: t("Ноды", "Nodes"), href: "/new/nodes", icon: Server },
    { id: "connections", name: "Remnawave", href: "/new/connections", icon: Cable },
    { id: "flows", name: t("Конфиги", "Configs"), href: "/new/connection-units", icon: Network },
    { id: "availability", name: t("Доступность", "Availability"), href: "/new/health", icon: Activity },
    { id: "security", name: t("Безопасность", "Security"), href: "/new/security", icon: ShieldCheck },
    { id: "franchises", name: t("Франшизы", "Franchises"), href: "/new/franchises", icon: Store },
  ] as const;
  const visible = links.filter(link => access[link.id]);
  if (!visible.length) return null;
  return <nav className={s.shortcuts} aria-label={t("Быстрый доступ", "Quick access")}>
    {visible.map(({ id, name, href, icon: Icon }) =>
      <Link key={id} href={href} prefetch={false} data-overview-action={id}>
        <Icon size={18} aria-hidden /><span>{name}</span><ArrowUpRight size={15} aria-hidden />
      </Link>)}
  </nav>;
}

function SetupStep({ step }: { step: Step }) {
  const t = useText();
  const { done, id } = step;
  const rows = {
    connections: {
      title: t("Подключение Remnawave", "Remnawave connection"),
      hint: done
        ? t("Соединение подтверждено проверкой или синхронизацией.", "Connection verified by a test or sync.")
        : t("Нужно подключение с выполненной проверкой или синхронизацией.", "A tested or synced Remnawave connection is required."),
    },
    nodes: {
      title: t("Связь с агентом", "Agent connection"),
      hint: done === null
        ? t("Все ноды работают без агента по выбору владельца. Этот шаг не входит в прогресс.",
            "The owner chose to run all nodes without agents. This step is excluded from progress.")
        : done
        ? t("При проверке хотя бы один агент ноды был на связи.", "At least one node agent was online at the last check.")
        : t("Нет свежего сигнала от агента. Для нод в режиме «Без агента» этот шаг не нужен.",
            "No recent agent heartbeat. Agentless nodes do not require this step."),
    },
    flows: {
      title: t("Активная конфигурация", "Active configuration"),
      hint: done
        ? t("В проекте есть конфиг с активной версией.", "At least one configuration has an active version.")
        : t("В разделе «Конфиги» пока нет активной версии Flow.", "There is no active Flow version in Configs yet."),
    },
  };
  const Icon = done ? CircleCheck : CircleDashed;
  return <li className={s.step} data-overview-step={id} data-done={done ?? undefined} data-exempt={done === null || undefined}>
    <Icon className={s.icon} aria-hidden size={19} />
    <div className={s.copy}>
      <div className={s.line}>
        <h3>{rows[id].title}</h3>
        <span className={s.badge}>{done === null ? t("Не требуется", "Not required")
          : done ? t("Готово", "Done") : t("Не подтверждено", "Unconfirmed")}</span>
      </div>
      <p>{rows[id].hint}</p>
    </div>
  </li>;
}

function ProjectSetup({ status, reload }: { status: Checklist; reload: () => void }) {
  const t = useText();
  const [expanded, setExpanded] = useState(true);
  if (status.status === "disabled") return null;
  const retry = status.status === "error" || status.status === "denied";
  const title = t("Настройка проекта", "Project setup");
  return <section className={s.card} data-overview-checklist={status.status} aria-label={title}>
    {status.status === "ready" ? <>
      {status.steps.length ? <details data-engine-screen="checklist" open={expanded}
        onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary className={s.summary}>
          <span className={s.title}>
            <ListChecks size={20} aria-hidden />
            <strong>{title}</strong>
            <ChevronDown size={18} aria-hidden />
          </span>
          {status.total > 0 && <span className={s.progress}>
            <progress aria-label={t("Выполнено шагов проекта", "Completed project steps")}
              data-overview-progress="" max={status.total} value={status.completed} />
            <span>{status.completed} {t("из", "of")} {status.total}</span>
          </span>}
        </summary>
        <ol className={s.steps}>{status.steps.map(step => <SetupStep key={step.id} step={step} />)}</ol>
      </details> : <div className={s.copy}>
        <h2>{title}</h2>
        <p>{t("Для вашей роли нет доступных шагов проекта.", "No project steps are available for your role.")}</p>
      </div>}
      <div className={s.line}>
        <p role="status">{status.refreshing ? t("Проверяем…", "Checking…") :
          <>{t("Проверено", "Checked")} <time dateTime={new Date(status.at).toISOString()}>
            {new Date(status.at).toLocaleString(t("ru-RU", "en-GB"), { dateStyle: "short", timeStyle: "short" })}
          </time></>}</p>
        <Button type="button" variant="outline" loading={status.refreshing} onClick={reload}
          leftIcon={<RefreshCw size={15} aria-hidden />}>{t("Проверить заново", "Check again")}</Button>
      </div>
    </> : retry ? <div className={s.warning} role="alert">
      <CircleAlert aria-hidden size={19} />
      <p>{status.status === "denied" ? t("Нет доступа к проекту. Проверьте назначенные права.",
        "Project access denied. Check your permissions.") :
        t("Не удалось прочитать шаги настройки проекта.", "Could not read the project setup steps.")}</p>
      <Button type="button" variant="outline" loading={status.status === "denied" && status.refreshing}
        onClick={reload}>{t("Повторить", "Retry")}</Button>
    </div> : <p role="status">{t("Проверяем настройку проекта…", "Checking project setup…")}</p>}
  </section>;
}

function Dashboard({ project, access }: { project: Project; access: Access }) {
  const t = useText();
  const presentation = usePresentation();
  const client = useRef<ReturnType<typeof checklistClient> | null>(null);
  const [status, set] = useState<Checklist>({ status: access.workspace ? "loading" : "disabled" });
  useEffect(() => {
    if (!access.workspace) return;
    const current = checklistClient(project, access, request, set);
    client.current = current;
    void current.load();
    return () => {
      current.dispose();
      client.current = null;
    };
  }, [project, access]);
  const denied = status.status === "denied";
  const retry = () => { void client.current?.load(); };
  return <div className={s.root} data-overview="selected" data-project-id={project.id}>
    {denied ? <SectionIntro art="home" title={t("Проект недоступен", "Project unavailable")} actions={<ProjectLink />} />
      : <ProjectHeader project={project} access={access} status={status} />}
    {!denied && <Shortcuts access={access} />}
    {presentation.state === "error" && <div className={s.warning} role="alert">
      <CircleAlert aria-hidden size={18} />
      <p>{t("Не удалось загрузить список разделов панели.", "Could not load available panel sections.")}</p>
      <Button type="button" variant="outline" onClick={() => void presentation.refresh().catch(() => {})}>
        {t("Повторить", "Retry")}
      </Button>
    </div>}
    <div className={s.columns} data-overview-layout={status.status}>
      <ProjectSetup status={status} reload={retry} />
      <Account access={access} status={status} />
    </div>
  </div>;
}

export default function Overview() {
  const { project, projects, me, scope, can } = useSession();
  const t = useText();
  const presentation = usePresentation();
  const { workspace_tools, node_agents, state } = presentation;
  const access = useMemo(() => overviewAccess(can, { state, workspace_tools, node_agents }),
    [can, state, workspace_tools, node_agents]);
  const selected = project?.id && projects.find(row => row.id === project.id);
  if (!selected) {
    const empty = !projects.length;
    const create = empty && me?.is_bootstrap_superuser === true;
    return <div className={s.root} data-overview={empty ? "empty" : "missing"}>
      <SectionIntro art="home" context={presentation.name}
        title={empty ? t("Нет доступных проектов", "No projects available") : t("Выберите проект", "Select a project")}
        description={create ? t("Создайте первый проект, чтобы подключить ноды и настроить доступ команды.",
          "Create your first project to connect nodes and grant team access.")
          : empty ? t("Попросите владельца панели предоставить вам доступ к проекту.",
            "Ask the panel owner to grant you access to a project.")
          : t("Откройте список проектов и выберите доступный.", "Open the project list and select an available project.")}
        actions={<ProjectLink create={create} />} />
      <Account access={access} />
    </div>;
  }
  const key = JSON.stringify([scope, me?.id, selected.id, access, selected.versioned, selected.node_count, selected.agentless_count]);
  return <Dashboard key={key} project={selected} access={access} />;
}
