"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/new/button";
import { StatusLabel } from "@/components/new/section-nav";
import { useText } from "@/lib/state";
import { api, date, money } from "./model";
import {
  contactLink,
  matches,
  parsePayouts,
  resolvePayout,
  validPayout,
  type Payout,
  type Entry,
  type Decision,
  type Filter,
  type PayoutPage,
} from "./commerce";
import s from "./commerce.module.css";

const filters: Filter[] = ["reserved", "paid", "cancelled"];
type Choice = { entry: Entry; action: Decision };
type Notice = Decision | "unknown" | "stale" | "summary" | "denied" | "read";

export function PayoutRow({
  item: p,
  name,
  disabled,
  action,
  busy,
  onChoose,
  onSubmit,
}: {
  item: Payout;
  name?: string;
  disabled: boolean;
  busy: boolean;
  action?: Decision;
  onChoose: (action?: Decision) => void;
  onSubmit: () => void;
}) {
  const t = useText();
  const locale = t("ru-RU", "en-GB");
  if (!validPayout(p))
    return (
      <p className={s.alert} role="alert">
        {t(
          "Данные заявки неполные. Обновите список.",
          "Payout details incomplete. Refresh the list.",
        )}
      </p>
    );
  const amount = money(p.Amount, p.Currency, locale);
  const contact = contactLink(p.Contact);
  const recipient = contact ? p.Contact : "ID " + p.Beneficiary;
  const status =
    p.State === "reserved"
      ? t("В резерве", "Reserved")
      : p.State === "paid"
        ? t("Оплачено", "Paid")
        : t("Отменено", "Cancelled");
  return (
    <article className={s.payment} data-payout-id={p.ID} data-state={p.State}>
      <div className={s.paymentRow}>
        <div className={s.meta}>
          <strong>
            {name ||
              (p.Contact
                ? t("Заявка партнёра", "Partner request")
                : t("Резерв", "Reservation"))}
          </strong>
          <small>
            <time dateTime={p.Created}>{date(p.Created, locale)}</time> · №{" "}
            {p.Reference || p.ID}
          </small>
        </div>
        <div className={s.meta}>
          {contact ? (
            <a
              href={contact}
              target="_blank"
              rel="noopener noreferrer"
              className={s.link}
            >
              {p.Contact}
              <ArrowUpRight size={15} aria-hidden />
            </a>
          ) : (
            <strong>
              {name && !p.Contact
                ? t("Ручной резерв", "Manual reservation")
                : t("Получатель", "Recipient")}
            </strong>
          )}
          <small>Telegram ID · {p.Beneficiary}</small>
        </div>
        <div className={s.meta}>
          <strong className={s.amount}>{amount}</strong>
          <StatusLabel
            tone={
              p.State === "reserved"
                ? "warn"
                : p.State === "paid"
                  ? "ok"
                  : "muted"
            }
          >
            {status}
          </StatusLabel>
        </div>
        {p.State === "reserved" && !action && (
          <div className={s.actions}>
            <Button
              type="button"
              data-action="cancel"
              variant="outline"
              disabled={disabled}
              onClick={() => onChoose("cancel")}
            >
              {t("Отменить", "Cancel")}
            </Button>
            <Button
              type="button"
              data-action="settle"
              disabled={disabled}
              leftIcon={<Check size={16} aria-hidden />}
              onClick={() => onChoose("settle")}
            >
              {t("Оплачено", "Mark paid")}
            </Button>
          </div>
        )}
      </div>
      {action && (
        <div
          data-payout-confirm=""
          role="group"
          className={s.confirm}
          aria-label={t("Подтверждение выплаты", "Confirm payout")}
        >
          <strong>
            {action === "settle"
              ? t(
                  "Вы уже перевели " + amount + " партнёру " + recipient + "?",
                  "Have you transferred " + amount + " to " + recipient + "?",
                )
              : t(
                  "Вернуть " +
                    amount +
                    " на баланс партнёра " +
                    recipient +
                    "?",
                  "Release " + amount + " back to " + recipient + "?",
                )}
          </strong>
          <p>
            {t(
              "Деньги переводятся вручную. Панель только фиксирует решение.",
              "Transfer funds manually. The panel only records your decision.",
            )}
          </p>
          <div className={s.actions}>
            <Button
              type="button"
              data-action="back"
              autoFocus
              variant="outline"
              disabled={busy}
              onClick={() => onChoose()}
            >
              {t("Назад", "Back")}
            </Button>
            <Button
              type="button"
              data-action="confirm"
              variant={action === "cancel" ? "danger" : "primary"}
              loading={busy}
              onClick={onSubmit}
            >
              {action === "settle"
                ? t("Подтвердить оплату", "Confirm payment")
                : t("Отменить заявку", "Cancel request")}
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}

type Props = {
  pid: string;
  refresh: () => Promise<void>;
  list: object;
  onBusy?: (busy: boolean) => void;
  onDenied?: () => void;
};
export function Payouts(props: Props) {
  return <Queue key={props.pid} {...props} />;
}

function Queue({ pid, refresh, list, onBusy, onDenied }: Props) {
  const t = useText();
  const [filter, setFilter] = useState<Filter>("reserved");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<PayoutPage>();
  const [choice, ask] = useState<Choice>();
  const [busy, lock] = useState(false);
  const [loading, wait] = useState(true);
  const [notice, tell] = useState<Notice>();
  const [tick, reload] = useState(0);
  const active = useRef<AbortController | null>(null);
  const posted = useRef(new Set<string>());
  const denied = useRef(onDenied);
  const suspended = useRef(false);
  useEffect(() => {
    denied.current = onDenied;
  }, [onDenied]);
  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );
  const read = useCallback(
    async (state: Filter, index: number, signal: AbortSignal) => {
      const result = await api<{ payouts: PayoutPage }>(
        pid,
        "payouts?state=" + state + "&page=" + index,
        undefined,
        signal,
      );
      const value = parsePayouts(result.payouts, state, index);
      if (
        state === "reserved" &&
        value.Items.some((item) =>
          posted.current.has(item.Service + ":" + item.ID),
        )
      )
        throw Error("stale");
      return value;
    },
    [pid],
  );
  const handleDenied = useCallback((error: unknown) => {
    if (![401, 403, 404].includes((error as { status: number })?.status))
      return false;
    suspended.current = true;
    ask(undefined);
    setData(undefined);
    wait(false);
    tell("denied");
    denied.current?.();
    return true;
  }, []);

  useEffect(() => {
    if (busy || choice || suspended.current) return;
    const ctrl = new AbortController();
    wait(true);
    read(filter, page, ctrl.signal)
      .then((result) => {
        if (ctrl.signal.aborted) return;
        if (page && !result.Items.length) {
          setPage(Math.max(0, Math.ceil(result.Total / 10) - 1));
          return;
        }
        setData(result);
        tell((prev) =>
          prev === "read" || prev === "denied" ? undefined : prev,
        );
      })
      .catch((error) => {
        if (ctrl.signal.aborted) return;
        setData(undefined);
        if (!handleDenied(error)) tell("read");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) wait(false);
      });
    return () => ctrl.abort();
  }, [read, filter, page, tick, list, busy, choice, handleDenied]);
  useEffect(() => {
    if (busy || choice || loading || notice === "denied") return;
    const check = () => {
      if (!document.hidden) reload((n) => n + 1);
    };
    const timer = setInterval(check, 30000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [busy, choice, loading, notice]);

  function select(state: Filter, index = 0) {
    if (
      busy ||
      choice ||
      suspended.current ||
      active.current ||
      (filter === state && index === page)
    )
      return;
    setData(undefined);
    setFilter(state);
    setPage(index);
    tell(undefined);
  }
  async function submit(decision: Choice) {
    if (active.current || decision !== choice) return;
    const ctrl = new AbortController();
    active.current = ctrl;
    lock(true);
    onBusy?.(true);
    tell(undefined);
    try {
      const result = await resolvePayout(
        read,
        async (op, body, signal) => {
          const value = await api<{ accepted: boolean }>(pid, op, body, signal);
          return value.accepted === true;
        },
        decision.entry,
        decision.action,
        page,
        ctrl.signal,
      );
      if (ctrl.signal.aborted) return;
      tell(result);
      if (result === "settle" || result === "cancel") {
        posted.current.add(decision.entry.Service + ":" + decision.entry.ID);
        try {
          await refresh();
        } catch {
          if (!ctrl.signal.aborted) tell("summary");
        }
      }
    } catch (error) {
      if (!ctrl.signal.aborted && !handleDenied(error))
        tell(
          (error as { status?: number })?.status === 409 ? "stale" : "unknown",
        );
    } finally {
      if (!ctrl.signal.aborted) {
        setData(undefined);
        ask(undefined);
        lock(false);
        onBusy?.(false);
        active.current = null;
      }
    }
  }
  const labels = {
    reserved: t("Ожидают", "Pending"),
    paid: t("Оплаченные", "Paid"),
    cancelled: t("Отменённые", "Cancelled"),
  };
  const notes: Record<Notice, string> = {
    read: t(
      "Не удалось загрузить заявки. Повторите обновление.",
      "Could not load requests. Refresh to retry.",
    ),
    denied: t("Нет доступа к заявкам на выплаты.", "Payout access denied."),
    settle: t("Выплата отмечена оплаченной.", "Payment marked as paid."),
    cancel: t(
      "Заявка отменена. Сумма снова доступна партнёру.",
      "Request cancelled. The funds are available to the partner again.",
    ),
    unknown: t(
      "Нет подтверждения операции. Сверьте статус заявки перед повтором.",
      "Action unconfirmed. Verify the request status before retrying.",
    ),
    stale: t(
      "Заявка изменилась. Проверьте обновлённый список.",
      "The request changed. Check the refreshed list.",
    ),
    summary: t(
      "Заявка обработана. Сводку по франшизам нужно обновить.",
      "Payout processed. Refresh the franchise summary.",
    ),
  };
  const error = notice && notice !== "settle" && notice !== "cancel";
  return (
    <section
      className={s.panel}
      data-payouts=""
      aria-label={t("Заявки на выплаты", "Payout requests")}
    >
      <div className={s.line}>
        <div className={s.heading}>
          <span className={s.symbol}>
            <Wallet size={19} aria-hidden />
          </span>
          <div>
            <h2>{t("Заявки на выплаты", "Payout requests")}</h2>
            {data && (
              <small>
                {t("Ожидают решения", "Awaiting review")} · {data.Pending}
              </small>
            )}
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          aria-label={t("Обновить заявки", "Refresh requests")}
          leftIcon={<RefreshCw size={16} aria-hidden />}
          disabled={busy || !!choice || loading}
          onClick={() => {
            suspended.current = false;
            reload((v) => v + 1);
          }}
        >
          {t("Обновить", "Refresh")}
        </Button>
      </div>
      <div
        className={s.tabs}
        role="group"
        aria-label={t("Статус выплаты", "Payout status")}
      >
        {filters.map((state) => (
          <button
            type="button"
            className="axo-focus-ring"
            key={state}
            aria-pressed={state === filter}
            disabled={busy || !!choice || notice === "denied"}
            onClick={() => select(state)}
          >
            {labels[state]}
          </button>
        ))}
      </div>
      {notice && (
        <div
          role={error ? "alert" : "status"}
          className={error ? s.alert : s.success}
        >
          {notes[notice]}
        </div>
      )}
      {!data ? (
        loading && (
          <p role="status">{t("Загружаем заявки…", "Loading requests…")}</p>
        )
      ) : !data.Items.length ? (
        <div className={s.empty}>
          <strong>
            {filter === "reserved"
              ? t("Нет заявок на рассмотрении", "No requests awaiting review")
              : t("В этом разделе пока нет выплат", "No payouts here yet")}
          </strong>
          {filter === "reserved" && (
            <p>
              {t(
                "Партнёр подаёт заявку в Telegram через «Кабинет партнёра → Выплаты».",
                "Partners request a payout in Telegram under Partner dashboard → Payouts.",
              )}
            </p>
          )}
        </div>
      ) : (
        data.Items.map((entry) => {
          const current =
            choice &&
            choice.entry.Service === entry.Service &&
            matches(choice.entry, entry);
          return (
            <PayoutRow
              key={entry.Service + ":" + entry.ID}
              item={entry}
              name={entry.Name || entry.Bot || entry.Service}
              disabled={busy || loading || !!choice}
              busy={busy}
              action={current ? choice?.action : undefined}
              onChoose={(action) => ask(action ? { entry, action } : undefined)}
              onSubmit={() => {
                if (choice && current) void submit(choice);
              }}
            />
          );
        })
      )}
      {data && data.Total > 10 && (
        <div className={s.line}>
          <small>
            {page * 10 + 1}–{page * 10 + data.Items.length} {t("из", "of")}{" "}
            {data.Total}
          </small>
          <div className={s.actions}>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label={t("Предыдущие заявки", "Previous requests")}
              disabled={!page || busy || !!choice}
              onClick={() => select(filter, page - 1)}
            >
              <ChevronLeft size={17} />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label={t("Следующие заявки", "Next requests")}
              disabled={(page + 1) * 10 >= data.Total || busy || !!choice}
              onClick={() => select(filter, page + 1)}
            >
              <ChevronRight size={17} />
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
