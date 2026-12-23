import type { Business, Plan, Summary } from "./model";

export type Payout = NonNullable<Summary["Payouts"]>[number];
export type Entry = Payout & {
  Service: string;
  Name: string;
  Bot: string;
  Revision: number;
};
export type PayoutPage = { Items: Entry[]; Pending: number; Total: number };
export type Filter = "reserved" | "paid" | "cancelled";
export type Decision = "settle" | "cancel";
export const reference = /^[A-Za-z0-9_-]{1,128}$/;
export const partner = (v: string) =>
  typeof v === "string" &&
  /^[1-9]\d*$/.test(v) &&
  Number.isSafeInteger(Number(v));
export const contactLink = (v?: string) =>
  v && /^@[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(v)
    ? "https://t.me/" + v.slice(1)
    : "";
const amount = (n: number) => Number.isSafeInteger(n) && n >= 0;

// Parse the integral and fractional parts separately. Never silently round an invalid price.
export function units(input: string, scale = 1): number | undefined {
  const match = input.trim().match(/^(\d+)(?:[.,](\d{0,2}))?$/);
  if (!match || (scale === 1 && match[2] !== undefined)) return;
  const value =
    Number(match[1]) * scale + Number((match[2] || "").padEnd(2, "0"));
  if (amount(value)) return value;
}

export function preview(b: Business, p: Plan, percent: number) {
  const price = p.Kopecks ?? 0;
  const rate = b.Partner ? (p.PartnerRate ?? b.Rate) : 0;
  if (
    !amount(price) ||
    !price ||
    price > 100000000 ||
    !amount(rate) ||
    rate > 10000 ||
    (b.Partner && !partner(b.Partner)) ||
    (!b.Partner && p.PartnerRate != null) ||
    !amount(b.MaxDiscount) ||
    b.MaxDiscount > 99 ||
    !amount(b.Floor) ||
    !amount(b.Budget)
  )
    return { problem: "invalid" } as const;
  if (!amount(percent) || percent > b.MaxDiscount)
    return { problem: "limit" } as const;
  if (b.Partner && percent * 100 > rate) return { problem: "share" } as const;
  const discount = Math.floor((price * percent) / 100);
  if (percent && !discount) return { problem: "rounding" } as const;
  const paid = price - discount;
  if (paid < b.Floor) return { problem: "floor" } as const;
  if (b.Budget && discount > b.Budget) return { problem: "budget" } as const;
  const share = b.Partner ? Math.floor((price * rate) / 10000) - discount : 0;
  return { paid, partner: share, platform: paid - share, discount } as const;
}

export function validPayout(p: Payout) {
  return (
    typeof p?.ID === "string" &&
    reference.test(p.ID) &&
    partner(p.Beneficiary) &&
    ["reserved", "paid", "cancelled"].includes(p.State) &&
    ["RUB", "XTR"].includes(p.Currency) &&
    amount(p.Amount) &&
    p.Amount > 0 &&
    typeof p.Reference === "string" &&
    (p.Contact == null || typeof p.Contact === "string") &&
    typeof p.Created === "string" &&
    Number.isFinite(Date.parse(p.Created))
  );
}

export function parsePayouts(p: PayoutPage, filter: Filter, page: number) {
  if (
    !Array.isArray(p?.Items) ||
    !amount(p.Pending) ||
    !amount(p.Total) ||
    (filter === "reserved" && p.Pending !== p.Total) ||
    p.Items.length !== Math.max(0, Math.min(10, p.Total - page * 10)) ||
    p.Items.some(
      (row) =>
        !validPayout(row) ||
        row.State !== filter ||
        typeof row.Service !== "string" ||
        !reference.test(row.Service) ||
        !amount(row.Revision) ||
        !row.Revision ||
        typeof row.Name !== "string" ||
        typeof row.Bot !== "string",
    ) ||
    new Set(p.Items.map((row) => row.Service + ":" + row.ID)).size !==
      p.Items.length
  )
    throw Error("invalid_payouts");
  return p;
}

export function matches(a: Payout, b: Payout) {
  return (
    a.ID === b.ID &&
    a.State === b.State &&
    a.Amount === b.Amount &&
    a.Currency === b.Currency &&
    a.Beneficiary === b.Beneficiary &&
    a.Contact === b.Contact &&
    a.Reference === b.Reference &&
    a.Created === b.Created
  );
}

export type LoadPage = (
  filter: Filter,
  page: number,
  signal: AbortSignal,
) => Promise<PayoutPage>;
type Write = (
  decision: Decision,
  body: { ID: string; Payment: string; Revision: number },
  signal: AbortSignal,
) => Promise<boolean>;

// A modal may outlive the snapshot it was opened from. Re-check the exact reservation before committing.
export async function resolvePayout(
  read: LoadPage,
  write: Write,
  entry: Entry,
  action: Decision,
  page: number,
  signal: AbortSignal,
) {
  const fresh = await read("reserved", page, signal);
  signal.throwIfAborted();
  const same = fresh.Items.find(
    (x) => x.Service === entry.Service && matches(x, entry),
  );
  if (
    !same ||
    same.Revision !== entry.Revision ||
    same.Name !== entry.Name ||
    same.Bot !== entry.Bot
  )
    return "stale";
  const accepted = await write(
    action,
    { ID: entry.Service, Payment: entry.ID, Revision: entry.Revision },
    signal,
  );
  signal.throwIfAborted();
  return accepted ? action : "unknown";
}
