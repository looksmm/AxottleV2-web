import type { Account } from "@/lib/api";

export type Identity = Pick<Account, "id" | "username" | "display_name" | "role" | "is_bootstrap_superuser" | "has_password">;
export type Factor = "enabled" | "pending" | "off";
type SessionRow = { current: boolean; started_at: string; expires_at: string };
type SessionList = { total: number; items: SessionRow[] };
export type Action =
  | { kind: "password"; old: string; password: string; repeat: string }
  | { kind: "setup"; password: string }
  | { kind: "confirm" | "disable"; password: string; code: string }
  | { kind: "revoke" };
type Problem = "missing" | "blank" | "length" | "mismatch" | "unchanged" | "code" | "rejected" | "limited" |
  "unknown" | "unavailable" | "changed";
export type Enrollment = { secret: string; uri: string };
export type Result =
  | { kind: "error"; reason: Problem }
  | { kind: "setup"; enrollment: Enrollment }
  | { kind: "complete"; revoked?: number };
export type AccountState = {
  identity?: Identity;
  denied?: boolean;
  factor?: Factor | null;
  sessions?: SessionList | null;
  reading: boolean;
  busy?: Action["kind"];
};
type Send = (path: string, options: {
  method: string; signal: AbortSignal; body?: object; project: string;
}) => Promise<unknown>;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const time = (v: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v)
  ? Date.parse(v) : NaN;
const error = (reason: Problem): Result => ({ kind: "error", reason });

export function factorState(data: unknown): Factor | null {
  if (!record(data) || typeof data.enabled !== "boolean" ||
    typeof data.pending !== "boolean" || (data.enabled && data.pending)) return null;
  return data.enabled ? "enabled" : data.pending ? "pending" : "off";
}

export function sessionList(data: unknown): SessionList | null {
  if (!record(data) || typeof data.total !== "number" || !Number.isSafeInteger(data.total) || data.total < 1 ||
      !Array.isArray(data.items) || data.items.length !== Math.min(20, data.total)) return null;
  const items: SessionRow[] = [];
  for (const row of data.items) {
    if (!record(row) || row.current !== (items.length === 0) || typeof row.started_at !== "string" ||
        typeof row.expires_at !== "string" || !(time(row.started_at) < time(row.expires_at))) return null;
    items.push({ current: items.length === 0, started_at: row.started_at, expires_at: row.expires_at });
  }
  return { total: data.total, items };
}

function enrollment(data: unknown): Enrollment | null {
  if (!record(data) || typeof data.secret !== "string" || !/^[A-Z2-7]{32}$/.test(data.secret) ||
      typeof data.uri !== "string" || data.uri.length > 1500) return null;
  try {
    const url = new URL(data.uri);
    if (url.protocol !== "otpauth:" || url.host !== "totp" || url.username || url.password || url.hash ||
        url.searchParams.get("secret") !== data.secret || url.searchParams.getAll("secret").length !== 1 ||
        url.searchParams.get("digits") !== "6" || url.searchParams.get("period") !== "30" ||
        url.searchParams.get("algorithm") !== "SHA1" || url.searchParams.get("issuer") !== "Axottle") return null;
    return { secret: data.secret, uri: data.uri };
  } catch {
    return null;
  }
}

function validate(action: Action): Problem | null {
  if (action.kind === "revoke") return null;
  if (!action.password || (action.kind === "password" && !action.old)) return "missing";
  if (action.kind === "password") {
    if (!action.password.trim()) return "blank";
    const bytes = new TextEncoder().encode(action.password).length;
    if (bytes < 8 || bytes > 72) return "length";
    if (action.password !== action.repeat) return "mismatch";
    if (action.password === action.old) return "unchanged";
  }
  if ("code" in action && !/^[0-9]{6}$/.test(action.code)) return "code";
  return null;
}

// Scope reads to the authenticated account, outside the shared resource cache.
// The only published data are the display fields, status and session dates.
export function accountClient(id: string, sessions: boolean, send: Send, publish: (state: AccountState) => void) {
  let state: AccountState = { reading: false };
  let alive = true;
  const life = new AbortController();
  const update = (next: AccountState) => {
    if (alive) publish(state = next);
  };
  const authorized = () => alive && !state.denied;
  function deny() {
    update({ reading: false, denied: true });
    life.abort();
  }
  async function call(path: string, method = "GET", body?: object) {
    const signal = AbortSignal.any([life.signal, AbortSignal.timeout(15000)]);
    try {
      return await send("auth/" + path, { method, project: "", signal, body });
    } catch (e) {
      if (record(e) && (e.status === 401 || e.status === 403)) deny();
      throw e;
    }
  }
  async function who(): Promise<Identity | undefined> {
    const user = await call("me");
    if (!record(user) || typeof user.id !== "string" || !user.id) return;
    if (user.id !== id || user.status !== "active") {
      deny();
      return;
    }
    if (typeof user.username !== "string" || !user.username || typeof user.has_password !== "boolean") return;
    return {
      id, username: user.username, has_password: user.has_password,
      display_name: typeof user.display_name === "string" ? user.display_name : "",
      role: typeof user.role === "string" ? user.role : "", is_bootstrap_superuser: user.is_bootstrap_superuser === true,
    };
  }
  async function read() {
    if (!authorized() || state.reading || state.busy) return;
    update({ ...state, reading: true });
    const [identity, factor, list] = await Promise.all([
      who().catch(() => undefined),
      call("totp").then(factorState, () => null),
      sessions ? call("sessions").then(sessionList, () => null) : undefined,
    ]);
    if (authorized()) update(identity ? { identity, factor, sessions: list, reading: false } : { reading: false });
  }
  async function submit(action: Action): Promise<Result | null> {
    if (!authorized() || state.reading || state.busy || !state.identity) return null;
    if (action.kind === "revoke" && (!sessions || !state.sessions || state.sessions.total < 2)) return null;
    if (action.kind !== "revoke" && !state.identity.has_password) return null;
    if ((action.kind === "setup" && !["off", "pending"].includes(state.factor || "")) ||
        (action.kind === "confirm" && state.factor !== "pending") ||
        (action.kind === "disable" && state.factor !== "enabled")) return null;
    const invalid = validate(action);
    if (invalid) return error(invalid);
    update({ ...state, busy: action.kind });
    let sent = false;
    let refresh = false;
    try {
      // The session cookie may have changed in another tab since this form opened.
      const user = await who();
      if (!authorized()) return null;
      if (!user || (action.kind !== "revoke" && !user.has_password)) {
        refresh = true;
        return error("unavailable");
      }
      if (action.kind === "setup" || action.kind === "confirm" || action.kind === "disable") {
        const current = factorState(await call("totp"));
        if (!authorized()) return null;
        if (!current || current !== state.factor) {
          refresh = true;
          return error(current ? "changed" : "unavailable");
        }
      }
      sent = true;
      refresh = true;
      if (action.kind === "revoke") {
        const result = await call("sessions/others", "DELETE");
        if (!record(result) || typeof result.revoked !== "number" || !Number.isSafeInteger(result.revoked) || result.revoked < 0)
          return error("unknown");
        return { kind: "complete", revoked: result.revoked };
      }
      if (action.kind === "setup") {
        const data = enrollment(await call("totp/setup", "POST", { password: action.password }));
        if (!data || !authorized()) return error("unknown");
        refresh = false;
        update({ ...state, factor: "pending" });
        return { kind: "setup", enrollment: data };
      }
      const password = action.kind === "password";
      const result = password
        ? await call("change-password", "POST", { old_password: action.old, new_password: action.password })
        : await call(action.kind === "confirm" ? "totp/confirm" : "totp", action.kind === "confirm" ? "POST" : "DELETE",
          { password: action.password, code: action.code });
      const expected = password ? "password changed" : action.kind === "confirm" ? "enabled" : "disabled";
      return record(result) && result.status === expected ? { kind: "complete" } : error("unknown");
    } catch (e) {
      if (!authorized()) return null;
      const status = record(e) ? e.status : undefined;
      if (status === 429) return error("limited");
      if (!sent) {
        refresh = true;
        return error("unavailable");
      }
      if (status === 400 || status === 422) return error("rejected");
      if (status === 409) return error("changed");
      return error("unknown");
    } finally {
      if (authorized()) {
        update({ ...state, busy: undefined });
        if (refresh) void read();
      }
    }
  }
  return {
    read, submit,
    dispose() { alive = false; life.abort(); },
  };
}
