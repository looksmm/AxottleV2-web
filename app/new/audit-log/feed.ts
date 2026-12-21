export const pageSize = 25;
export const outcomes = ["all", "ok", "failed", "unknown"] as const;
export type Outcome = (typeof outcomes)[number];
export type Entry = {
  project_id?: string;
  id: string;
  actor_type: string;
  actor_id: string;
  action: string;
  resource_type: string;
  resource_id: string;
  resource_name: string;
  summary: string;
  status: string;
  created_at: string;
};
export type Snapshot = {
  currentOnly: boolean;
  canScope: boolean;
  query: string;
  outcome: Outcome;
  mode: "feed" | "legacy" | "checking";
  phase: "loading" | "ready" | "error" | "denied" | "invalid";
  entries: Entry[];
  page: number;
  more: boolean;
  checking: boolean;
  available?: number;
};

const labels = new Map<string, [string, string]>([
  ["project.created", ["Создан проект", "Project created"]],
  ["project.updated", ["Изменён проект", "Project updated"]],
  ["auth.account.created", ["Создан пользователь", "User created"]],
  ["auth.account.updated", ["Изменён пользователь", "User updated"]],
  ["auth.account.deleted", ["Удалён пользователь", "User deleted"]],
  ["auth.login.succeeded", ["Вход в панель", "Signed in"]],
  ["auth.login.failed", ["Неудачная попытка входа", "Sign-in failed"]],
  ["auth.logout", ["Выход из панели", "Signed out"]],
  ["settings.updated", ["Изменены настройки", "Settings changed"]],
  ["auth.password.changed", ["Изменён пароль", "Password changed"]],
  ["auth.sessions.revoked", ["Завершены другие сеансы", "Other sessions closed"]],
  ["auth.totp.enabled", ["Включена двухфакторная защита", "Two-factor protection enabled"]],
  ["auth.totp.disabled", ["Отключена двухфакторная защита", "Two-factor protection disabled"]],
  ["node.created", ["Создана нода", "Node created"]],
  ["node.updated", ["Изменена нода", "Node updated"]],
  ["node.deleted", ["Удалена нода", "Node deleted"]],
  ["node.agent_mode", ["Режим управления нодой", "Node management mode"]],
  ["node.role", ["Роль ноды", "Node role"]],
  ["node.install.start", ["Начало установки ноды", "Node installation started"]],
  ["node.install.finish", ["Завершение установки ноды", "Node installation finished"]],
  ["node.install.resume", ["Продолжение установки ноды", "Node installation resumed"]],
  ["node.register.start", ["Начало регистрации ноды", "Node registration started"]],
  ["node.enrollment.reissued", ["Обновлена регистрация агента", "Agent enrollment reissued"]],
  ["node.agent_update.requested", ["Запрос обновления агента", "Agent update requested"]],
  ["node.xray_check.requested", ["Запрос проверки Xray", "Xray check requested"]],
  ["agent.rollout.create", ["План обновления агентов", "Agent rollout scheduled"]],
  ["flow.archive.exported", ["Выгрузка архива Flow", "Flow archive exported"]],
  ["flow.archive.saved", ["Сохранение архива Flow", "Flow archive saved"]],
  ["flow.readiness.check", ["Проверка готовности Flow", "Flow readiness check"]],
  ["flow.discard_draft", ["Отмена черновика Flow", "Flow draft discarded"]],
  ["flow.rollback", ["Откат черновика Flow", "Flow draft rollback"]],
  ["domain.activate", ["Смена домена", "Domain change"]],
  ["domain.cert_issue", ["Выпуск сертификата", "Certificate issuance"]],
  ["domain.renewal_check", ["Проверка продления сертификата", "Certificate renewal check"]],
  ["remnawave.sync", ["Синхронизация Remnawave", "Remnawave sync"]],
  ["health.recheck", ["Повторная проверка", "Health recheck"]],
  ["security.check.requested", ["Запрос проверки безопасности", "Security check requested"]],
  ["security.check.retried", ["Повторная проверка безопасности", "Security check retried"]],
  ["security.recovery.recovered", ["Восстановление защиты", "Protection restored"]],
  ["security.recovery.blocked", ["Восстановление заблокировано", "Recovery blocked"]],
  ["abuse.policy.update", ["Настройки Anti Abuse", "Anti Abuse settings"]],
  ["abuse.incident.opened", ["Открыт инцидент Anti Abuse", "Anti Abuse incident opened"]],
  ["probe.update", ["Настройки внешних проверок", "External probe settings"]],
  ["backup.create", ["Создание резервной копии", "Backup creation"]],
  ["backup.create_failed", ["Ошибка резервной копии", "Backup failed"]],
  ["backup.restore_copy", ["Восстановление копии", "Backup restoration"]],
  ["backup.restore_failed", ["Ошибка восстановления копии", "Backup restoration failed"]],
  ["franchise.banner", ["Баннер франшизы", "Franchise banner"]],
  ["franchise.delete", ["Удаление франшизы", "Franchise deletion"]],
]);

export function actionName(action: string, ru: boolean) {
  return labels.get(action)?.[ru ? 0 : 1] || action;
}
export function actorName(entry: Entry, ru: boolean) {
  const type = entry.actor_type === "system" ? (ru ? "Система" : "System")
    : entry.actor_type === "admin" ? (ru ? "Администратор" : "Administrator")
    : entry.actor_type === "agent" ? (ru ? "Агент" : "Agent") : entry.actor_type;
  const name = entry.actor_type === "system" && entry.actor_id === "system" ? type : entry.actor_id || type;
  return { type, name };
}
export function outcome(status: string): Exclude<Outcome, "all"> {
  if (status === "ok" || status === "success") return "ok";
  if (status === "failed" || status === "error" || status === "denied") return "failed";
  return "unknown";
}
const fold = (v: string) => v.trim().toLowerCase();
function matches(names: string[], term: string) {
  return names.some(s => s.toLowerCase().includes(term));
}
export function feedPath(query: string, filter: Outcome, before: string, project = "") {
  const params = new URLSearchParams({ view: "feed", limit: String(pageSize) });
  if (project) params.set("project_id", project);
  if (before) params.set("before_id", before);
  if (filter !== "all") params.set("outcome", filter);
  const term = fold(query);
  if (term) {
    params.set("q", query.trim());
    for (const [action, pair] of labels) if (matches(pair, term)) params.append("action_alias", action);
  }
  return "audit-log?" + params.toString();
}
export function localFilter(rows: Entry[], query: string, filter: Outcome) {
  const term = fold(query);
  return rows.filter(r => (filter === "all" || outcome(r.status) === filter) &&
    (!term || matches([r.action, r.summary, r.actor_id, r.resource_id, r.resource_name, r.resource_type,
      r.status, ...(labels.get(r.action) || [])], term)));
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const idOf = (v: unknown) => typeof v === "string" && /^[1-9]\d{0,18}$/.test(v) ? v
  : typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : "";
const older = (a: string, b: string) => a.length < b.length || (a.length === b.length && a < b);
// Only keep public display fields, even when older servers include request
// and metadata details. Suppress addresses and absolute paths in free text.
function display(v: unknown) {
  if (typeof v !== "string") return "";
  return v.trim()
    .replace(/(?:https?:\/\/|(?:^|[\s"'=(])\/|[a-z]:\\)\S*/gi, " …")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d+)?/g, "…")
    .replace(/(?:[0-9a-f]{0,4}:){2,}[0-9a-f:]{0,39}/gi, token =>
      token.includes("::") || token.split(":").length >= 8 ? "…" : token)
    .trim();
}
function rowsOf(data: unknown, limit: number, before = ""): Entry[] {
  if (!Array.isArray(data) || data.length > limit) throw new Error("invalid audit page");
  let previous = before;
  return data.map(v => {
    if (!record(v)) throw new Error("invalid audit entry");
    const id = idOf(v.id);
    if (!id || (previous && !older(id, previous)) || typeof v.action !== "string") throw new Error("invalid audit order");
    previous = id;
    return {
      id, project_id: typeof v.project_id === "string" ? display(v.project_id) : undefined,
      action: display(v.action), actor_type: display(v.actor_type), actor_id: display(v.actor_id),
      resource_type: display(v.resource_type), resource_id: display(v.resource_id), resource_name: display(v.resource_name),
      summary: display(v.summary), status: display(v.status),
      created_at: typeof v.created_at === "string" && Number.isFinite(Date.parse(v.created_at)) ? v.created_at : "",
    };
  });
}
export function parsePage(raw: unknown, before = "", scope = "") {
  if (!record(raw)) throw new Error("invalid audit response");
  if ((scope || Object.hasOwn(raw, "scope_project_id")) && raw.scope_project_id !== scope)
    throw new Error("unconfirmed audit project");
  if (!Object.hasOwn(raw, "next_before")) {
    if (scope) throw new Error("unsupported audit project");
    if (Object.hasOwn(raw, "items") || Object.hasOwn(raw, "total")) return { mode: "refetch" as const };
    if (Object.hasOwn(raw, "has_more")) throw new Error("missing audit cursor");
    return { mode: "legacy" as const, entries: rowsOf(raw.entries, 100) };
  }
  const entries = rowsOf(raw.entries, pageSize, before);
  const cursor = raw.next_before;
  if (raw.limit !== pageSize || typeof raw.has_more !== "boolean" || typeof cursor !== "string" ||
      (raw.has_more ? !cursor || entries.at(-1)?.id !== cursor : cursor !== ""))
    throw new Error("invalid audit cursor");
  if (scope && entries.some(e => e.project_id !== scope)) throw new Error("inconsistent audit project");
  return { mode: "feed" as const, entries, cursor, canScope: raw.scope_project_id === scope };
}

export const initial: Snapshot = {
  currentOnly: false, canScope: false, phase: "loading", checking: false, mode: "checking", page: 1, more: false, entries: [], query: "", outcome: "all",
};
type Read = (path: string, options: { project: string; signal: AbortSignal }) => Promise<unknown>;
export function auditFeed(read: Read, project: string, publish: (view: Snapshot) => void) {
  let view = initial;
  let before = [""], cursor = "";
  let legacy: Entry[] | undefined;
  let active: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  function set(update: Partial<Snapshot>) {
    if (!closed) publish(view = { ...view, ...update });
  }
  function stop() {
    active?.abort();
    active = undefined;
    clearTimeout(timer);
    timer = undefined;
  }
  function local() {
    if (!legacy) return;
    const matches = localFilter(legacy, view.query, view.outcome);
    const page = Math.max(1, Math.min(view.page, Math.ceil(matches.length / pageSize)));
    const end = page * pageSize;
    set({ mode: "legacy", canScope: false, currentOnly: false, phase: "ready", checking: false, entries: matches.slice(end - pageSize, end),
      more: matches.length > end, page, available: legacy.length });
  }
  async function load(quiet = false) {
    if (closed) return;
    stop();
    const scope = new AbortController();
    active = scope;
    const valid = () => !closed && scope === active;
    const timeout = setTimeout(() => scope.abort(), 15000);
    scope.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    if (!quiet) legacy = undefined;
    set(quiet ? { checking: true } : { phase: "loading", entries: [], more: false, checking: true });
    const get = async (path: string) => {
      const value = await read(path, { project, signal: scope.signal });
      scope.signal.throwIfAborted();
      return value;
    };
    const batch = async () => {
      const data = await get("audit-log?limit=100");
      if (!record(data)) throw new Error("invalid legacy batch");
      return rowsOf(data.entries, 100);
    };
    try {
      if (quiet && legacy) {
        const rows = await batch();
        if (!valid()) return;
        legacy = rows;
        return local();
      }
      const selected = view.currentOnly ? project : "";
      const anchor = before.at(-1)!;
      const page = parsePage(await get(feedPath(view.query, view.outcome, anchor, selected)), anchor, selected);
      if (!valid()) return;
      if (page.mode === "feed") {
        legacy = undefined;
        cursor = page.cursor;
        set({ mode: "feed", canScope: page.canScope && !!project, phase: "ready", checking: false, entries: page.entries, available: undefined,
          more: !!cursor, page: before.length });
      } else {
        if (page.mode === "refetch") {
          // Older Core applies limit and q, but cannot search localized action
          // names. Fetch one unfiltered batch before doing local filtering.
          const rows = await batch();
          if (!valid()) return;
          legacy = rows;
        } else legacy = page.entries;
        before = [""];
        local();
      }
    } catch (e) {
      if (!valid()) return;
      const denied = record(e) && (e.status === 401 || e.status === 403);
      legacy = undefined;
      cursor = "";
      if (denied) before = [""];
      set({ ...(denied ? initial : {}), phase: denied ? "denied" : "error",
        checking: false, entries: [], more: false, available: undefined });
    } finally {
      clearTimeout(timeout);
      if (valid()) active = undefined;
    }
  }
  function filter(query: string, outcome: Outcome, delay = false, currentOnly = view.currentOnly) {
    if (closed || view.phase === "denied" || (currentOnly && !view.canScope)) return;
    // Filtering the already-loaded batch must not cancel an in-flight
    // permission check for older installations.
    if (!legacy) stop();
    before = [""];
    cursor = "";
    set({ currentOnly, query, outcome, page: 1, more: false, entries: [], checking: false });
    if (/[\0\x1f]/.test(query) || new TextEncoder().encode(query.trim()).length > 256) {
      stop();
      legacy = undefined;
      return set({ phase: "invalid", available: undefined });
    }
    if (legacy) return local();
    if (!delay || !query.trim()) return load();
    set({ phase: "loading" });
    timer = setTimeout(() => { void load(); }, 300);
  }
  function move(forward: boolean) {
    if (closed || view.phase !== "ready" || view.checking || (forward ? !view.more : view.page === 1)) return;
    if (legacy) {
      set({ page: view.page + (forward ? 1 : -1) });
      return local();
    }
    if (forward) before.push(cursor);
    else before.pop();
    set({ page: before.length });
    return load();
  }
  return {
    filter, move,
    scope: (current: boolean) => filter(view.query, view.outcome, false, current),
    clear: () => filter("", "all", false, false),
    refresh() {
      if (view.phase === "invalid" || closed) return;
      before = [""];
      set({ page: 1 });
      return load();
    },
    retry: () => view.phase !== "invalid" && load(),
    poll: async () => {
      if (active || timer || closed || view.phase === "denied" || view.phase === "invalid") return;
      return load(view.phase === "ready");
    },
    dispose() { closed = true; stop(); legacy = undefined; },
  };
}
