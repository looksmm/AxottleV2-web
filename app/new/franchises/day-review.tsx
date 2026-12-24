"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { useText } from "@/lib/state";
import { date, explain, type RequestData } from "./audience-data";
import s from "./panel.module.css";

type Resolution = "retryDays" | "confirmDays" | "cancelDays";
type Dates = { before: string; until: string };
export type DayGrant = {
  id: string;
  days: number;
  granted?: string;
  review?: boolean;
  version: number;
  dates?: { main: Dates; wl?: Dates };
  decision?: { action: Resolution; reason: string; actor: string; at: string };
};

export function DayStatus({ grant, refunded }: { grant: DayGrant; refunded?: boolean }) {
  const t = useText(), { decision, days, granted, review } = grant;
  if (!days) return null;
  const status = granted
    ? t("Выданы", "Granted") + " · " + date(granted)
    : refunded || decision?.action === "cancelDays"
      ? t("Отменены", "Cancelled")
      : review
        ? t("Нужна сверка с Remnawave", "Check against Remnawave")
        : decision?.action === "retryDays"
          ? t("Повтор в очереди", "Retry queued")
          : t("Ожидают выдачи", "Pending");
  return (
    <small>
      {days} {t("дн.", "days")} · {status}
      {decision && (
        <>
          <br />
          {decision.action === "retryDays"
            ? t("Повтор", "Retry")
            : decision.action === "confirmDays"
              ? t("Выдача подтверждена", "Grant confirmed")
              : t("Отмена", "Cancellation")}
          {" · "}{date(decision.at)} · {decision.actor} · {decision.reason}
        </>
      )}
    </small>
  );
}

type Props = {
  grant: DayGrant;
  source: string;
  chat: number;
  request: RequestData;
  refresh: () => void;
};

export function DayReview({ grant, source, chat, request, refresh }: Props) {
  const t = useText();
  const lock = useRef(false);
  const [reason, change] = useState(""),
    [pending, wait] = useState<Resolution>(),
    [error, warn] = useState("");
  if (!grant.review || !Number.isInteger(grant.version)) return null;
  const choices = [
    ["retryDays", t("Повторить выдачу", "Retry grant"), t(
      "Повторить одну попытку с сохранёнными датами? Если срок изменился, начисление вернётся на сверку.",
      "Retry once using the saved dates? A conflicting expiry will require another review.",
    )],
    ["confirmDays", t("Отметить выданными", "Mark as granted"), t(
      "Дни уже выданы по всем ключам? Изменится только запись в панели. Повторного продления и сообщения не будет.",
      "Already granted on all keys? Only the panel record will change. No extension or message will be sent.",
    )],
    ["cancelDays", t("Отменить дни", "Cancel days"), t(
      "Окончательно отменить начисление дней? Срок ключей и денежный баланс сохранятся.",
      "Permanently cancel this grant? Key expiries and the cash balance will stay unchanged.",
    )],
  ] as const;
  async function resolve(action: Resolution, confirmation: string) {
    if (lock.current || !reason.trim() || !window.confirm(source + " · " + grant.days + " " + t("дн.", "days") + "\n" + confirmation))
      return;
    lock.current = true;
    wait(action);
    warn("");
    try {
      await request(action, {
        Chat: chat, Reward: grant.id, ReviewVersion: grant.version, Reason: reason.trim(),
      });
      // Keep the submitted version locked until the fresh profile arrives.
      refresh();
    } catch (e) {
      warn(explain(e, t));
      wait(undefined);
      lock.current = false;
    }
  }
  return (
    <div className={s.box}>
      <strong>{source} · {grant.days} {t("дн.", "days")}</strong>
      {(["main", "wl"] as const).map((slot) => {
        const dates = grant.dates?.[slot];
        return dates && (
          <small key={slot}>
            {slot === "main" ? t("Основной ключ", "Main key") : t("Белые списки", "Allowlist")}
            {" · "}{date(dates.before)} → {date(dates.until)} {t("МСК", "MSK")}
          </small>
        );
      })}
      <label>
        {t("Результат сверки", "Review notes")}
        <Input
          maxLength={250}
          disabled={!!pending}
          value={reason}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <div className={s.row}>
        {choices.map(([action, label, confirmation]) => (
          <Button
            key={action}
            type="button"
            size="sm"
            variant={action === "cancelDays" ? "danger" : "outline"}
            disabled={!!pending || !reason.trim()}
            loading={pending === action}
            onClick={() => void resolve(action, confirmation)}
          >
            {label}
          </Button>
        ))}
      </div>
      {error && <p role="alert" className={s.warn}>{error}</p>}
    </div>
  );
}
