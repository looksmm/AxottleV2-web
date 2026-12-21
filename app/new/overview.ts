import { operationsAccess } from "@/components/new/operations/access.cjs";
import type { Project } from "@/lib/api";

type Features = { state: "loading" | "ready" | "error"; workspace_tools?: string; node_agents?: string };
type Can = (permission: string) => boolean;
export function overviewAccess(can: Can, features: Features) {
  const workspace = features.state === "ready" && features.workspace_tools === "enabled";
  const ops = operationsAccess(can);
  const count = can("nodes.view");
  return {
    workspace, count,
    nodes: count && (workspace || features.state === "ready" && features.node_agents === "enabled"),
    connections: workspace && can("remnawave.view"),
    flows: workspace && can("connection_units.view"),
    franchises: ["settings.manage", "nodes.operate", "subscribers.manage", "remnawave.manage"].every(key => can(key)),
    availability: workspace && ops.monitoring,
    security: workspace && ops.security,
    accounts: can("accounts.manage"),
  };
}
export type Access = ReturnType<typeof overviewAccess>;

export function projectNodeCount(project: Project, access: Access) {
  if (!access.count) return null;
  const count = project.node_count;
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null;
}

const projectSteps = ["connections", "nodes", "flows"] as const;
type ProjectStep = typeof projectSteps[number];
export type Step = { id: ProjectStep; done: boolean | null };
const record = (data: unknown): data is Record<string, unknown> =>
  !!data && typeof data === "object" && !Array.isArray(data);

// The server omits checks outside the operator's grants. Missing checks
// do not count as completed. TOTP describes this account, not the project.
export function readChecklist(raw: unknown, project: Project, access: Access) {
  if (!record(raw) || !Array.isArray(raw.steps) || !raw.steps.length ||
      (raw.project_id !== undefined && raw.project_id !== project.id)) return null;
  const flags = new Map<string, boolean>();
  for (const step of raw.steps) {
    if (!record(step) || typeof step.id !== "string" || typeof step.done !== "boolean" ||
        flags.has(step.id) || ![...projectSteps, "totp"].includes(step.id)) return null;
    flags.set(step.id, step.done);
  }
  const steps: Step[] = [];
  const count = projectNodeCount(project, access);
  const allAgentless = count !== null && count > 0 && project.agentless_count === count;
  for (const id of projectSteps) {
    const done = flags.get(id);
    if (access[id] && done !== undefined) steps.push({ id, done: id === "nodes" && allAgentless ? null : done });
  }
  const applicable = steps.filter(step => step.done !== null);
  return { steps, completed: applicable.filter(step => step.done).length, total: applicable.length, totp: flags.get("totp") };
}

export type Checklist =
  | { status: "loading" | "disabled" | "error" }
  | { status: "denied"; refreshing: boolean }
  | ({ status: "ready"; refreshing: boolean; at: number; count: number | null } & NonNullable<ReturnType<typeof readChecklist>>);
type Request = (path: string, options: { project: string; signal: AbortSignal }) => Promise<unknown>;
const revoked = (e: unknown) => record(e) && (e.status === 401 || e.status === 403 || e.status === 404);

// A transient failure in one request must never mask a loss of access in the other.
async function read<T>(operation: Promise<T>) {
  try { return await operation; }
  catch (e) {
    if (revoked(e)) throw e;
    return null;
  }
}

// Changing the management mode of a node does not replace the session's project
// list. Read current counts together with the checklist on supported servers.
async function inventory(project: Project, access: Access, request: Request, signal: AbortSignal) {
  if (!project.versioned || !access.count) return project;
  const raw = await request("projects/" + encodeURIComponent(project.id), { project: project.id, signal });
  if (!record(raw) || raw.id !== project.id || raw.versioned !== true) return null;
  const { node_count: count, agentless_count: withoutAgent } = raw;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
      (withoutAgent !== undefined && (typeof withoutAgent !== "number" ||
        !Number.isSafeInteger(withoutAgent) || withoutAgent < 0 || withoutAgent > count))) return null;
  return { ...project, node_count: count, agentless_count: withoutAgent };
}

export function checklistClient(project: Project, access: Access, request: Request, publish: (view: Checklist) => void) {
  let active: AbortController | undefined;
  let closed = false;
  let view: Checklist = { status: "loading" };
  function update(next: Checklist) {
    if (!closed) publish(view = next);
  }
  async function load() {
    if (closed || active || !project.id || !access.workspace) return;
    const controller = new AbortController();
    active = controller;
    const denied = view.status === "denied";
    const failure: Checklist = denied ? { status: "denied", refreshing: false } : { status: "error" };
    const timer = setTimeout(() => {
      if (active !== controller) return;
      active = undefined;
      controller.abort();
      update(failure);
    }, 15000);
    controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    update(view.status === "ready" || view.status === "denied" ? { ...view, refreshing: true } : { status: "loading" });
    try {
      const [raw, current] = await Promise.all([
        read(request("workspace/checklist", { project: project.id, signal: controller.signal })),
        read(inventory(project, access, request, controller.signal)),
      ]);
      if (closed || active !== controller) return;
      const data = current && readChecklist(raw, current, access);
      update(current && data ? { status: "ready", ...data, count: projectNodeCount(current, access),
        refreshing: false, at: Date.now() } : failure);
    } catch (e) {
      if (closed || active !== controller) return;
      controller.abort();
      update(revoked(e) ? { status: "denied", refreshing: false } : failure);
    } finally {
      clearTimeout(timer);
      if (active === controller) active = undefined;
    }
  }
  return { load, dispose() { closed = true; active?.abort(); } };
}
