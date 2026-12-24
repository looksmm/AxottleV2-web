import { useEffect, useState } from "react";
import { FranchiseError, type Payload } from "./model";
import type { Text } from "./workspace";

export type RequestData = <T>(
  action: string,
  params?: Payload,
  signal?: AbortSignal,
) => Promise<T>;
export type Filter = {
  Search?: string;
  Group?: string;
  IDs?: number[];
  Parent?: number;
  Days?: number;
  Sort?: string;
};
export type User = {
  chat: number;
  name: string;
  username: string;
  joined: string;
  seen: string;
  expires?: string;
  plan?: string;
  online?: boolean | null;
  vpn_seen?: string;
  status?: string;
  synced?: string;
  ref?: number;
  invites: number;
  rate?: number | null;
  blocked: boolean;
  banned: boolean;
  reminders_off: boolean;
  trial: boolean;
  first_paid?: string;
};
export type People = {
  all: number;
  rows: User[];
  total: number;
  active: number;
  online: number;
  verified: number;
  synced?: string;
};
export const groups = (t: Text) =>
  [
    ["", t("Все пользователи", "Everyone")],
    ["active", t("С подпиской", "Active")],
    ["expired", t("Срок истёк", "Expired")],
    ["ending", t("До конца 3 дня", "Expires in 3 days")],
    ["none", t("Без подписки", "No access")],
    ["trial", t("Только пробная", "Trial only")],
    ["online", t("VPN за 5 минут", "VPN in 5 min")],
    ["invited", t("Приглашённые", "Referred")],
    ["parents", t("Пригласили друзей", "Inviters")],
    ["dayReview", t("Нужна сверка дней", "Bonus days to review")],
    ["paid", t("Покупали", "Paid")],
    ["banned", t("Блокировки", "Blocked")],
    ["new", t("Новые за период", "New in period")],
    ["buyers", t("Первая оплата за период", "First payment in period")],
  ].map(([value, label]) => ({ value, label }));
export const money = (n: number) =>
  new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(n / 100);
export const date = (v?: string | null) =>
  v
    ? new Date(v).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Moscow",
      })
    : "—";
export const label = (u: User) =>
  u.name || (u.username ? "@" + u.username : String(u.chat));
export const explain = (e: unknown, t: Text) => {
  switch (e instanceof FranchiseError && e.reason) {
    case "balance":
      return t("Недостаточно средств на балансе.", "Insufficient balance.");
    case "channel":
      return t(
        "Проверьте канал, ссылку и права администратора у бота.",
        "Check the channel, invite and bot admin rights.",
      );
    case "import":
      return t(
        "Проверьте ID бота, дату и данные экспорта.",
        "Check bot ID, cutoff and export.",
      );
    case "mail":
      return t(
        "Проверьте подстановки, кнопку и срок действия предпросмотра.",
        "Check placeholders, button and preview validity.",
      );
    case "retryDays":
      return t(
        "Повтор недоступен. Проверьте запуск франшизы, доступ клиента, ключи и незавершённые выдачи.",
        "Retry unavailable. Check the service, client access, keys and pending deliveries.",
      );
    case "stale":
      return t(
        "Данные изменились. Обновите раздел и повторите проверку.",
        "Data changed. Refresh and check again.",
      );
    default:
      return t(
        "Не удалось подтвердить результат. Обновите данные перед повтором.",
        "Could not confirm the result. Refresh before retrying.",
      );
  }
};
export function useData<T>(
  request: RequestData,
  action: string,
  body: Payload,
  t: Text,
) {
  const key = JSON.stringify(body);
  const [version, refresh] = useState(0),
    [result, set] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    const c = new AbortController();
    if (action) {
      const timer = setTimeout(
        () => {
          request<T>(action, JSON.parse(key), c.signal)
            .then((data) => {
              if (!c.signal.aborted) set({ key, data });
            })
            .catch((e) => {
              if (!c.signal.aborted) set({ key, error: explain(e, t) });
            });
        },
        action === "users" ? 220 : 0,
      );
      return () => {
        clearTimeout(timer);
        c.abort();
      };
    }
  }, [action, request, key, version, t]);
  return {
    data: result?.key === key ? result.data : undefined,
    error: result?.key === key ? result.error : undefined,
    reload: () => refresh((n) => n + 1),
  };
}
export function useAction(t: Text) {
  const [busy, wait] = useState(false),
    [error, warn] = useState(""),
    [notice, tell] = useState("");
  return {
    busy,
    error,
    notice,
    warn,
    tell,
    run: async (task: () => Promise<void>, success = "") => {
      if (busy) return;
      wait(true);
      warn("");
      tell("");
      try {
        await task();
        tell(success);
      } catch (e) {
        warn(explain(e, t));
      } finally {
        wait(false);
      }
    },
  };
}
