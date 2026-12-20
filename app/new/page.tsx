"use client";
import { SectionIntro, Facts } from "@/components/new/section-intro";
import { ProjectChecklist } from "@/components/new/workspace/embedded";
import Link from "next/link";
import { usePresentation } from "@/lib/presentation";
import { ArrowUpRight, Server, Network, Store, UsersRound } from "lucide-react";
import { Card, CardHeader } from "@/components/new/card";
import { useSession, useText } from "@/lib/state";
export default function Overview() {
  const presentation = usePresentation();
  const { me, projects, project, can } = useSession(),
    text = useText();
  return (
    <>
      <SectionIntro
        art="home"
        className="mb-5"
        context={presentation.name}
        title={project?.name || text("Добро пожаловать", "Welcome")}
        description={
          project?.description ||
          (project
            ? text("Рабочее пространство проекта", "Project workspace")
            : text("Начните с создания проекта.", "Create your first project to get started."))
        }
        footer={
          <Facts
            items={[
              [
                text("Проекты", "Projects"),
                <Link key="p" href="/new/projects">
                  {text("Все", "All")} ({projects.length})
                </Link>,
              ],
              [
                text("Ваш аккаунт", "Your account"),
                <Link key="me" href="/new/profile">
                  {me?.display_name || me?.username}
                </Link>,
              ],
              [
                text("Защита аккаунта", "Account security"),
                <Link key="auth" href="/new/profile">
                  {text("Пароль и вход", "Password and sign-in")}
                </Link>,
              ],
            ]}
          />
        }
      />
      {project && (
        <nav aria-label={text("Быстрый доступ", "Quick access")} className="core-shortcuts">
          {can("nodes.view") &&
            (presentation.node_agents === "enabled" || presentation.workspace_tools === "enabled") && (
              <Link href="/new/nodes">
                <Server />
                {text("Ноды", "Nodes")}
                <ArrowUpRight />
              </Link>
            )}
          {can("connection_units.view") && presentation.workspace_tools === "enabled" && (
            <Link href="/new/connection-units">
              <Network />
              {text("Конфиги", "Configs")}
              <ArrowUpRight />
            </Link>
          )}
          {["settings.manage", "nodes.operate", "subscribers.manage", "remnawave.manage"].every((k) =>
            can(k),
          ) && (
            <Link href="/new/franchises">
              <Store />
              {text("Франшизы", "Franchises")}
              <ArrowUpRight />
            </Link>
          )}
        </nav>
      )}
      <ProjectChecklist />
      {can("accounts.manage") && (
        <Card className="mt-5">
          <CardHeader
            title={text("Доступ команды", "Team access")}
            action={<UsersRound size={20} />}
            description={text(
              "Добавляйте пользователей и назначайте им проекты и права.",
              "Add users and assign projects and permissions.",
            )}
          />
          <Link href="/new/accounts" className="text-sm text-[var(--axo-accent)]">
            {text("Управлять пользователями", "Manage users")}
          </Link>
        </Card>
      )}
    </>
  );
}
