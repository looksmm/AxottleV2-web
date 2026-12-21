import { setupStatus } from "@/app/setup/status";
import { authorizationURL } from "@/components/new/workspace/sign-in-model";

export type Stage = "checking" | "unavailable" | "sealed" | "password" | "code" | "telegram" | "telegram-code" | "leaving";
type Provider = "hidden" | "checking" | "available" | "unavailable";
type Issue = "credentials" | "code" | "denied" | "limited" | "unconfirmed" | "telegram" | "provider" | "network";
export type LoginState = {
  stage: Stage;
  provider: Provider;
  busy?: "password" | "telegram";
  issue?: Issue;
};
export const initial: LoginState = { stage: "checking", provider: "hidden" };
type Callback = "finish" | "error" | null;
type Environment = {
  request: (path: string, options: {
    method: string; project: string; signal: AbortSignal; body?: object;
  }) => Promise<unknown>;
  publish: (state: LoginState) => void;
  clear: (fields: "all" | "code" | "password") => void;
  navigate: (target: string) => void;
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const telegram = "workspace/telegram/";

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
    if (live()) env.publish(state = { ...state, ...patch });
  }
  async function call(path: string, body?: object) {
    const sources = [lifetime.signal, AbortSignal.timeout(15000)];
    if (path.startsWith(telegram)) sources.push(connection.signal);
    const signal = AbortSignal.any(sources);
    const value = await env.request(path, { project: "", method: body ? "POST" : "GET", signal, body });
    signal.throwIfAborted();
    return value;
  }
  function leave(target: string) {
    if (!live()) return;
    env.clear("all");
    update({ stage: "leaving", busy: undefined, issue: undefined, provider: "hidden" });
    lifetime.abort();
    env.navigate(target);
  }
  async function provider() {
    if (!live() || !workspace || state.stage !== "password" || state.busy === "telegram" ||
      state.provider === "checking" || state.provider === "available") return;
    const current = connection;
    update({ provider: "checking" });
    try {
      const data = await call(telegram + "status");
      if (!record(data) || typeof data.enabled !== "boolean") throw Error();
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
      update({ stage: callback === "finish" ? "telegram" : "password", issue: callback === "error" ? "telegram" : undefined });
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
    if (verifying && !/^[0-9]{6}$/.test(code)) return update({ issue: "code" });
    update({ busy: "password", issue: undefined });
    env.clear("code");
    let issue: Issue = "unconfirmed";
    try {
      const data = await call("auth/login", { username, password, ...(verifying ? { totp_code: code } : {}) });
      if (!live()) return;
      if (record(data) && typeof data.expires_at === "string" &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(data.expires_at) &&
          Date.parse(data.expires_at) > Date.now()) return leave("/new/");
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
    if (!live() || !workspace || state.stage !== "password" || state.busy || state.provider !== "available") return;
    const current = connection;
    env.clear("all");
    update({ busy: "telegram", issue: undefined });
    try {
      const data = await call(telegram + "login", {});
      const target = authorizationURL(record(data) && data.url);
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
    if (!live() || !workspace || state.busy || (state.stage !== "telegram" && state.stage !== "telegram-code")) return;
    if (state.stage === "telegram-code" && !/^[0-9]{6}$/.test(code)) return update({ issue: "code" });
    const current = connection;
    update({ busy: "telegram", issue: undefined });
    env.clear("code");
    try {
      const data = await call(telegram + "finish", { totp_code: code });
      if (!live() || current !== connection) return;
      if (record(data) && data.ok === true && (data.totp_required === undefined || data.totp_required === false))
        return leave("/new/");
      if (record(data) && data.totp_required === true && (data.ok === undefined || data.ok === false)) {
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
    check, configure, provider, signIn, begin,
    telegramCode: (code: string) => state.stage === "telegram-code" ? finish(code) : undefined,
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
