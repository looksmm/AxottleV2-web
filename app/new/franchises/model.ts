import type { MarkFont } from "@/components/new/franchise-art/renderer";
import type { NoticeCatalog, NoticeSettings } from "./notices";

export type Plan = {
  Product?: string;
  Name: string;
  Days: number;
  GB: number;
  ExtraGB: number;
  Description?: string;
  Kopecks?: number;
  PartnerRate?: number;
  Devices: number;
  Stars: number;
  Squads: string[];
  Extra: string[];
};
export type ButtonItem = {
  Label: string;
  Icon: string;
  Action: string;
  Pair: boolean;
};
export type Screen = {
  ArtScene?: string;
  Text: string;
  Image: string;
  ImageVersion: string;
  Buttons: ButtonItem[];
};
export type Business = {
  Partner: string;
  Personal?: { Chat: string; Percent: number; Until: string }[];
  Rate: number;
  Hold: number;
  Floor: number;
  Budget: number;
  MaxDiscount: number;
  PromoPercent: number;
  PromoUses: number;
  Promo: string;
  Theme: string;
  PageTitle?: string;
  BrandMark?: string;
  BrandFont?: MarkFont;
  ArtVariation?: number;
  Accent: string;
};
export type Cabinet = {
  Enabled: boolean;
  ExtraName: string;
  TrafficSquads?: string[];
  SeatPrice: number;
  MaxDevices: number;
  Packs: { GB: number; Kopecks: number }[];
  DiscountExtras: boolean;
  Methods: Record<string, string[]>;
};
export type Defaults = {
  Plans: Plan[];
  Trial: Plan;
  Cabinet: Cabinet;
  About: Screen;
  Help: Screen;
  Privacy: string;
  Agreement: string;
};
export type Config = {
  Notifications?: NoticeSettings;
  Cabinet?: Cabinet;
  Privacy?: string;
  Agreement?: string;
  PartnerDomain?: boolean;
  Name: string;
  Node: string;
  Domain: string;
  External: string;
  Connection: string;
  Support: string;
  Logo: string;
  BotAvatar?: string;
  Favicon?: string;
  Trial: Plan | null;
  Plans: Plan[];
  Icons: Record<string, string>;
  Screens: Record<string, Screen>;
  Business: Business;
};
export type Item = {
  DeviceHook?: boolean;
  Project?: string;
  ID: string;
  Draft: Config;
  LiveNode?: string;
  Revision: number;
  Published: number;
  Username: string;
  Bound: boolean;
  Running: boolean;
  HasToken: boolean;
  Deleting: boolean;
  Last: string | null;
  Fault: string;
};
export type List = {
  noticeTemplates?: NoticeCatalog;
  now?: string;
  items: Item[];
  defaults: Defaults;
  partnerIP?: string;
  nodes: { ID: string; Name: string; Ready: boolean; Bots: boolean }[];
  connections: { id: string; name: string }[];
  edge?: {
    IP: string;
    TXT: Record<string, string>;
    Targets?: Record<string, string>;
  };
  zones: Record<string, string[]>;
  icons: Record<string, { Name: string; ID: string; Glyph: string }>;
  canBill: boolean;
};
export type Catalog = {
  Internal: { uuid: string; name: string }[];
  External: { uuid: string; name: string }[];
};
export type Balance = {
  Beneficiary: string;
  Currency: string;
  Earned: number;
  Waiting: number;
  Reserved: number;
  Paid: number;
  Available: number;
};
export type Merchant = { Provider: string; Shop: string; Enabled: boolean };
export type Summary = {
  ID: string;
  Clients: number;
  NewClients: number;
  FirstOrders: number;
  Active: number;
  RUB: number;
  XTR: number;
  Balances: Balance[] | null;
  Merchants: Merchant[] | null;
  Payouts:
    | {
        ID: string;
        Beneficiary: string;
        Currency: string;
        Reference: string;
        Contact?: string;
        State: string;
        Amount: number;
        Created: string;
      }[]
    | null;
};
export type Overview = Omit<Summary, "Payouts" | "Merchants"> & {
  Pending: number;
};
export type Report = {
  Days: {
    Day: string;
    New: number;
    Orders: number;
    Stars: number;
    Trials: number;
    RUB: number;
  }[];
  Orders: {
    ID: string;
    Chat: number;
    Amount: number;
    Returned: number;
    CanDismiss?: boolean;
    Currency: string;
    Plan: string;
    Status: string;
    Detail: string;
    At: string;
    Provider: string;
  }[];
  History: { Revision: number; At: string; Action: string }[];
};
export type Preview = {
  Name: string;
  Digest: string;
  Clients: number;
  Orders: number;
  Access: number;
  Active: number;
  Squads: number;
  Pages: number;
  Photos: number;
  Resources: string[];
  Hosts: string[];
  DNS: string[];
};
export const money = (n: number, currency = "RUB", locale = "ru-RU") =>
  currency === "XTR"
    ? n.toLocaleString(locale) + " ★"
    : new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "RUB",
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      }).format(n / 100);
export const date = (s: string, locale = "ru-RU") =>
  Number.isFinite(Date.parse(s))
    ? new Date(s).toLocaleString(locale, {
        dateStyle: "short",
        timeStyle: "short",
      })
    : "—";
export const plan = (trial = false): Plan => ({
  Name: trial ? "Пробный период" : "Стандарт",
  Product: trial ? undefined : crypto.randomUUID(),
  Days: trial ? 7 : 30,
  Devices: trial ? 1 : 3,
  Stars: 0,
  Kopecks: 0,
  GB: 0,
  ExtraGB: 0,
  Squads: [],
  Extra: [],
});
export const screenNames: Record<string, string> = {
  new: "Новый клиент",
  account: "Моя подписка",
  active: "Подписчик",
  expired: "Срок истёк",
  about: "О сервисе",
  help: "Помощь",
};
export const actions: Record<string, string> = {
  privacy: "Конфиденциальность",
  agreement: "Соглашение",
  contact: "Написать в поддержку",
  renew: "Продлить подписку",
  trial: "Пробный период",
  account: "Моя подписка",
  buy: "Купить подписку",
  invite: "Пригласить друзей",
  about: "О сервисе",
  support: "Поддержка",
  home: "Главное меню",
  help: "Помощь",
};
const make = (Text: string, names: string[]): Screen => ({
  Text,
  Image: "",
  ImageVersion: "",
  Buttons: names.map((Action) => ({
    Action,
    Icon: "",
    Label: actions[Action],
    Pair: false,
  })),
});
export function preset(defaults: Defaults, source?: Config) {
  const ref = source?.Plans?.[0];
  const access = { Squads: ref?.Squads || [], Extra: ref?.Extra || [] };
  const d = structuredClone(defaults);
  return {
    Plans: d.Plans.map((p) => ({ ...p, ...access })),
    Trial: { ...d.Trial, ...access },
    Cabinet: {
      ...d.Cabinet,
      ...source?.Cabinet,
      Packs: d.Cabinet.Packs,
      SeatPrice: d.Cabinet.SeatPrice,
      MaxDevices: d.Cabinet.MaxDevices,
    },
  };
}
export function fresh(defaults?: Defaults): Config {
  const menu = ["invite", "about", "support"];
  return {
    Name: "",
    Node: "",
    Domain: "",
    Connection: "",
    External: "",
    Support: "",
    Logo: "",
    ...(defaults ? preset(defaults) : { Plans: [], Trial: null }),
    Privacy: defaults?.Privacy,
    Agreement: defaults?.Agreement,
    Icons: {},
    Screens: {
      new: make("Добро пожаловать в {service}, {name}!", ["trial", ...menu]),
      active: make("Ваша подписка действует до {date}.", [
        "account",
        "renew",
        ...menu,
      ]),
      expired: make("Срок подписки закончился {date}.", [
        "account",
        "renew",
        ...menu,
      ]),

      about: defaults?.About || make("{service}", ["help", "home"]),
      help:
        defaults?.Help || make("Свяжитесь с поддержкой.", ["support", "home"]),
    },
    Business: {
      Partner: "",
      Rate: 0,
      Hold: 7,
      Floor: 0,
      Budget: 0,
      MaxDiscount: 30,
      PromoPercent: 0,
      PromoUses: 0,
      Promo: "",
      Theme: "horizon",
      Accent: "",
    },
  };
}
export function normalize(raw: Config): Config {
  const d = structuredClone(raw);
  for (const key of [
    "Name",
    "Node",
    "Domain",
    "External",
    "Connection",
    "Support",
    "Logo",
  ] as const)
    d[key] ??= "";
  d.Icons ??= {};
  d.Screens ??= {};
  d.Plans ??= [];
  d.Business = { ...fresh().Business, ...(d.Business ?? { Theme: "" }) };
  for (const p of [...d.Plans, d.Trial])
    if (p) {
      p.Squads ??= [];
      p.Extra ??= [];
      p.Kopecks ??= 0;
    }
  delete d.Screens.servers;
  for (const sc of Object.values(d.Screens)) {
    sc.Text ??= "";
    sc.Image ??= "";
    sc.Buttons = (sc.Buttons || []).filter((b) => b.Action !== "servers");
  }
  if (d.Cabinet) {
    d.Cabinet.Methods ??= {};
    d.Cabinet.Packs ??= [];
  }
  return d;
}
export type Payload = Record<string, unknown>;
export class FranchiseError extends Error {
  constructor(
    public status: number,
    public reason = "",
  ) {
    super("Не удалось подтвердить ответ панели.");
  }
}

export const lostAccess = (e: unknown) =>
  e instanceof FranchiseError && (e.status === 401 || e.status === 403);

export async function api<T>(
  pid: string,
  path: string,
  body?: Payload,
  signal?: AbortSignal,
): Promise<T> {
  const limit = AbortSignal.timeout(body ? 90000 : 20000);
  const scope = signal ? AbortSignal.any([signal, limit]) : limit;
  scope.throwIfAborted();
  const r = await fetch("/api/v1/franchises" + (path ? "/" + path : ""), {
    method: body ? "POST" : "GET",
    headers: { "X-Axottle-Project": pid, "Content-Type": "application/json" },
    cache: "no-store",
    signal: scope,
    body: body ? JSON.stringify({ ...body, Project: pid }) : undefined,
  });
  const v = await r.json().catch(() => null);
  scope.throwIfAborted();
  if (!r.ok) {
    // Match known failure classes only. Never copy a gateway response or token into the UI.
    const msg = typeof v?.error === "string" ? v.error : "";
    // Older Core releases also return 422 on an unconfirmed database commit.
    if (r.status === 422 && msg === "Хранилище франшиз недоступно.")
      throw new FranchiseError(0);
    if (path === "audience") {
      const code = msg.startsWith("Проверьте канал")
        ? "channel"
        : msg.startsWith("Недостаточно средств")
          ? "balance"
          : msg.startsWith("Проверьте ID бота")
            ? "import"
            : msg.startsWith("Повтор начисления")
              ? "retryDays"
              : msg.startsWith("Данные изменились")
                ? "stale"
                : msg.startsWith("Проверьте текст")
                  ? "mail"
                  : "";
      throw new FranchiseError(r.status, code);
    }
    if (path === "merchant-check" || path === "bot-check") {
      const known = [
        "bot_identity",
        "bot_webhook",
        "bot_unavailable",
        "merchant_unavailable",
        "merchant_denied",
        "not_configured",
      ];
      throw new FranchiseError(
        r.status,
        known.includes(v?.reason) ? v.reason : "",
      );
    }
    const reason =
      path === "merchant"
        ? /Завершите сверку/.test(msg)
          ? "invoices"
          : "merchant"
        : /webhook/i.test(msg)
          ? "bot_webhook"
          : /токен|BotFather|Telegram API|Другой бот/i.test(msg)
            ? "token"
            : /сквад|Remnawave/i.test(msg)
              ? "squad"
              : /домен|DNS|сертификат|HTTPS/i.test(msg)
                ? "domain"
                : /тариф|скидк|промокод|процент/i.test(msg)
                  ? "plans"
                  : /нод|агент/i.test(msg)
                    ? "node"
                    : "";
    throw new FranchiseError(r.status, reason);
  }
  if (v?.project !== pid) throw new FranchiseError(0);
  if (
    v.canBill === false &&
    (body || /^(business|payouts|overview)(\?|$)/.test(path))
  )
    throw new FranchiseError(403);
  if (v.error || v.ok === false || v.success === false || v.accepted === false)
    throw new FranchiseError(0);
  return v;
}
