import {
  confirmed,
  Denied,
  mutation,
  readDirectory,
  sameActor,
  type Actor,
  type Call,
  type Directory,
  type Draft,
  type Intent,
  type Issue,
} from "./model";

export type Submission = {
  actor: Actor;
  intent: Intent;
  draft: Draft;
  password: string;
  confirmation: string;
};
export type Phase = "idle" | "read" | "write";
export type Problem = Issue | "duplicate" | "protected" | "invalid";
export type Notice = "saved" | "deleted" | "uncertain" | "unavailable" | "accessChanged";
type Events = {
  activity: (phase: Phase) => void;
  loaded: (data: Directory) => void;
  failed: (state: "denied" | "stale") => void;
  problem: (error: Problem) => void;
  finish: (notice: Notice) => void;
  restricted?: (ids: string[]) => void;
};
const statusOf = (e: unknown) => (e as { status?: number })?.status;

// Refresh target and operator grants before each write. On current servers
// PATCH also checks the editor's original revision inside the transaction.
export function directoryController(call: Call, actor: Actor, project: string, events: Events) {
  let closed = false,
    running = false;
  let active: AbortController | undefined;
  async function bounded<T>(run: (signal: AbortSignal) => Promise<T>) {
    const controller = new AbortController();
    active = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      return await run(controller.signal);
    } finally {
      clearTimeout(timer);
      controller.abort();
      active = undefined;
    }
  }
  async function fetchDirectory() {
    try {
      const current = await bounded((signal) =>
        readDirectory(call, actor, project, signal, events.restricted),
      );
      if (!closed) {
        events.loaded(current);
        return current;
      }
    } catch (e) {
      if (!closed)
        events.failed(e instanceof Denied || [401, 403].includes(statusOf(e) || 0) ? "denied" : "stale");
    }
  }
  async function run(submission?: Submission) {
    if (closed || running) return;
    running = true;
    events.activity(submission ? "write" : "read");
    try {
      const current = await fetchDirectory();
      if (!current || closed || !submission) return;
      const { intent, draft, password, confirmation } = submission;
      if (!sameActor(current.actor, submission.actor)) return events.finish("accessChanged");
      if (intent.row && current.accounts.find((row) => row.id === intent.row?.id)?.can_manage === false)
        return events.finish("unavailable");
      const action = mutation(intent, draft, current, project, password, confirmation);
      if (typeof action === "string") return events.problem(action);
      try {
        const response = await bounded((signal) =>
          call(action.path, {
            signal,
            project: actor.is_bootstrap_superuser ? "" : project,
            method: action.method,
            body: action.body,
          }),
        );
        if (closed) return;
        events.finish(
          !confirmed(action, intent, draft, response)
            ? "uncertain"
            : intent.kind === "delete"
              ? "deleted"
              : "saved",
        );
      } catch (e) {
        if (closed) return;
        const status = statusOf(e);
        if (status === 401 || status === 403) return events.failed("denied");
        if (
          status === 409 &&
          action.method !== "POST" &&
          (e as { code?: string })?.code === "account_changed"
        ) {
          events.problem("changed");
          await fetchDirectory();
          return;
        }
        if (status === 409) return events.problem(intent.kind === "create" ? "duplicate" : "protected");
        if (status === 400) return events.problem("invalid");
        // Errors after a commit cannot be distinguished from a failed write.
        // Never repeat one automatically. Fetch the authoritative list instead.
        events.finish(status === 404 ? "unavailable" : "uncertain");
      }
      if (!closed) await fetchDirectory();
    } finally {
      running = false;
      if (!closed) events.activity("idle");
    }
  }
  return {
    refresh: () => run(),
    save: (submission: Submission) => run(submission),
    close() {
      closed = true;
      active?.abort();
    },
  };
}
