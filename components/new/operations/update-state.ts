import { APIError, request } from "@/lib/api";

type Version = {
  current: {
    current_version: string;
    install_mode?: "manual";
    latest_version?: string;
    stamped: boolean;
    update_available: boolean;
    can_apply: boolean;
    blocked_reason?: string;
  };
  build?: { dist: string; commit?: string };
  last_check?: { created_at?: string; status?: string };
};
type Status = {
  status: "" | "running" | "failed" | "succeeded" | "unavailable";
  phase?: string;
  target_version?: string;
  can_trigger: boolean;
  blocked_reason?: string;
};
type Action = "read" | "check" | "install";
type Tracking = { target: string; since: number; misses: number };
type State = {
  version?: Version;
  status?: Status;
  busy?: Action;
  tracking?: Tracking;
  error?: "access" | "load" | "status" | "channel" | "manifest" | "changed" | "uncertain";
};

function label(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/.test(value);
}

function validate(data: Version) {
  const c = data?.current;
  if (!label(c?.current_version) || typeof c.stamped !== "boolean" ||
    (c.latest_version !== undefined && !label(c.latest_version)) ||
    (c.stamped && (typeof c.can_apply !== "boolean" || typeof c.update_available !== "boolean")) ||
    (data.build?.dist !== undefined && typeof data.build.dist !== "string")) throw Error();
  return data;
}

export function canInstall({ version, status, busy, tracking, error }: State) {
  const c = version?.current;
  return !!(c?.stamped && c.install_mode !== "manual" && c.can_apply && c.update_available && c.latest_version &&
    c.latest_version !== c.current_version && !c.blocked_reason && !status?.blocked_reason &&
    status?.status === "" && status.can_trigger === true && status.target_version === c.latest_version &&
    !busy && !tracking && !error);
}

// An accepted POST proves only that a request was queued. The running binary
// must report the expected version before the UI can confirm installation.
export class UpdateMonitor {
  private state: State = { busy: "read" };
  private notify?: () => void;
  private active?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private owner: boolean) {}

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.notify = notify;
    void this.refresh();
    return () => {
      this.notify = undefined;
      clearTimeout(this.timer);
      this.active?.abort();
      this.active = undefined;
    };
  };

  refresh = () => this.run("read");
  check = () => this.run("check");
  install = (target: string) => this.run("install", target);

  private async run(action: Action, target = "") {
    if (!this.notify || this.active) return;
    const prev = this.state;
    if (action !== "read" && (!this.owner || !prev.version?.current.stamped || prev.tracking || prev.error === "access")) return;
    if (action === "install" && (!canInstall(prev) || target !== prev.version?.current.latest_version)) return;
    clearTimeout(this.timer);
    const controller = new AbortController();
    const options = { project: "", signal: controller.signal };
    const timeout = setTimeout(() => controller.abort(), 15000);
    this.active = controller;
    this.state = { ...prev, busy: action };
    this.notify();
    let version = prev.version;
    let tracking = prev.tracking;
    let status: Status | undefined;
    let error: State["error"];
    let stage: Action | "status" = action;
    try {
      if (action === "install") {
        tracking = { target, since: Date.now(), misses: 0 };
        const reply = await request<Partial<Status>>("panel/upgrade", {
          ...options, method: "POST", body: { target_version: target },
        });
        if (reply?.status !== "running" || reply?.target_version !== target) throw Error();
      } else {
        version = validate(await request<Version>(action === "check" ? "panel/check" : "panel/version",
          action === "check" ? { ...options, method: "POST", body: {} } : options));
        if (this.owner && version.current.stamped) {
          stage = "status";
          const result = await request<Status>("panel/upgrade/status", options);
          if (!["", "running", "succeeded", "failed", "unavailable"].includes(result?.status) ||
              typeof result.can_trigger !== "boolean" ||
              ((result.status === "running" || result.can_trigger) && !label(result.target_version))) throw Error();
          status = result;
          if (status.status === "running") {
            if (tracking && tracking.target !== status.target_version) {
              error = "changed";
              tracking = undefined;
            } else {
              tracking = { target: status.target_version!, since: tracking?.since ?? Date.now(), misses: 0 };
            }
          } else if (tracking) {
            if (status.status === "failed" || tracking.target === version.current.current_version) tracking = undefined;
            else if (status.status === "succeeded") {
              tracking = undefined;
              error = "uncertain";
            } else {
              tracking = { ...tracking, misses: tracking.misses + 1 };
              error = "uncertain";
            }
          } else if (status.can_trigger && status.target_version !== version.current.latest_version) error = "changed";
        } else if (tracking) {
          tracking = undefined;
          error = "uncertain";
        }
      }
    } catch (e) {
      const code = e instanceof APIError ? e.status : 0;
      if (code === 401 || code === 403) {
        tracking = undefined;
        error = "access";
      } else if (stage === "install" && code === 409) {
        tracking = undefined;
        error = "changed";
      } else if (stage === "install" || tracking) {
        if (tracking) tracking = { ...tracking, misses: tracking.misses + 1 };
        error = "uncertain";
      } else if (stage === "check") error = code === 422 ? "manifest" : "channel";
      else error = stage === "status" ? "status" : "load";
    } finally {
      clearTimeout(timeout);
    }
    if (controller !== this.active) return;
    this.active = undefined;
    if (prev.error === "access" && !status) error = "access";
    if (tracking && (tracking.misses >= 3 || Date.now() - tracking.since >= 900000)) {
      error = "uncertain";
      tracking = undefined;
    }
    this.state = { version, status, tracking, error };
    if (tracking) this.timer = setTimeout(this.refresh, 5000);
    this.notify?.();
  }
}
