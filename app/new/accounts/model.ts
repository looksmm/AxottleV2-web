import type { Account, PermissionGroup, Project } from "@/lib/api";

export type Actor = Pick<Account, "id" | "permissions" | "is_bootstrap_superuser">;
export type Row = Actor &
  Pick<Account, "username" | "display_name" | "status" | "auth_methods"> & {
    project_ids: string[];
    global_projects?: boolean;
    can_manage?: boolean;
    revision?: string;
  };
export type Draft = Pick<Row, "display_name" | "username" | "status" | "permissions" | "project_ids">;
export type Directory = { actor: Actor; accounts: Row[]; groups: PermissionGroup[] };
export type Intent = { kind: "create"; row?: undefined } | { kind: "edit" | "delete"; row: Row };
export type Mutation = {
  method: "PATCH" | "POST" | "DELETE";
  path: string;
  body?: Partial<Draft> & { password?: string; revision?: string };
};
export type Call = (
  path: string,
  options: {
    project: string;
    method?: string;
    body?: unknown;
    signal: AbortSignal;
  },
) => Promise<unknown>;
export const statuses = ["active", "invited", "disabled"] as const;
const present = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const list = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every(present) && new Set(v).size === v.length;
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v) => b.includes(v));
const account = (v: unknown): v is Row => {
  const a = v as Row;
  return (
    present(a?.id) &&
    present(a.username) &&
    typeof a.display_name === "string" &&
    typeof a.is_bootstrap_superuser === "boolean" &&
    list(a.permissions) &&
    list(a.project_ids) &&
    (a.revision === undefined || present(a.revision)) &&
    (a.can_manage === undefined || typeof a.can_manage === "boolean") &&
    (a.global_projects === undefined || typeof a.global_projects === "boolean") &&
    statuses.some((s) => s === a.status)
  );
};
export const protectedAccess = (a: Row, actor: Actor) => a.is_bootstrap_superuser || actor.id === a.id;
export const sameActor = (a: Actor, b: Actor) =>
  a.id === b.id &&
  a.is_bootstrap_superuser === b.is_bootstrap_superuser &&
  same(a.permissions, b.permissions);
export const allProjects = (row: Row) => row.is_bootstrap_superuser || row.global_projects === true;
const sameValues = (a: Row, b: Row) =>
  sameActor(a, b) &&
  a.status === b.status &&
  a.display_name === b.display_name &&
  a.username === b.username &&
  same(a.project_ids, b.project_ids) &&
  allProjects(a) === allProjects(b);
export const sameTarget = (a: Row, b?: Row) => !!b && sameValues(a, b) && a.revision === b.revision;

// Conflict recovery never transfers permissions, status or memberships to a newer record.
export function reopenDraft(previous: Row, current: Row, draft: Draft, copyName: boolean): Draft | null {
  if (
    previous.id !== current.id ||
    current.can_manage === false ||
    (previous.revision !== undefined && (!current.revision || previous.revision === current.revision)) ||
    sameTarget(previous, current)
  )
    return null;
  const next = initialDraft(current, "");
  if (copyName && previous.display_name !== draft.display_name) next.display_name = draft.display_name;
  return next;
}

// Mirrors auth.ProjectPermission. A wildcard covers specific project operations,
// not global settings or every new key in the permission registry.
const scoped = [
  "accounts.manage",
  "nodes.view",
  "nodes.create",
  "nodes.edit",
  "nodes.delete",
  "nodes.operate",
  "connection_units.view",
  "connection_units.create",
  "connection_units.edit",
  "connection_units.delete",
  "connection_units.apply",
  "remnawave.view",
  "remnawave.manage",
  "subscribers.view",
  "subscribers.manage",
  "subscriber_groups.view",
  "subscriber_groups.manage",
];
export const projectGrant = (key: string) => scoped.includes(key);
const has = (a: Actor, key: string) =>
  a.permissions.includes("global.admin") ||
  a.permissions.includes(key) ||
  (a.permissions.includes("*") && (a.is_bootstrap_superuser || projectGrant(key)));
export function canGive(a: Actor, permission: string) {
  if (a.is_bootstrap_superuser) return true;
  if (permission === "global.admin") return false;
  return permission === "*" ? scoped.every((p) => has(a, p)) : has(a, permission);
}
export function toggle(values: string[], key: string) {
  return values.includes(key) ? values.filter((v) => v !== key) : [...values, key];
}
export function togglePermission(values: string[], key: string) {
  if (key === "global.admin") return values.includes(key) ? [] : [key];
  if (values.includes("global.admin")) return values;
  if (key === "*" && !values.includes(key)) return [...values.filter((k) => !projectGrant(k)), "*"];
  return toggle(values, key);
}

export class Denied extends Error {}
// A transient error on one endpoint must not mask a denial on another.
// Fail fast on revoked access even when a sibling request is stalled.
function readFailure(error: unknown) {
  const status = (error as { status?: number })?.status;
  if (error instanceof Denied || status === 401 || status === 403) throw new Denied();
  return undefined;
}

// No project header on the owner's list also includes unassigned accounts.
// A scoped manager may only operate inside the selected project.
export async function readDirectory(
  call: Call,
  actor: Actor,
  project: string,
  signal: AbortSignal,
  restricted?: (ids: string[]) => void,
): Promise<Directory> {
  const owner = actor.is_bootstrap_superuser;
  if (!owner && !project) throw new Denied();
  const options = { project: owner ? "" : project, signal };
  const read = (path: string) => Promise.resolve().then(() => call(path, options));
  const [accounts, registry, fresh] = await Promise.all([
    read("auth/accounts")
      .then((value) => {
        const rows = (value as { accounts: Row[] })?.accounts;
        if (Array.isArray(rows)) {
          const ids = rows.filter((r) => r?.can_manage === false && present(r.id)).map((r) => r.id);
          if (ids.length && !signal.aborted) restricted?.(ids);
        }
        if (
          !Array.isArray(rows) ||
          !rows.every(account) ||
          new Set(rows.map((r) => r.id)).size !== rows.length
        )
          throw new Error("invalid accounts");
        if (!owner && rows.some((r) => allProjects(r) || !same(r.project_ids, [project]))) throw new Denied();
        return rows;
      })
      .catch((error) => {
        // accountWorkspace deliberately hides a project after membership loss.
        if (!owner && error?.status === 404) throw new Denied();
        return readFailure(error);
      }),
    read("auth/permissions")
      .then((value) => {
        const data = value as {
          groups: PermissionGroup[];
          permissions?: string[];
          is_bootstrap_superuser?: boolean;
        };
        if (
          data?.permissions !== undefined &&
          (!list(data.permissions) || !has({ ...actor, permissions: data.permissions }, "accounts.manage"))
        )
          throw new Denied();
        if (data?.is_bootstrap_superuser !== undefined && data.is_bootstrap_superuser !== owner)
          throw new Denied();
        if (
          !Array.isArray(data?.groups) ||
          !data.groups.length ||
          data.groups.some((g) => !present(g?.key) || !list(g.permissions)) ||
          !list(data.groups.flatMap((g) => g.permissions))
        )
          throw new Error("invalid registry");
        return data;
      })
      .catch(readFailure),
    read("auth/me")
      .then((value) => {
        const me = value as Actor;
        if (
          !me ||
          me.id !== actor.id ||
          me.is_bootstrap_superuser !== owner ||
          !list(me.permissions) ||
          !has(me, "accounts.manage")
        )
          throw new Denied();
        return me;
      })
      .catch(readFailure),
  ]);
  if (!accounts || !registry || !fresh) throw new Error("account data unavailable");
  if (registry.permissions && !same(registry.permissions, fresh.permissions)) throw new Denied();
  return { accounts, groups: registry.groups, actor: fresh };
}

export function initialDraft(row: Row | undefined, project: string): Draft {
  return {
    username: row?.username || "",
    display_name: row?.display_name || "",
    status: row?.status || "active",
    permissions: row?.permissions || [],
    project_ids: row?.project_ids || (project ? [project] : []),
  };
}
export function validPassword(password: string) {
  const length = new TextEncoder().encode(password).length;
  return !!password.trim() && length >= 8 && length <= 72;
}
export function changes(a: Row, draft: Draft) {
  const patch: Partial<Draft> = {};
  if (a.display_name !== draft.display_name) patch.display_name = draft.display_name;
  if (a.status !== draft.status) patch.status = draft.status;
  if (!same(a.permissions, draft.permissions)) patch.permissions = draft.permissions;
  if (!same(a.project_ids, draft.project_ids)) patch.project_ids = draft.project_ids;
  return patch;
}

export type Issue =
  | "name"
  | "password"
  | "permission"
  | "project"
  | "changed"
  | "forbidden"
  | "noChange"
  | "confirm";
export function validate(intent: Intent, draft: Draft, directory: Directory, project: string): Issue | null {
  const { row } = intent;
  const { actor } = directory;
  const current = row && directory.accounts.find((v) => v.id === row.id);
  if (row?.can_manage === false || current?.can_manage === false) return "forbidden";
  if (row && !sameTarget(row, current)) return "changed";
  const protectedRow = row && protectedAccess(row, actor);
  if (intent.kind === "delete") return protectedRow ? "forbidden" : null;
  if (!present(draft.username)) return "name";
  const patch = row && changes(row, draft);
  if (patch && !Object.keys(patch).length) return "noChange";
  if (row && draft.username !== row.username) return "forbidden";
  if (protectedRow && (patch?.permissions || patch?.project_ids || patch?.status)) return "forbidden";
  if (row && allProjects(row) && patch?.project_ids) return "forbidden";
  if (!statuses.some((s) => s === draft.status)) return "forbidden";
  if (!row || patch?.permissions) {
    if (!list(draft.permissions) || !draft.permissions.length) return "permission";
    const known = new Set(["*", ...directory.groups.flatMap((g) => g.permissions)]);
    if (
      draft.permissions.some((p) => !known.has(p) || !canGive(actor, p)) ||
      (draft.permissions.includes("global.admin") && draft.permissions.length !== 1)
    )
      return "forbidden";
  }
  if (!row || patch?.project_ids) {
    if (!list(draft.project_ids) || (!row && !draft.project_ids.length)) return "project";
    if (!actor.is_bootstrap_superuser && !same(draft.project_ids, [project])) return "project";
  }
  return null;
}

export function mutation(
  intent: Intent,
  draft: Draft,
  directory: Directory,
  project: string,
  password: string,
  confirmation: string,
): Mutation | Issue {
  const issue = validate(intent, draft, directory, project);
  if (issue) return issue;
  if (intent.kind === "create") {
    if (!validPassword(password)) return "password";
    return {
      path: "auth/accounts",
      method: "POST",
      body: {
        username: draft.username.trim(),
        display_name: draft.display_name.trim(),
        password,
        permissions: draft.permissions,
        project_ids: draft.project_ids,
      },
    };
  }
  const path = "auth/accounts/" + encodeURIComponent(intent.row.id);
  if (intent.kind === "delete")
    return confirmation === intent.row.username ? { path, method: "DELETE" } : "confirm";
  const body: Mutation["body"] = changes(intent.row, draft);
  if (intent.row.revision !== undefined) body.revision = intent.row.revision;
  return { path, method: "PATCH", body };
}
export function confirmed(action: Mutation, intent: Intent, draft: Draft, result: unknown) {
  if (action.method === "DELETE") return (result as { status: string })?.status === "account deleted";
  if (!account(result)) return false;
  if (result.can_manage === false) return false;
  if (intent.row)
    return (
      sameValues({ ...intent.row, ...draft }, result) &&
      (intent.row.revision === undefined || (!!result.revision && result.revision !== intent.row.revision))
    );
  return (
    !allProjects(result) &&
    result.status === "active" &&
    result.username === draft.username.trim() &&
    result.display_name === (draft.display_name.trim() || draft.username.trim()) &&
    same(result.permissions, draft.permissions) &&
    same(result.project_ids, draft.project_ids)
  );
}

export function matching(
  rows: Row[],
  query: string,
  status: string,
  scope: string,
  projects: Project[],
  extra?: (row: Row) => string,
) {
  const words = query.toLowerCase().trim().split(/\s+/);
  const names = new Map(projects.map((p) => [p.id, p.name]));
  return rows.filter((a) => {
    if (status && status !== a.status) return false;
    if (scope === "unassigned" && (allProjects(a) || a.project_ids.length)) return false;
    if (scope.startsWith("id:") && !allProjects(a) && !a.project_ids.includes(scope.slice(3))) return false;
    if (!query.trim()) return true;
    const search = [
      a.username,
      a.display_name,
      ...a.permissions,
      ...a.project_ids.map((id) => names.get(id) || id),
      extra?.(a),
    ]
      .join(" ")
      .toLowerCase();
    return words.every((w) => search.includes(w));
  });
}
