export const noticeKinds = [
  "expiry",
  "trial",
  "device",
  "paid",
  "addon",
  "declined",
  "credit",
  "days",
] as const;
export type NoticeKind = (typeof noticeKinds)[number];
export type NoticeDefinition = {
  Text: string;
  Actions: string[];
  Variables: string[];
  Limit: number;
};
export type NoticeCatalog = Record<NoticeKind, NoticeDefinition>;
export type Template = { Text: string; Action?: string; Paused?: boolean };
export type NoticeSettings = {
  TrialHours?: number;
  ExpiryDays?: number;
  TrialRepeatHours?: number;
  ExpiryRepeatHours?: number;
  ExpiryScope?: "all" | "paid" | "trial";
  ReferralPercent?: number;
  ReferralDays?: number;
  Templates?: Partial<Record<NoticeKind, Template>>;
};

export function usableCatalog(data?: NoticeCatalog): data is NoticeCatalog {
  return (
    !!data &&
    noticeKinds.every((k) => {
      const d = data[k];
      return (
        !!d &&
        typeof d.Text === "string" &&
        Array.isArray(d.Variables) &&
        Array.isArray(d.Actions) &&
        !!d.Actions.length &&
        Number.isInteger(d.Limit) &&
        d.Limit > 0
      );
    })
  );
}

export function templateFor(
  settings: NoticeSettings,
  defs: NoticeCatalog,
  key: NoticeKind,
) {
  const base = defs[key];
  const custom = settings.Templates?.[key];
  return {
    Text: custom?.Text ?? base.Text,
    Action: custom?.Action || base.Actions[0],
    Paused:
      !!custom?.Paused ||
      (key === "trial" && settings.TrialHours === 0) ||
      (key === "expiry" && settings.ExpiryDays === 0),
  };
}
export function changeTemplate(
  settings: NoticeSettings,
  defs: NoticeCatalog,
  key: NoticeKind,
  patch: Partial<Template>,
): NoticeSettings {
  const t = { ...templateFor(settings, defs, key), ...patch };
  const updated = {
    ...settings,
    Templates: { ...settings.Templates, [key]: t },
  };
  if (!t.Paused) {
    if (key === "trial" && settings.TrialHours === 0) updated.TrialHours = 24;
    if (key === "expiry" && settings.ExpiryDays === 0) updated.ExpiryDays = 3;
  }
  return updated;
}

export function changeDelay(
  settings: NoticeSettings,
  defs: NoticeCatalog,
  key: "trial" | "expiry",
  amount: number,
): NoticeSettings {
  // A legacy zero interval also means paused. Preserve that state before
  // replacing the interval so only the explicit toggle resumes delivery.
  const current = templateFor(settings, defs, key);
  const next = current.Paused
    ? changeTemplate(settings, defs, key, { Paused: true })
    : settings;
  return { ...next, [key === "trial" ? "TrialHours" : "ExpiryDays"]: amount };
}

export function validTemplate(text: string, d: NoticeDefinition) {
  if (!text.trim() || Array.from(text).length > d.Limit || text.includes("\0"))
    return false;
  const literal = text.replace(/\{([^{}]*)\}/g, (token, key) =>
    d.Variables.includes(key) ? "" : token,
  );
  return !/[{}]/.test(literal);
}

export function fillExample(text: string, values: Record<string, string>) {
  return text.replace(/\{([^{}]*)\}/g, (token, key) =>
    Object.hasOwn(values, key) ? values[key] : token,
  );
}

export function schedule(data: NoticeSettings, key: "trial" | "expiry") {
  const end = key === "expiry";
  const delay = end ? data.ExpiryDays || 3 : data.TrialHours || 24;
  const gap = (end ? data.ExpiryRepeatHours : data.TrialRepeatHours) ?? 24;
  const start = end ? 0 : delay;
  const count =
    gap === 0 ? 1 : end ? Math.min(3, Math.ceil((delay * 24) / gap)) : 3;
  return {
    delay,
    gap,
    hours: Array.from({ length: count }, (_, i) => start + gap * i),
  };
}
