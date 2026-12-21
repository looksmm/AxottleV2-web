import { APIError, WORKSPACE_KEY, request, type Account, type Project } from "./api";

type Operator = Account & { global_projects?: boolean };

function validAccount(me?: Operator): me is Operator {
  return typeof me?.id === "string" && !!me.id.trim() &&
    typeof me.username === "string" && !!me.username.trim() &&
    (me.display_name === undefined || typeof me.display_name === "string") &&
    (me.global_projects === undefined || typeof me.global_projects === "boolean") &&
    (me.project_ids === undefined || Array.isArray(me.project_ids) && me.project_ids.every((id) => typeof id === "string")) &&
    Array.isArray(me.permissions) && me.permissions.every((p) => typeof p === "string") &&
    (me.is_bootstrap_superuser === undefined || typeof me.is_bootstrap_superuser === "boolean") &&
    (me.status === undefined || me.status === "active");
}

// A malformed row is not evidence that the current project has disappeared.
function validProjects(rows?: Project[]): rows is Project[] {
  if (!Array.isArray(rows)) return false;
  const ids = new Set<string>();
  for (const p of rows) {
    if (typeof p?.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(p.id) || ids.has(p.id) ||
        typeof p.name !== "string" || !p.name.trim() ||
        [p.description, p.created_at, p.updated_at].some(
          (s) => s !== undefined && typeof s !== "string",
        ) ||
        (p.versioned !== undefined && typeof p.versioned !== "boolean") ||
        [p.node_count, p.agentless_count].some(
          (n) => n !== undefined && (!Number.isSafeInteger(n) || n < 0),
        )) return false;
    ids.add(p.id);
  }
  return true;
}

// project_ids contains direct assignments only. A global operator can have
// an empty array even when their project list is populated.
function assignments(me: Operator) {
  return me.is_bootstrap_superuser === false && me.global_projects === false && me.project_ids
    ? new Set(me.project_ids)
    : null;
}

function lostAccess(previous: Workspace, me?: Operator, projects?: Project[]) {
  const account = previous.me;
  if (!account) return false;
  if (me && (
    !validAccount(me) || me.id !== account.id ||
    account.permissions.some((p) => !me.permissions.includes(p)) ||
    account.is_bootstrap_superuser && !me.is_bootstrap_superuser ||
    account.global_projects && me.global_projects === false
  )) return true;
  const assigned = me && assignments(me);
  if (assigned && previous.projects.some((p) => !assigned.has(p.id))) return true;
  if (projects) {
    const allowed = new Set(projects.map((row) => row.id));
    return previous.projects.some((row) => !allowed.has(row.id));
  }
  return false;
}

const PENDING = WORKSPACE_KEY + ".pending";

// A dirty editor can veto navigation. The destination commits the choice
// only after checking the hash and the current project's membership.
export function openWorkspaceList(path: string, id: string) {
  const hash = "#workspace-" + crypto.getRandomValues(new Uint32Array(4)).join("-");
  try {
    sessionStorage.setItem(PENDING, JSON.stringify({ hash, id }));
  } catch {
    return false;
  }
  window.location.replace(path + hash);
  return true;
}

function takePending() {
  let id = "";
  try {
    const raw = sessionStorage.getItem(PENDING);
    if (!raw) return "";
    sessionStorage.removeItem(PENDING);
    const pending = JSON.parse(raw);
    if (location.hash.startsWith("#workspace-") && pending?.hash === location.hash) {
      history.replaceState(history.state, "", location.pathname + location.search);
      if (typeof pending.id === "string") id = pending.id;
    }
  } catch { /* Stale tab data does not invalidate the project list. */ }
  return id;
}

export function savedWorkspace() {
  const pending = takePending();
  if (pending) return pending;
  try {
    const id = sessionStorage.getItem(WORKSPACE_KEY);
    if (id) return id;
  } catch {}
  try {
    return localStorage.getItem(WORKSPACE_KEY) || "";
  } catch {
    return "";
  }
}

// The API client and editors also read the tab's project ID directly.
// Never publish a different ID in React if the tab could not persist it.
export function rememberWorkspace(id: string) {
  try {
    if (sessionStorage.getItem(WORKSPACE_KEY) !== id) {
      if (id) sessionStorage.setItem(WORKSPACE_KEY, id);
      else sessionStorage.removeItem(WORKSPACE_KEY);
    }
  } catch {
    return false;
  }
  try {
    if (id) localStorage.setItem(WORKSPACE_KEY, id);
    else localStorage.removeItem(WORKSPACE_KEY);
  } catch { /* The preference across tabs is optional. */ }
  return true;
}

export function workspaceListPath(path: string) {
  const detail = path.match(/^\/new\/(nodes|connection-units|node-groups)\/([^/]+)\/?$/);
  if (!detail || (detail[1] === "connection-units" && detail[2] === "verification")) return "";
  return "/new/" + detail[1];
}

export function clearProjectSelection() {
  const url = new URL(location.href);
  const path = url.pathname.replace(/\/$/, "");
  if (path === "/new/haproxy") url.searchParams.delete("resource");
  if (path === "/new/connection-units") url.searchParams.delete("show");
  if (path === "/new/franchises") {
    url.searchParams.delete("franchise");
    url.searchParams.delete("section");
  }
  if (location.href !== url.href) history.replaceState(history.state, "", url);
}

type Issue = "unavailable" | "access" | "storage" | "timeout" | "invalid" | "";
type Workspace = {
  me: Operator | null;
  projects: Project[];
  id: string;
  ready: boolean;
  error: Issue;
  notice: "changed" | "storage" | "missing" | "";
};
const initial: Workspace = { me: null, projects: [], id: "", ready: false, error: "", notice: "" };

export class WorkspaceStore {
  private state = initial;
  private active?: AbortController;
  private listeners = new Set<() => void>();

  constructor(private clearCache: () => void) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1 && !this.state.ready) void this.refresh().catch(() => {});
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.active?.abort();
        this.active = undefined;
      }
    };
  };

  private update(patch: Partial<Workspace>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((f) => f());
  }

  choose = (id: string) => {
    if (!this.listeners.size || !this.state.projects.some((p) => p.id === id)) {
      if (this.listeners.size) this.update({ notice: "missing" });
      return false;
    }
    if (this.state.id === id) return true;
    const list = workspaceListPath(location.pathname);
    if (list) {
      if (openWorkspaceList(list, id)) return true;
    } else if (rememberWorkspace(id)) {
      clearProjectSelection();
      this.update({ id, notice: "" });
      return true;
    }
    this.update({ notice: "storage" });
    return false;
  };

  refresh = async () => {
    if (!this.listeners.size) throw Error("workspace_closed");
    this.active?.abort();
    const ctrl = new AbortController();
    this.active = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 15000);
    let issue: Issue = "unavailable";
    try {
      // An explicit refresh rechecks permissions as well as membership.
      // Let a denial on either endpoint win over a temporary failure on the other.
      const read = async <T>(path: string) => {
        try {
          return await request<T>(path, { project: "", signal: ctrl.signal });
        } catch (e) {
          if (e instanceof APIError && [401, 403].includes(e.status)) throw e;
          return undefined;
        }
      };
      const previous = this.state.me;
      const account = read<Operator>("auth/me");
      const list = () => read<{ projects: Project[] }>("projects");
      const [me, result] = await Promise.all([
        account,
        previous ? list() : account.then((value) =>
          !ctrl.signal.aborted && validAccount(value) ? list() : undefined),
      ]);
      const rows = result?.projects;
      const verified = validProjects(rows);
      if (!validAccount(me) || !verified || ctrl.signal.aborted) {
        if (lostAccess(this.state, me, verified ? rows : undefined)) issue = "access";
        else if (ctrl.signal.aborted) issue = "timeout";
        else if (me !== undefined && !validAccount(me) || result !== undefined && !verified)
          issue = "invalid";
        throw Error();
      }
      if (previous && previous.id !== me.id) {
        issue = "access";
        throw Error();
      }
      const allowed = assignments(me);
      const projects = (allowed ? rows.filter((p) => allowed.has(p.id)) : rows)
        .map((p) => p.description === undefined ? { ...p, description: "" } : p);
      // Read the latest choice after the GET. A user may have switched
      // projects while it was pending.
      const current = this.state.id || (!this.state.ready ? savedWorkspace() : "");
      const id = projects.find((p) => p.id === current)?.id ?? projects[0]?.id ?? "";
      const changed = !!current && current !== id;
      if (previous) this.clearCache();
      if (changed) {
        const list = workspaceListPath(location.pathname);
        if (list) {
          this.update({ ...initial });
          window.location.replace(list);
          return;
        }
        clearProjectSelection();
      }
      if (!rememberWorkspace(id)) {
        issue = "storage";
        throw Error();
      }
      this.update({ me, projects, id, ready: true, error: "", notice: changed ? "changed" : "" });
    } catch (e) {
      if (this.active !== ctrl) throw Error("workspace_superseded");
      if (e instanceof APIError && [401, 403].includes(e.status)) {
        issue = "access";
        ctrl.abort();
      }
      // Keep open forms mounted across temporary refresh errors. An expired
      // session or inconsistent tab storage must stop all scoped requests.
      if (!this.state.ready || !this.state.me || issue === "access" || issue === "storage") {
        this.clearCache();
        this.update({ ...initial, ready: true, error: issue });
      }
      throw Error("workspace_" + issue);
    } finally {
      clearTimeout(timeout);
      if (this.active === ctrl) this.active = undefined;
    }
  };
}
