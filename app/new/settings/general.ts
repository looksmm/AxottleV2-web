import { APIError, request } from "@/lib/api";
import { productName } from "@/lib/brand";

export const keys = ["panel.name", "panel.language", "panel.timezone"] as const;
export type Field = typeof keys[number];
type Values = Record<Field, string>;
type Edits = Partial<Values>;
const defaults: Values = { "panel.name": productName, "panel.language": "ru", "panel.timezone": "UTC" };
const endpoint = "settings/general";

type Snapshot = {
  saved: Values | null;
  form: Values;
  conflicts: Field[];
  busy: "reading" | "saving" | "";
  error: "load" | "denied" | "invalid" | "";
  notice: "saved" | "matched" | "changed" | "unconfirmed" | "";
  checking: boolean;
  canEdit: boolean;
  presentationError: boolean;
};

function decode(response: unknown, written?: Edits): Values {
  const values = (response as { settings?: Record<string, unknown> })?.settings;
  if (!values || typeof values !== "object" || Array.isArray(values)) throw Error();
  const next = { ...defaults };
  for (const key of keys) {
    const value = values[key];
    // An absent preference uses the built-in default on GET. It cannot
    // acknowledge an explicit write, even if the new value is that default.
    if (written?.[key] !== undefined && value !== written[key]) throw Error();
    if (value !== undefined) {
      if (typeof value !== "string") throw Error();
      next[key] = value;
    }
  }
  return next;
}

export function changes(state: Snapshot) {
  return keys.filter(key => state.saved && state.form[key] !== state.saved[key]);
}

export function invalidField(state: Snapshot) {
  for (const key of changes(state)) {
    const value = state.form[key];
    if (key === "panel.name" && (!value.trim() || /[\r\n]/.test(value) || new TextEncoder().encode(value).length > 120)) return key;
    if (key === "panel.language" && value !== "ru" && value !== "en") return key;
    if (key === "panel.timezone") {
      if (!value || value === "Local") return key;
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
      } catch {
        return key;
      }
    }
  }
}

// The page owns one editor per operator and permission set. Only the mounted
// General tab subscribes. Its draft and any submitted PATCH outlive tab switches.
export class GeneralEditor {
  private state: Snapshot;
  private notify?: () => void;
  private read?: AbortController;
  private verify?: { reason: "changed" | "unconfirmed"; settings: Edits };

  constructor(private canView: boolean, private mayEdit: boolean, private refreshPresentation: () => Promise<void>) {
    this.state = {
      saved: null, form: defaults, conflicts: [], canEdit: canView && mayEdit,
      error: canView ? "" : "denied", notice: "", busy: "", checking: false, presentationError: false,
    };
  }

  snapshot = () => this.state;

  subscribe = (notify: () => void) => {
    this.notify = notify;
    this.refresh();
    return () => {
      this.notify = undefined;
      if (this.read) {
        this.read.abort();
        this.read = undefined;
        this.set({ busy: "" });
      }
    };
  };

  private set(patch: Partial<Snapshot>) {
    this.state = { ...this.state, ...patch };
    this.notify?.();
  }

  private denied() {
    this.verify = undefined;
    this.set({ saved: null, form: defaults, conflicts: [], canEdit: false, busy: "",
      error: "denied", notice: "", checking: false, presentationError: false });
  }

  private applyPresentation() {
    void this.refreshPresentation().catch(() => {
      if (this.state.saved) this.set({ presentationError: true });
    });
  }

  private permission(data: unknown) {
    const allowed = (data as { can_manage?: unknown })?.can_manage;
    const canEdit = this.mayEdit && (allowed === undefined ? this.state.canEdit : allowed === true);
    // Drop a revoked draft even when the response cannot acknowledge a write.
    if (!canEdit) {
      this.verify = undefined;
      this.set({ canEdit, form: this.state.saved ?? defaults, conflicts: [], checking: false, notice: "" });
    }
    return canEdit;
  }

  refresh = async () => {
    if (!this.notify || !this.canView || this.state.busy) return;
    const controller = new AbortController();
    this.read = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    this.set({ busy: "reading" });
    try {
      const data = await request(endpoint, { project: "", signal: controller.signal });
      if (controller !== this.read) return;
      const canEdit = this.permission(data);
      const saved = decode(data);
      const old = this.state;
      const form = { ...saved };
      const conflicts: Field[] = [];
      for (const key of changes(old)) {
        if (saved[key] === old.form[key]) continue;
        form[key] = old.form[key];
        if (old.conflicts.includes(key) || old.saved?.[key] !== saved[key]) conflicts.push(key);
      }
      const pending = this.verify;
      const matched = pending && keys.every(k => pending.settings[k] === undefined || pending.settings[k] === saved[k]);
      this.verify = undefined;
      this.set({ saved, form, conflicts, canEdit, busy: "", checking: false, error: "", presentationError: false,
        notice: matched ? "matched" : pending?.reason ?? "" });
      if (matched || old.presentationError || (old.saved && keys.some(k => old.saved?.[k] !== saved[k])))
        this.applyPresentation();
    } catch (e) {
      if (controller !== this.read) return;
      if (e instanceof APIError && [401, 403].includes(e.status)) this.denied();
      else this.set({ busy: "", error: "load" });
    } finally {
      clearTimeout(timeout);
      if (controller === this.read) this.read = undefined;
    }
  };

  private editable() {
    const s = this.state;
    return !!this.notify && s.canEdit && !!s.saved && !s.busy && !s.checking && s.error !== "load";
  }

  update(key: Field, value: string) {
    if (!this.editable() || this.state.conflicts.includes(key)) return;
    this.set({ form: { ...this.state.form, [key]: value }, error: "", notice: "" });
  }

  resolve(key: Field, mine: boolean) {
    const { saved, form, conflicts } = this.state;
    if (!this.editable() || !saved || !conflicts.includes(key)) return;
    this.set({ form: mine ? form : { ...form, [key]: saved[key] },
      conflicts: conflicts.filter(k => k !== key), notice: "" });
  }

  reset = () => {
    if (this.editable() && this.state.saved)
      this.set({ form: this.state.saved, conflicts: [], notice: "", error: "" });
  };

  save = async () => {
    const s = this.state;
    const changed = changes(s);
    if (!this.editable() || !s.saved || !changed.length || s.conflicts.length || invalidField(s)) return;
    const settings: Edits = {}, expected: Edits = {};
    for (const key of changed) {
      settings[key] = s.form[key];
      expected[key] = s.saved[key];
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    this.set({ busy: "saving", error: "", notice: "" });
    try {
      const data = await request(endpoint, { method: "PATCH", project: "", body: { settings, expected },
        signal: controller.signal });
      const canEdit = this.permission(data);
      const saved = decode(data, settings);
      this.set({ saved, canEdit, form: saved, busy: "", notice: "saved", presentationError: false });
      this.applyPresentation();
    } catch (e) {
      const status = e instanceof APIError ? e.status : 0;
      if (status === 401 || status === 403) this.denied();
      else if (status === 400) this.set({ busy: "", error: "invalid" });
      else {
        if (this.state.canEdit) this.verify = { settings, reason: status === 409 ? "changed" : "unconfirmed" };
        this.set({ busy: "", checking: true });
        await this.refresh();
      }
    } finally {
      clearTimeout(timeout);
    }
  };
}
