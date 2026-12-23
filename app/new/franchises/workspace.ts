import { useEffect, useState } from "react";
import { partner, reference, validPayout } from "./commerce";
import {
  api,
  FranchiseError,
  lostAccess,
  normalize,
  type Catalog,
  type Config,
  type Item,
  type List,
  type Overview,
  type Payload,
  type Preview,
  type Report,
  type Summary,
} from "./model";

export type Text = (ru: string, en: string) => string;

export function sameDomain(a: Config | undefined, b: Config) {
  return (
    !!a &&
    a.Domain === b.Domain &&
    a.Connection === b.Connection &&
    !!a.PartnerDomain === !!b.PartnerDomain
  );
}

export function canUploadArtwork(item: Item | undefined, config: Config) {
  return !!(
    item?.Bound &&
    config.Domain &&
    sameDomain(item.Draft, config) &&
    item.Draft.External === config.External
  );
}

export function previewURL(config: Config) {
  const b = config.Business;
  return (
    "/axottle-assets/franchise-preview.html#" +
    new URLSearchParams({
      brand: config.Name,
      logo: config.Logo,
      theme: b.Theme,
      accent: b.Accent,
      title: b.PageTitle || "",
      variation: String(b.ArtVariation ?? 0),
    }).toString()
  );
}

// Only an absent override inherits the project gateway. An explicit empty
// target means this server still needs its own gateway.
export function partnerDNS(edge: List["edge"], id?: string) {
  const targets = edge?.Targets;
  const override = !!id && !!targets && Object.hasOwn(targets, id);
  const address = override ? targets[id] : edge?.IP;
  const proof =
    id && edge?.TXT && Object.hasOwn(edge.TXT, id) ? edge.TXT[id] : "";
  const ip = typeof address === "string" ? address.trim() : "";
  return {
    ip,
    proof: typeof proof === "string" ? proof : "",
    pending: override && !ip,
  };
}

// A refreshed list may also contain newer revisions of unrelated services.
// Only copy the verified owner's records into the current draft snapshot.
export function replaceDNS(
  edge: List["edge"],
  id: string,
  next?: List["edge"],
) {
  if (!edge && !next) return;
  const TXT = { ...edge?.TXT };
  const Targets = { ...edge?.Targets };
  delete TXT[id];
  delete Targets[id];
  if (next?.TXT && Object.hasOwn(next.TXT, id)) TXT[id] = next.TXT[id];
  if (next?.Targets && Object.hasOwn(next.Targets, id))
    Targets[id] = next.Targets[id];
  return { IP: next?.IP ?? edge?.IP ?? "", TXT, Targets };
}

export const sections = [
  "overview",
  "plans",
  "merchants",
  "payouts",
  "domain",
  "telegram",
  "nodes",
  "history",
  "design",
  "audience",
] as const;
export const sectionNames = (t: Text) => [
  t("Обзор", "Overview"),
  t("Тарифы", "Plans"),
  t("Кассы", "Payments"),
  t("Выплаты", "Payouts"),
  t("Домен и сайт", "Website"),
  "Telegram",
  t("Ноды", "Nodes"),
  t("История", "History"),
  t("Оформление", "Design"),
  t("Аудитория", "Audience"),
];

export function selection(data: List, search: string) {
  const params = new URLSearchParams(search);
  const x = data.items.find((x) => x.ID === params.get("franchise"));
  const i =
    params.get("section") === "notifications"
      ? 9
      : sections.findIndex((k) => k === params.get("section"));
  return {
    x,
    tab: !x || i < 0 || (!data.canBill && [2, 3, 9].includes(i)) ? 0 : i,
  };
}
export function deliveryOffer(data: List, search: string) {
  const params = new URLSearchParams(search);
  const domain = params.get("delivery_domain")?.trim().toLowerCase();
  const connection = params.get("connection_id");
  if (
    !data.canBill ||
    !domain ||
    domain.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(
      domain,
    ) ||
    !connection ||
    params.getAll("delivery_domain").length !== 1 ||
    params.getAll("connection_id").length !== 1 ||
    !data.connections.some((c) => c.id === connection)
  )
    return;
  return { domain, connection };
}
export function workspaceURL(
  href: string,
  id: string | undefined,
  tab: number,
  keepOffer = false,
) {
  const url = new URL(href);
  if (!keepOffer && url.searchParams.has("delivery_domain")) {
    url.searchParams.delete("delivery_domain");
    url.searchParams.delete("connection_id");
  }
  if (id) {
    url.searchParams.set("franchise", id);
    url.searchParams.set("section", sections[tab] || sections[0]);
  } else {
    url.searchParams.delete("franchise");
    url.searchParams.delete("section");
  }
  return url.href;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new FranchiseError(0);
}
const text = (value: unknown) => typeof value === "string";
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
function rows<T>(xs: T[] | null, valid: (x: T) => boolean) {
  return xs === null || (Array.isArray(xs) && xs.every((x) => !!x && valid(x)));
}
export function readItem(x: Item, pid: string) {
  check(
    x?.ID &&
      typeof x.ID === "string" &&
      x.ID !== "new" &&
      (!x.Project || x.Project === pid) &&
      count(x.Revision) &&
      x.Revision > 0 &&
      count(x.Published) &&
      x.Published <= x.Revision &&
      typeof x.Running === "boolean" &&
      (x.HasToken == null || typeof x.HasToken === "boolean") &&
      (x.Username == null ||
        (text(x.Username) && /^[A-Za-z0-9_]{0,64}$/.test(x.Username))) &&
      (x.Last == null || text(x.Last)) &&
      text(x.Draft?.Name),
  );
  const d = normalize(x.Draft);
  check(
    [d.Domain, d.Node, d.Connection, d.Support, d.External, d.Logo].every(
      text,
    ) &&
      Array.isArray(d.Plans) &&
      [...d.Plans, ...(d.Trial ? [d.Trial] : [])].every(
        (p) =>
          !!p &&
          text(p.Name) &&
          Array.isArray(p.Squads) &&
          Array.isArray(p.Extra),
      ) &&
      Object.values(d.Screens).every(
        (sc) =>
          text(sc.Image) &&
          text(sc.Text) &&
          Array.isArray(sc.Buttons) &&
          sc.Buttons.every((b) => text(b.Action) && text(b.Label)),
      ),
  );
  return { ...x, Draft: d };
}
export function readList(v: List, pid: string): List {
  check(
    typeof v?.canBill === "boolean" &&
      Array.isArray(v.items) &&
      new Set(v.items.map((x) => x.ID)).size === v.items.length &&
      Array.isArray(v.defaults?.Plans) &&
      v.defaults?.About &&
      v.defaults?.Help &&
      rows(
        v.nodes,
        (n) => text(n.ID) && text(n.Name) && typeof n.Ready === "boolean",
      ) &&
      rows(v.connections, (c) => text(c.id) && text(c.name)),
  );
  return {
    ...v,
    items: v.items.map((x) => readItem(x, pid)),
    connections: v.connections || [],
    nodes: v.nodes || [],
    icons: v.icons || {},
    zones: v.zones || {},
  };
}
function summaryFields(s: Overview | Summary) {
  return (
    text(s?.ID) &&
    [s.Clients, s.NewClients, s.FirstOrders, s.Active, s.RUB, s.XTR].every(
      count,
    ) &&
    rows(
      s.Balances,
      (b) =>
        partner(b.Beneficiary) &&
        ["RUB", "XTR"].includes(b.Currency) &&
        [b.Earned, b.Waiting, b.Reserved, b.Paid].every(count) &&
        Number.isSafeInteger(b.Available) &&
        b.Available === b.Earned - b.Waiting - b.Paid - b.Reserved,
    )
  );
}
export function readOverview(v: { summaries: Overview[] }, list: List) {
  const ids = new Set(list.items.map((x) => x.ID));
  check(
    Array.isArray(v.summaries) &&
      v.summaries.length === ids.size &&
      v.summaries.every(
        (s) => summaryFields(s) && count(s.Pending) && ids.delete(s.ID),
      ),
  );
  return new Map(v.summaries.map((s) => [s.ID, s]));
}
export function readSummary(v: { summary: Summary }, id: string) {
  const s = v.summary;
  check(
    s?.ID === id &&
      summaryFields(s) &&
      rows(
        s.Merchants,
        (m) =>
          ["cardlink", "rollypay", "cryptobot"].includes(m.Provider) &&
          typeof m.Enabled === "boolean" &&
          text(m.Shop) &&
          (m.Provider === "cardlink" ? reference.test(m.Shop) : m.Shop === ""),
      ) &&
      new Set(s.Merchants?.map((m) => m.Provider)).size ===
        (s.Merchants?.length || 0) &&
      rows(s.Payouts, validPayout),
  );
  return s;
}
export function readReport(v: { report: Report }) {
  const r = v.report;
  check(
    r &&
      rows(
        r.Days,
        (d) =>
          text(d.Day) &&
          [d.New, d.Orders, d.Stars, d.Trials, d.RUB].every(count),
      ) &&
      rows(
        r.History ?? null,
        (h) => count(h.Revision) && text(h.At) && text(h.Action),
      ) &&
      rows(
        r.Orders,
        (o) =>
          text(o.ID) &&
          !!o.ID &&
          text(o.Status) &&
          ["RUB", "XTR", "TRIAL"].includes(o.Currency) &&
          count(o.Amount) &&
          count(o.Returned) &&
          o.Returned <= o.Amount,
      ),
  );
  return {
    Days: r.Days || [],
    Orders: r.Orders || [],
    History: r.History || [],
  };
}
export function readCatalog(v: { catalog: Catalog }) {
  const c = v.catalog;
  const valid = (x: Catalog["Internal"][number]) =>
    text(x.uuid) && text(x.name);
  check(c && rows(c.Internal, valid) && rows(c.External, valid));
  return { Internal: c.Internal || [], External: c.External || [] };
}
export const validBotToken = (value: string) =>
  /^[0-9]{5,16}:[A-Za-z0-9_-]{30,80}$/.test(value.trim());
export type Verification = { at: string } | { error: [string, string] };
export function verifiedAt(
  reply: Payload,
  pid: string,
  item: Item,
  provider: string,
) {
  const at = reply.checked_at;
  check(
    reply.project === pid &&
      reply.canBill === true &&
      reply.accepted === true &&
      !reply.error &&
      reply.ok !== false &&
      reply.success !== false &&
      reply.ID === item.ID &&
      reply.Revision === item.Revision &&
      reply.Provider === provider &&
      typeof at === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(
        at,
      ) &&
      Date.parse(at) > 0 &&
      new Date(at.slice(0, 10)).toISOString().slice(0, 10) === at.slice(0, 10),
  );
  return at;
}
export function checkMerchant(
  previous: Item,
  latest: Item | undefined,
  summary: Summary,
  input: Payload,
) {
  const saved = summary.Merchants?.find((m) => m.Provider === input.Provider);
  check(
    latest?.ID === previous.ID &&
      !latest.Deleting &&
      latest.Revision === previous.Revision + 1 &&
      summary.ID === previous.ID &&
      saved &&
      saved.Enabled === input.Enabled &&
      saved.Shop === input.Shop,
  );
  return latest;
}
export function checkReply(
  action: string,
  v: Item,
  pid: string,
  previous?: Item,
  tokenSent = false,
) {
  const x = readItem(v, pid);
  check(
    (previous ? previous.ID === x.ID : action === "save") &&
      x.Revision === (previous?.Revision || 0) + (action === "bind" ? 0 : 1),
  );
  if (action === "publish" || tokenSent)
    check(x.HasToken === true && !!x.Username);
  if (action === "save")
    check(
      x.Running === !!previous?.Running &&
        x.Published === (previous?.Published || 0),
    );
  if (action === "publish") check(x.Running && x.Published === x.Revision);
  if (action === "pause") check(!x.Running);
  if (action === "bind") check(x.Bound);
  if (action === "provision") check(x.Draft.External);
  return x;
}
export function deletionPlan(v: Preview, item: Item) {
  check(
    v?.Name === item.Draft.Name &&
      text(v.Digest) &&
      v.Digest &&
      [
        v.Clients,
        v.Orders,
        v.Access,
        v.Active,
        v.Photos,
        v.Pages,
        v.Squads,
      ].every(count) &&
      [v.Resources, v.Hosts, v.DNS].every((xs) => rows(xs, text)),
  );
  return v;
}

export function botState(x: Item, now: number) {
  if (x.Deleting) return "deleting";
  if (!x.Running) return x.Published ? "paused" : "draft";
  if (x.Fault) return "fault";
  if (!x.Last) return "waiting";
  const age = now - Date.parse(x.Last);
  return age >= -5000 && age < 75000 ? "online" : "stale";
}
export function useClock(iso?: string) {
  const [stamp, setStamp] = useState(() => Date.now());
  const [origin, reset] = useState(() => ({ iso, at: stamp }));
  useEffect(() => {
    const at = Date.now();
    reset({ iso, at });
    setStamp(at);
    const tick = () => {
      if (!document.hidden) setStamp(Date.now());
    };
    const timer = setInterval(tick, 10000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [iso]);
  const server = Date.parse(iso || "");
  return Number.isFinite(server)
    ? server + (origin.iso === iso ? Math.max(stamp - origin.at, 0) : 0)
    : stamp;
}

// A completed read is reusable within one revision. Hiding an unfinished view
// cancels the request. Stale data is excluded before effects run on a new key.
export function useReading<T, R>(
  pid: string,
  path: string,
  enabled: boolean,
  version: string | number,
  parse: (raw: T) => R,
  onDenied: () => void,
) {
  const [attempt, retry] = useState(0);
  const key = JSON.stringify([pid, path, version, attempt]);
  const [result, store] = useState<{
    key: string;
    data?: R;
    failed: boolean;
  }>();
  const current = result?.key === key ? result : undefined;
  useEffect(() => {
    if (!enabled || current) return;
    const c = new AbortController();
    void api<T>(pid, path, undefined, c.signal)
      .then((raw) => {
        if (!c.signal.aborted) store({ key, data: parse(raw), failed: false });
      })
      .catch((e) => {
        if (c.signal.aborted) return;
        if (lostAccess(e)) onDenied();
        else store({ key, failed: true });
      });
    return () => c.abort();
  }, [key, enabled, current, onDenied]);
  return {
    data: current?.data,
    failed: !!current?.failed,
    loading: enabled && !current,
    retry: () => retry((n) => n + 1),
    seed: (nextVersion: string, data: R) =>
      store({
        key: JSON.stringify([pid, path, nextVersion, attempt]),
        data,
        failed: false,
      }),
  };
}

export function readySteps(
  list: List,
  item: Item | undefined,
  c: Config,
  summary: Summary | undefined,
  t: Text,
) {
  const plans = [...c.Plans, ...(c.Trial ? [c.Trial] : [])];
  const ok =
    plans.length > 0 &&
    plans.every((p) => p.Name.trim() && p.Squads.length) &&
    c.Plans.every((p) => (p.Kopecks || 0) > 0);
  const steps = [
    {
      tab: 0,
      ok: !!c.Name.trim() && /^https:\/\/\S+/.test(c.Support),
      label: t("Название и поддержка", "Name and support"),
    },
    {
      tab: 0,
      ok:
        !!c.Connection &&
        !!c.External &&
        list.connections.some((x) => x.id === c.Connection),
      label: t("Remnawave и внешний сквад", "Remnawave and external squad"),
    },
    {
      tab: 6,
      ok: list.nodes.some((n) => n.ID === c.Node && n.Ready),
      label: t("Готовая нода", "Available node"),
    },
    {
      tab: 5,
      ok: !!item?.HasToken,
      label: t("Токен Telegram", "Telegram token"),
    },
    { tab: 1, ok: !!ok, label: t("Тарифы и сквады", "Plans and squads") },
  ];
  if (c.Plans.length || c.Domain)
    steps.push({
      tab: 4,
      ok:
        !!c.Domain &&
        !!item?.Bound &&
        item.Draft.Domain === c.Domain &&
        item.Draft.External === c.External,
      label: t("Привязка домена", "Domain binding"),
    });
  if (list.canBill && c.Plans.some((p) => !!p.Kopecks))
    steps.push({
      tab: 2,
      ok: !!summary?.Merchants?.some((m) => m.Enabled),
      label: t("Приём платежей", "Accept payments"),
    });
  return steps;
}
export function message(e: unknown, t: Text) {
  if (!(e instanceof FranchiseError))
    return t(
      "Проверьте соединение и повторите запрос.",
      "Check your connection and try again.",
    );
  if (e.status === 409)
    return t(
      "Версия изменилась. Сверьте настройки перед повтором.",
      "Version changed. Check the latest settings before retrying.",
    );
  if (e.reason === "invoices")
    return t(
      "Завершите сверку выставленных счетов перед заменой ключа.",
      "Reconcile outstanding invoices before replacing the key.",
    );
  if (e.reason === "merchant")
    return t(
      "Проверьте ключ и ID магазина. Убедитесь, что они не привязаны к другой франшизе.",
      "Check the key and shop ID. Make sure another franchise is not using them.",
    );
  if (e.reason === "bot_webhook")
    return t(
      "У бота подключён webhook. Отключите его в прежней интеграции, чтобы панель могла получать сообщения.",
      "A webhook is active. Disconnect it from the previous integration so the panel can receive messages.",
    );
  if (e.reason === "bot_identity")
    return t(
      "Telegram не подтвердил привязку бота. Проверьте токен этого бота в BotFather.",
      "Telegram could not verify the linked bot. Check its token in BotFather.",
    );
  if (e.reason === "bot_unavailable")
    return t(
      "Telegram не подтвердил доступ. Проверьте токен в BotFather или повторите попытку позже.",
      "Telegram could not confirm access. Check the token in BotFather or try again later.",
    );
  if (e.reason === "merchant_denied")
    return t(
      "Касса не подтвердила доступ. Проверьте сохранённый ключ и его права.",
      "The provider did not grant access. Check the saved key and its permissions.",
    );
  if (e.reason === "merchant_unavailable")
    return t(
      "Не удалось подтвердить ответ кассы. Повторите проверку позже.",
      "The provider is unavailable. Try again later.",
    );
  if (e.reason === "not_configured")
    return t(
      "Нет сохранённых данных для проверки. Обновите настройки.",
      "No saved credentials to test. Refresh your settings.",
    );
  if (e.reason === "token")
    return t(
      "Проверьте токен BotFather и принадлежность бота.",
      "Check the BotFather token and bot identity.",
    );
  if (e.reason === "squad")
    return t(
      "Проверьте подключение Remnawave и доступные сквады.",
      "Check Remnawave and available squads.",
    );
  if (e.reason === "plans")
    return t(
      "Проверьте тарифы, лимиты и правила скидок.",
      "Check plans, limits and discount rules.",
    );
  if (e.reason === "node")
    return t(
      "Проверьте готовность ноды и её агента.",
      "Check the node and its agent.",
    );
  if (e.reason === "domain")
    return t(
      "Проверьте домен, DNS и ссылки HTTPS.",
      "Check the domain, DNS and HTTPS links.",
    );
  return e.status === 422 || e.status === 400
    ? t(
        "Сервер отклонил параметры. Проверьте поля и условия операции.",
        "Request rejected. Check inputs and operation requirements.",
      )
    : t(
        "Ответ панели не подтверждён. Обновите данные.",
        "Could not verify the response. Refresh the data.",
      );
}

export type ServiceStatus = Pick<List, "canBill" | "now" | "nodes"> & {
  items: Pick<
    Item,
    "ID" | "Revision" | "Published" | "Running" | "Last" | "Fault" | "Deleting"
  >[];
};

// Status has no draft. A heartbeat may update the observation for a known
// revision, but cannot authorize a write to a version we have never loaded.
export function mergeStatus(source: List, v: ServiceStatus) {
  if (v?.canBill === false && source.canBill) throw new FranchiseError(403);
  check(
    typeof v?.canBill === "boolean" &&
      Number.isFinite(Date.parse(v.now || "")) &&
      Array.isArray(v.nodes) &&
      rows(
        v.nodes,
        (x) =>
          text(x.ID) &&
          text(x.Name) &&
          typeof x.Ready === "boolean" &&
          typeof x.Bots === "boolean",
      ) &&
      Array.isArray(v.items) &&
      rows(
        v.items,
        (x) =>
          text(x.ID) &&
          count(x.Revision) &&
          x.Revision > 0 &&
          count(x.Published) &&
          x.Published <= x.Revision &&
          typeof x.Running === "boolean" &&
          (x.Deleting == null || typeof x.Deleting === "boolean") &&
          (x.Fault == null || text(x.Fault)) &&
          (x.Last == null || text(x.Last)),
      ),
  );
  const rowsByID = new Map(v.items.map((x) => [x.ID, x]));
  check(rowsByID.size === v.items.length);
  const stale = new Set<string>();
  const items = source.items.map((previous) => {
    const row = rowsByID.get(previous.ID);
    if (
      !row ||
      row.Revision !== previous.Revision ||
      !!previous.Deleting !== !!row.Deleting ||
      row.Published !== previous.Published ||
      row.Running !== previous.Running
    ) {
      stale.add(previous.ID);
      return previous;
    }
    return { ...previous, Last: row.Last, Fault: row.Fault };
  });
  const changed =
    stale.size > 0 ||
    v.items.length !== items.length ||
    v.canBill !== source.canBill;
  return {
    source,
    stale,
    changed,
    list: { ...source, now: v.now, nodes: v.nodes, items },
  };
}
