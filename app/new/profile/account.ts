import type { Account } from "@/lib/api";

export type Identity = Pick<
  Account,
  "id" | "username" | "display_name" | "role" | "is_bootstrap_superuser" | "has_password"
>;
export type Factor = "enabled" | "pending" | "off";
type SessionRow = { current: boolean; started_at: string; expires_at: string };
export type SessionList = { total: number; items: SessionRow[]; revision?: string };
export type Action =
  | { kind: "password"; old: string; password: string; repeat: string }
  | { kind: "setup"; password: string }
  | { kind: "confirm" | "disable"; password: string; code: string }
  | { kind: "revoke"; expected?: SessionList };
type Problem =
  | "missing"
  | "blank"
  | "length"
  | "mismatch"
  | "unchanged"
  | "code"
  | "rejected"
  | "limited"
  | "unknown"
  | "unavailable"
  | "changed";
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
type Send = (
  path: string,
  options: {
    method: string;
    signal: AbortSignal;
    body?: object;
    project: string;
    sessionRevision?: string;
  },
) => Promise<unknown>;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function time(v: string) {
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
    v,
  );
  if (!match) return NaN;
  const day = Date.parse(match[1]);
  // Date.parse normalizes some impossible calendar dates instead of rejecting them.
  return Number.isFinite(day) && new Date(day).toISOString().startsWith(match[1]) ? Date.parse(v) : NaN;
}
const error = (reason: Problem): Result => ({ kind: "error", reason });

export function factorState(data: unknown): Factor | null {
  if (
    !record(data) ||
    typeof data.enabled !== "boolean" ||
    typeof data.pending !== "boolean" ||
    (data.enabled && data.pending)
  )
    return null;
  return data.enabled ? "enabled" : data.pending ? "pending" : "off";
}

export function sessionList(data: unknown): SessionList | null {
  if (
    !record(data) ||
    typeof data.total !== "number" ||
    !Number.isSafeInteger(data.total) ||
    data.total < 1 ||
    !Array.isArray(data.items) ||
    data.items.length !== Math.min(20, data.total)
  )
    return null;
  const items: SessionRow[] = [];
  for (const row of data.items) {
    if (
      !record(row) ||
      row.current !== (items.length === 0) ||
      typeof row.started_at !== "string" ||
      typeof row.expires_at !== "string" ||
      !(time(row.started_at) < time(row.expires_at))
    )
      return null;
    items.push({ current: items.length === 0, started_at: row.started_at, expires_at: row.expires_at });
  }
  if (!Object.hasOwn(data, "revision")) return { total: data.total, items };
  if (typeof data.revision !== "string" || !/^[0-9a-f]{64}$/.test(data.revision)) return null;
  return { total: data.total, items, revision: data.revision };
}

// The revision covers all active sessions. Older servers only include the first 20 and the total.
export function sameSessions(a: SessionList, b: SessionList | null | undefined) {
  return (
    !!b &&
    a.revision === b.revision &&
    a.total === b.total &&
    a.items.length === b.items.length &&
    a.items.every((row, index) => {
      const current = b.items[index];
      return (
        row.current === current.current &&
        row.started_at === current.started_at &&
        row.expires_at === current.expires_at
      );
    })
  );
}

function enrollment(data: unknown, username: string): Enrollment | null {
  if (
    !record(data) ||
    typeof data.secret !== "string" ||
    !/^[A-Z2-7]{32}$/.test(data.secret) ||
    typeof data.uri !== "string" ||
    data.uri.length > 1500
  )
    return null;
  try {
    const url = new URL(data.uri);
    if (
      url.protocol !== "otpauth:" ||
      url.host !== "totp" ||
      url.username ||
      url.password ||
      url.hash ||
      decodeURIComponent(url.pathname) !== "/Axottle:" + username ||
      Array.from(url.searchParams.keys()).length !== 5 ||
      url.searchParams.get("secret") !== data.secret ||
      url.searchParams.get("digits") !== "6" ||
      url.searchParams.get("period") !== "30" ||
      url.searchParams.get("algorithm") !== "SHA1" ||
      url.searchParams.get("issuer") !== "Axottle"
    )
      return null;
    return { secret: data.secret, uri: data.uri };
  } catch {
    return null;
  }
}

// Only validation outcomes belong to React state. Keep entered values in the controls.
export function passwordCheck(old: string, password: string, repeat: string) {
  if (!old || !password) return "missing";
  if (!password.trim()) return "blank";
  const bytes = new TextEncoder().encode(password).length;
  if (bytes < 8 || bytes > 72) return "length";
  if (password !== repeat) return "mismatch";
  if (password === old) return "unchanged";
  return null;
}

function validate(action: Action): Problem | null {
  if (action.kind === "revoke") return null;
  if (action.kind === "password") return passwordCheck(action.old, action.password, action.repeat);
  if (!action.password) return "missing";
  if ("code" in action && !/^[0-9]{6}$/.test(action.code)) return "code";
  return null;
}

// Scope reads to the authenticated account, outside the shared resource cache.
// Keep session identifiers and credentials out of the published account state.
export function accountClient(
  id: string,
  sessions: boolean,
  send: Send,
  publish: (state: AccountState) => void,
) {
  let state: AccountState = { reading: false };
  let alive = true;
  const life = new AbortController();
  const update = (next: AccountState) => {
    if (alive) publish((state = next));
  };
  const authorized = () => alive && !state.denied;
  function deny() {
    update({ reading: false, denied: true });
    life.abort();
  }
  async function call(path: string, method = "GET", body?: object, sessionRevision?: string) {
    let signal: AbortSignal;
    let cleanup: (() => void) | undefined;
    if (typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
      signal = AbortSignal.any([life.signal, AbortSignal.timeout(15000)]);
    } else {
      // Older mobile WebViews have AbortController but no signal composition.
      const controller = new AbortController();
      const abort = () => controller.abort();
      const timer = setTimeout(abort, 15000);
      life.signal.addEventListener("abort", abort, { once: true });
      cleanup = () => {
        clearTimeout(timer);
        life.signal.removeEventListener("abort", abort);
      };
      signal = controller.signal;
    }
    try {
      const response = await send("auth/" + path, { method, project: "", signal, body, sessionRevision });
      if (signal.aborted) throw new DOMException("Account request cancelled", "AbortError");
      if (
        record(response) &&
        (response.ok === false || response.success === false || response.error || response.error_message)
      )
        throw new Error("Unconfirmed account response");
      return response;
    } catch (e) {
      if (record(e) && (e.status === 401 || e.status === 403)) deny();
      throw e;
    } finally {
      cleanup?.();
    }
  }
  async function who(): Promise<Identity | undefined> {
    const user = await call("me");
    if (!record(user)) return;
    if (user.authenticated === false) {
      deny();
      return;
    }
    if (typeof user.id !== "string" || !user.id) return;
    if (user.id !== id || user.status !== "active") {
      deny();
      return;
    }
    if (typeof user.username !== "string" || !user.username.trim() || typeof user.has_password !== "boolean")
      return;
    return {
      id,
      username: user.username,
      has_password: user.has_password,
      display_name: typeof user.display_name === "string" ? user.display_name : "",
      role: typeof user.role === "string" ? user.role : "",
      is_bootstrap_superuser: user.is_bootstrap_superuser === true,
    };
  }
  async function read() {
    if (!authorized() || state.reading || state.busy) return;
    update({ ...state, reading: true });
    const [identity, factor, list] = await Promise.all([
      who().then(
        (user) => {
          // Do not keep sensitive forms alive while waiting for slower subsections.
          if (authorized() && !user) update({ reading: true });
          else if (authorized() && user && state.identity?.has_password && !user.has_password)
            update({ ...state, identity: user });
          return user;
        },
        () => {
          if (authorized()) update({ reading: true });
          return undefined;
        },
      ),
      call("totp").then(factorState, () => null),
      sessions ? call("sessions").then(sessionList, () => null) : undefined,
    ]);
    if (authorized())
      update(identity ? { identity, factor, sessions: list, reading: false } : { reading: false });
  }
  async function submit(action: Action): Promise<Result | null> {
    if (!authorized() || state.reading || state.busy || !state.identity) return null;
    if (action.kind === "revoke" && (!sessions || !state.sessions || state.sessions.total < 2)) return null;
    if (action.kind === "revoke" && action.expected && !sameSessions(action.expected, state.sessions))
      return error("changed");
    if (action.kind !== "revoke" && !state.identity.has_password) return null;
    if (
      (action.kind === "setup" && !["off", "pending"].includes(state.factor || "")) ||
      (action.kind === "confirm" && state.factor !== "pending") ||
      (action.kind === "disable" && state.factor !== "enabled")
    )
      return null;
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
      let sessionRevision: string | undefined;
      if (action.kind === "revoke") {
        const latest = sessionList(await call("sessions"));
        if (!authorized()) return null;
        if (!latest || !state.sessions || !sameSessions(state.sessions, latest)) {
          update({ ...state, sessions: latest, identity: user });
          return error(latest ? "changed" : "unavailable");
        }
        sessionRevision = latest.revision;
      }
      sent = true;
      refresh = true;
      if (action.kind === "revoke") {
        const result = await call("sessions/others", "DELETE", undefined, sessionRevision);
        if (!authorized()) return null;
        if (
          !record(result) ||
          typeof result.revoked !== "number" ||
          !Number.isSafeInteger(result.revoked) ||
          result.revoked < 0
        )
          return error("unknown");
        return { kind: "complete", revoked: result.revoked };
      }
      if (action.kind === "setup") {
        const data = enrollment(
          await call("totp/setup", "POST", { password: action.password }),
          user.username,
        );
        if (!authorized()) return null;
        if (!data) return error("unknown");
        refresh = false;
        update({ ...state, factor: "pending" });
        return { kind: "setup", enrollment: data };
      }
      const password = action.kind === "password";
      const result = password
        ? await call("change-password", "POST", { old_password: action.old, new_password: action.password })
        : await call(
            action.kind === "confirm" ? "totp/confirm" : "totp",
            action.kind === "confirm" ? "POST" : "DELETE",
            { password: action.password, code: action.code },
          );
      if (!authorized()) return null;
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
    read,
    submit,
    dispose() {
      alive = false;
      life.abort();
    },
  };
}
