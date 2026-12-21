import type { Project, request } from "@/lib/api";
import type { useSession } from "@/lib/state";

type Session = Pick<ReturnType<typeof useSession>, "me" | "can" | "projects" | "refresh" | "choose">;
type Draft = Pick<Project, "name" | "description">;
export type Form = {
  source: Project | null;
  draft: Draft;
  discard?: boolean;
  problem?: "invalid" | "rejected" | "conflict" | "unavailable";
  latest?: Project;
};
export type View = {
  phase: "idle" | "writing" | "reading" | "refreshing";
  form?: Form;
  notice?: "created" | "saved" | "denied" | "unconfirmed" | "missing";
  stale?: boolean;
};
export const initial: View = { phase: "idle" };

export function matching(projects: Project[], query: string, selected?: string) {
  const part = query.trim().toLowerCase();
  const matches = projects.filter(p =>
    !part || p.name.toLowerCase().includes(part) || (p.description || "").toLowerCase().includes(part));
  const index = matches.findIndex(p => p.id === selected);
  if (index > 0) matches.unshift(matches.splice(index, 1)[0]);
  return matches;
}
export function nodeCount(session: Session, project: Project) {
  const count = project.node_count;
  return session.can("nodes.view") && typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    ? count : undefined;
}
export function allowed(session: Session, source: Project | null) {
  return !!session.me && (source
    ? session.can("settings.manage") && session.projects.some(p => p.id === source.id)
    : session.me.is_bootstrap_superuser === true);
}
export function fields(form: Form) {
  const { source, draft } = form;
  const name = draft.name.trim(), description = draft.description.trim();
  const n = [...name].length, d = [...description].length;
  return {
    name, description, n, d,
    changed: name !== (source?.name.trim() || "") || description !== (source?.description?.trim() || ""),
    valid: n > 0 && n <= 120 && d <= 2000,
  };
}

function status(error: unknown) {
  return (error as { status?: number } | null)?.status;
}
function denied(code?: number) {
  return code === 401 || code === 403 || code === 404;
}
function confirmed(value: Project, source: Project | null) {
  return typeof value?.id === "string" && !!value.id.trim() && (!source || value.id === source.id)
    && typeof value.name === "string" && !!value.name.trim() && typeof value.description === "string"
    && typeof value.updated_at === "string" && !!value.updated_at.trim();
}

export function projectController(api: typeof request, session: () => Session, render: (view: View) => void) {
  let view = initial;
  let closed = false;
  let pending: AbortController | undefined;
  let selectCreated = "";

  function set(next: View) {
    if (closed) return;
    view = next;
    render(next);
  }
  async function call(source: Project | null, method: "POST" | "PATCH" | "GET", body?: unknown) {
    const abort = new AbortController();
    pending = abort;
    const timeout = setTimeout(() => abort.abort(), 15000);
    try {
      return await api<Project>(source ? "projects/" + encodeURIComponent(source.id) : "projects",
        { method, project: source?.id || "", signal: abort.signal, body });
    } finally {
      clearTimeout(timeout);
      pending = undefined;
    }
  }

  // Write completion is final. Retrying a failed refresh must only read the list.
  async function sync(notice?: View["notice"]) {
    if (closed) return;
    set({ phase: "refreshing", notice });
    try {
      await session().refresh();
      if (closed) return;
      if (selectCreated && !session().choose(selectCreated)) notice = "missing";
      selectCreated = "";
      set({ phase: "idle", notice });
    } catch (error) {
      const revoked = denied(status(error));
      if (revoked) selectCreated = "";
      set({ phase: "idle", stale: true, notice: revoked ? "denied" : notice });
    }
  }
  async function latest(form: Form) {
    const source = form.source;
    if (!source || closed) return;
    const reading: View = { phase: "reading", form: { ...form, problem: "conflict" } };
    set(reading);
    try {
      const value = await call(source, "GET");
      if (closed || view !== reading) return;
      if (!confirmed(value, source) || (source.versioned && !value.versioned)) throw new Error();
      set({ phase: "idle", form: { ...form, latest: value, problem: "conflict" } });
    } catch (error) {
      if (closed || view !== reading) return;
      if (denied(status(error))) return sync("denied");
      set({ phase: "idle", form: { ...form, problem: "unavailable" } });
    }
  }

  return {
    begin(source: Project | null) {
      if (view.phase !== "idle" || view.form || view.stale || !allowed(session(), source)) return;
      set({ phase: "idle", form: { source, draft: { name: source?.name || "", description: source?.description || "" } } });
    },
    change(key: keyof Draft, value: string) {
      const form = view.form;
      if (!form || view.phase !== "idle" || form.discard) return;
      const problem = form.problem === "rejected" ? undefined : form.problem;
      set({ ...view, form: { ...form, problem, draft: { ...form.draft, [key]: value } } });
    },
    cancel() {
      const form = view.form;
      if (!form || view.phase !== "idle") return;
      set(fields(form).changed ? { ...view, form: { ...form, discard: !form.discard } } : initial);
    },
    discard() {
      if (view.phase === "idle" && view.form?.discard) set(initial);
    },
    async save() {
      const form = view.form;
      if (closed || view.phase !== "idle" || !form || form.discard ||
        form.problem === "conflict" || form.problem === "unavailable") return;
      const { source } = form;
      if (!allowed(session(), source)) return sync("denied");
      const { valid, name, description, changed } = fields(form);
      if (!valid) return set({ phase: "idle", form: { ...form, problem: "invalid" } });
      if (!changed) return;
      if (source?.versioned && !source.updated_at?.trim()) return latest(form);
      const version = source?.versioned === true ? { expected_updated_at: source.updated_at } : {};
      const writing: View = { phase: "writing", form: { ...form, problem: undefined } };
      set(writing);
      try {
        const value = await call(source, source ? "PATCH" : "POST", { name, description, ...version });
        if (closed || view !== writing) return;
        if (!confirmed(value, source) || value.name !== name || value.description !== description)
          return sync("unconfirmed");
        if (!source) selectCreated = value.id;
      } catch (error) {
        const code = status(error);
        if (closed || view !== writing) return;
        if (denied(code)) return sync("denied");
        if (code === 409 && source) return latest(form);
        if (code && code >= 400 && code < 500 && code !== 408)
          return set({ phase: "idle", form: { ...form, problem: "rejected" } });
        return sync("unconfirmed");
      }
      return sync(source ? "saved" : "created");
    },
    retryRead() {
      if (view.phase === "idle" && view.form?.problem === "unavailable") return latest(view.form);
    },
    rebase() {
      const form = view.form;
      if (view.phase !== "idle" || !form?.source || !form.latest || form.discard) return;
      const { source, draft, latest } = form;
      // Preserve the draft only where the operator made a change.
      set({ phase: "idle", form: { source: latest, draft: {
        name: draft.name.trim() === source.name.trim() ? latest.name : draft.name,
        description: draft.description.trim() === (source.description?.trim() || "") ? latest.description : draft.description,
      } } });
    },
    refresh() {
      if (view.phase === "idle" && !view.form) return sync(view.stale ? view.notice : undefined);
    },
    revoked() {
      if (view.form && !allowed(session(), view.form.source)) {
        pending?.abort();
        set({ phase: "idle", notice: "denied" });
      }
    },
    close() {
      closed = true;
      pending?.abort();
    },
  };
}
