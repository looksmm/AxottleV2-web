import { setupStatus, validResponse } from "@/app/setup/status";
import { authorizationURL } from "@/components/new/workspace/sign-in-model";

export type Stage =
  | "checking"
  | "unavailable"
  | "sealed"
  | "password"
  | "code"
  | "telegram"
  | "telegram-code"
  | "leaving";
type Provider = "hidden" | "checking" | "available" | "unavailable";
type Issue =
  | "length"
  | "credentials"
  | "code"
  | "denied"
  | "limited"
  | "unconfirmed"
  | "telegram"
  | "provider"
  | "network";
export type LoginState = {
  stage: Stage;
  provider: Provider;
  busy?: "password" | "telegram";
  issue?: Issue;
};
export const initial: LoginState = { stage: "checking", provider: "hidden" };
type Callback = "finish" | "error" | null;
type Environment = {
  request: (
    path: string,
    options: {
      method: string;
      project: string;
      signal: AbortSignal;
      body?: object;
    },
  ) => Promise<unknown>;
  publish: (state: LoginState) => void;
  clear: (fields: "all" | "code" | "password") => void;
  navigate: (target: string) => void;
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const telegram = "workspace/telegram/";

// Accept the common grouped clipboard format. Never truncate an extra digit.
export function authenticatorCode(value: string) {
  return value.trim().replace(/^([0-9]{3})[ -]([0-9]{3})$/, "$1$2");
}

function sessionAllowed(data: Record<string, unknown>) {
  return (
    data.ok !== false &&
    (data.authenticated === undefined || data.authenticated === true) &&
    (data.totp_required === undefined || data.totp_required === false)
  );
}

function sessionConfirmed(data: unknown) {
  if (!validResponse(data) || !sessionAllowed(data)) return false;
  const stamp = data.expires_at;
  if (
    typeof stamp !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(stamp) ||
    !(Date.parse(stamp) > Date.now())
  )
    return false;
  // Date.parse rolls some invalid dates forward, e.g. 31 February.
  const day = stamp.slice(0, 10);
  return new Date(day + "T00:00:00Z").toISOString().startsWith(day);
}

export function telegramCallback(search: string): Callback {
  const values = new URLSearchParams(search).getAll("telegram");
  if (!values.length) return null;
  return values.length === 1 && values[0] === "finish" ? "finish" : "error";
}

// Only the view holds the credential inputs. This controller serializes sign-in
// attempts independently of React's render cycle and never publishes credentials.
export function loginClient(env: Environment, callback: Callback) {
  let state = initial;
  let active = true;
  let checking = false;
  let workspace: boolean | undefined;
  let connection = new AbortController();
  const lifetime = new AbortController();
  const live = () => active && state.stage !== "leaving";
  function update(patch: Partial<LoginState>) {
    if (live()) env.publish((state = { ...state, ...patch }));
  }
  async function call(path: string, body?: object) {
    const sources = [lifetime.signal];
    if (path.startsWith(telegram)) sources.push(connection.signal);
    // Some mobile WebViews implement AbortController but do not support
    // composing signals. Keep the same cancellation semantics in both cases.
    let signal: AbortSignal;
    let cleanup: (() => void) | undefined;
    if (typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
      signal = AbortSignal.any([...sources, AbortSignal.timeout(15000)]);
    } else {
      const controller = new AbortController();
      const stop = () => controller.abort();
      const timer = setTimeout(stop, 15000);
      for (const source of sources) source.addEventListener("abort", stop, { once: true });
      cleanup = () => {
        clearTimeout(timer);
        for (const source of sources) source.removeEventListener("abort", stop);
      };
      signal = controller.signal;
    }
    try {
      return await env.request(path, { project: "", method: body ? "POST" : "GET", signal, body });
    } finally {
      cleanup?.();
      // A late HTTP error must not reopen an expired sign-in challenge.
      if (signal.aborted) throw new DOMException("Sign-in request cancelled", "AbortError");
    }
  }
  function leave(target: string) {
    if (!live()) return;
    env.clear("all");
    update({ stage: "leaving", busy: undefined, issue: undefined, provider: "hidden" });
    lifetime.abort();
    env.navigate(target);
  }
  async function provider() {
    if (
      !live() ||
      !workspace ||
      state.stage !== "password" ||
      state.busy === "telegram" ||
      state.provider === "checking" ||
      state.provider === "available"
    )
      return;
    const current = connection;
    update({ provider: "checking" });
    try {
      const data = await call(telegram + "status");
      if (!validResponse(data) || data.ok === false || typeof data.enabled !== "boolean") throw Error();
      if (connection === current) update({ provider: data.enabled ? "available" : "hidden" });
    } catch {
      if (connection === current) update({ provider: "unavailable" });
    }
  }
  function reset(issue?: Issue) {
    env.clear("all");
    update({ stage: "password", issue, busy: undefined });
    if (state.provider === "hidden") void provider();
  }
  function resume() {
    if (workspace === undefined) return;
    if (state.stage === "telegram" && !state.busy) {
      if (workspace) void finish("");
      else reset("telegram");
    } else if (workspace && state.stage === "password") void provider();
  }
  function configure(enabled: boolean | undefined) {
    if (!live() || enabled === workspace) return;
    workspace = enabled;
    connection.abort();
    connection = new AbortController();
    if (!enabled) {
      update({ provider: "hidden" });
      if (state.stage === "telegram-code" || state.busy === "telegram") reset("telegram");
    }
    resume();
  }
  async function check() {
    if (!live() || checking || !["checking", "unavailable", "sealed"].includes(state.stage)) return;
    checking = true;
    update(initial);
    try {
      const result = setupStatus(await call("setup/status"));
      if (!live()) return;
      if (result === "open") return leave("/setup/");
      if (result !== "complete") return update({ stage: result === "sealed" ? "sealed" : "unavailable" });
      update({
        stage: callback === "finish" ? "telegram" : "password",
        issue: callback === "error" ? "telegram" : undefined,
      });
      resume();
    } catch {
      update({ stage: "unavailable" });
    } finally {
      checking = false;
    }
  }

  async function signIn(username: string, password: string, code: string) {
    const verifying = state.stage === "code";
    if (!live() || state.busy || (!verifying && state.stage !== "password")) return;
    username = username.trim();
    if (!username || !password) {
      env.clear("password");
      update({ stage: "password", issue: "credentials" });
      return;
    }
    code = authenticatorCode(code);
    if (verifying && !/^[0-9]{6}$/.test(code)) return update({ issue: "code" });
    const body = { username, password, ...(verifying ? { totp_code: code } : {}) };
    if (new TextEncoder().encode(JSON.stringify(body)).length > 16384) {
      env.clear("password");
      update({ stage: "password", issue: "length" });
      return;
    }
    update({ busy: "password", issue: undefined });
    env.clear("code");
    let issue: Issue = "unconfirmed";
    try {
      const data = await call("auth/login", body);
      if (!live()) return;
      if (sessionConfirmed(data)) return leave("/new/");
    } catch (e) {
      if (!live()) return;
      const status = record(e) ? e.status : undefined;
      if (status === 401 && record(e) && e.code === "TOTP_REQUIRED") {
        update({ stage: "code", busy: undefined, issue: verifying ? "code" : undefined });
        return;
      }
      if (status === 401 && verifying) return update({ busy: undefined, issue: "code" });
      if (status === 401 || status === 400) issue = "credentials";
      else if (status === 429) issue = "limited";
      else if (status === 403) issue = "denied";
      else if (status === 503) issue = "network";
    }
    env.clear("password");
    update({ stage: "password", busy: undefined, issue });
  }

  async function begin() {
    if (!live() || !workspace || state.stage !== "password" || state.busy || state.provider !== "available")
      return;
    const current = connection;
    env.clear("all");
    update({ busy: "telegram", issue: undefined });
    try {
      const data = await call(telegram + "login", {});
      const target = authorizationURL(validResponse(data) && data.ok !== false && data.url);
      if (current === connection) return leave(target);
      return;
    } catch (e) {
      if (!live() || current !== connection) return;
      if (record(e) && e.status === 429) return update({ busy: undefined, issue: "limited" });
      if (record(e) && e.status === 409) update({ provider: "hidden" });
    }
    update({ busy: undefined, issue: "provider" });
  }
  async function finish(code: string) {
    if (
      !live() ||
      !workspace ||
      state.busy ||
      (state.stage !== "telegram" && state.stage !== "telegram-code")
    )
      return;
    code = authenticatorCode(code);
    if (state.stage === "telegram-code" && !/^[0-9]{6}$/.test(code)) return update({ issue: "code" });
    const current = connection;
    update({ busy: "telegram", issue: undefined });
    env.clear("code");
    try {
      const data = await call(telegram + "finish", { totp_code: code });
      if (!live() || current !== connection) return;
      if (!validResponse(data)) return reset("unconfirmed");
      if (data.ok === true && sessionAllowed(data)) return leave("/new/");
      if (data.totp_required === true && (data.ok === undefined || data.ok === false)) {
        update({ stage: "telegram-code", busy: undefined, issue: code ? "code" : undefined });
        return;
      }
      reset("unconfirmed");
    } catch (e) {
      if (!live() || current !== connection) return;
      // Engine consumes the ticket on failure. Only an explicit totp_required
      // reply grants another attempt with the same Telegram identity.
      const status = record(e) ? e.status : undefined;
      reset(status === 429 ? "limited" : status === 401 || status === 403 ? "telegram" : "unconfirmed");
    }
  }
  return {
    check,
    configure,
    provider,
    signIn,
    begin,
    edited() {
      if (!state.busy && state.issue) update({ issue: undefined });
    },
    telegramCode: (code: string) => (state.stage === "telegram-code" ? finish(code) : undefined),
    back() {
      if (live() && !state.busy && (state.stage === "code" || state.stage === "telegram-code")) reset();
    },
    dispose() {
      active = false;
      lifetime.abort();
      env.clear("all");
    },
  };
}
