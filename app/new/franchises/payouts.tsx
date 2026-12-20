"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, RefreshCw, Wallet } from "lucide-react";
import { Button } from "@/components/new/button";
import { api, date, money, type Summary } from "./model";
import s from "./panel.module.css";

type Entry = NonNullable<Summary["Payouts"]>[number] & {
  Service: string;
  Name: string;
  Bot: string;
  Revision: number;
};
type Page = { Items: Entry[]; Pending: number; Total: number };
const labels = { reserved: "Ожидают", paid: "Оплаченные", cancelled: "Отменённые" };
type Filter = keyof typeof labels;
type Decision = { entry: Entry; action: "cancel" | "settle" };

export function Payouts({ pid, refresh, list }: {
  pid: string;
  refresh: () => Promise<void>;
  list: object;
}) {
  const [filter, setFilter] = useState<Filter>("reserved");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Page>();
  const [decision, ask] = useState<Decision>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [note, tell] = useState("");
  const [tick, reload] = useState(0);
  const posting = useRef(false);

  useEffect(() => {
    const ctrl = new AbortController();
    async function read() {
      try {
        const response = await api<{ payouts: Page }>(pid, "payouts?state=" + filter + "&page=" + page, undefined, ctrl.signal);
        if (!Array.isArray(response.payouts?.Items)) throw Error("Нет ответа со списком заявок.");
        if (ctrl.signal.aborted) return;
        if (page && !response.payouts.Items.length) {
          setPage(0);
          return;
        }
        setData(response.payouts);
        fail("");
      } catch (e) {
        if (!ctrl.signal.aborted) {
          setData(undefined);
          fail(e instanceof Error ? e.message : "Не удалось получить заявки.");
        }
      }
    }
    void read();
    return () => ctrl.abort();
  }, [pid, filter, page, tick, list]);

  useEffect(() => {
    if (busy || decision) return;
    const interval = setInterval(() => {
      if (!document.hidden) reload((n) => n + 1);
    }, 30000);
    return () => clearInterval(interval);
  }, [busy, decision]);

  function select(state: Filter, index = 0) {
    if (busy || (filter === state && index === page)) return;
    ask(undefined);
    setData(undefined);
    setFilter(state);
    setPage(index);
    tell("");
    fail("");
  }

  async function submit({ entry, action }: Decision) {
    if (posting.current) return;
    posting.current = true;
    lock(true);
    tell("");
    try {
      const result = await api<{ accepted: boolean }>(pid, action, {
        ID: entry.Service, Revision: entry.Revision, Payment: entry.ID,
      });
      if (!result.accepted) throw Error("Изменение не подтверждено.");
      tell(action === "settle" ? "Выплата отмечена оплаченной." : "Заявка отменена. Резерв освобождён.");
      await refresh().catch(() => tell("Заявка обработана. Обновите сводку по франшизам."));
    } catch (e) {
      tell(e instanceof Error ? e.message : "Проверьте состояние заявки.");
    } finally {
      ask(undefined);
      setData(undefined);
      reload((n) => n + 1);
      lock(false);
      posting.current = false;
    }
  }

  return (
    <section className={s.card} data-payouts aria-label="Заявки на выплаты">
      <div className={s.spread}>
        <div className={s.payoutHeader}><h2 className={s.row}><Wallet size={19} />Заявки на выплаты
          {data && <span className={s.payoutCount}>{data.Pending}</span>}
        </h2>
          <Button size="icon" variant="ghost" aria-label="Обновить заявки" disabled={busy || !!decision}
            onClick={() => reload((n) => n + 1)}><RefreshCw size={16} /></Button>
        </div>
        <div className={s.row}>
          <div className={s.payoutTabs} role="group" aria-label="Статус выплаты">
            {(Object.keys(labels) as Filter[]).map((state) => (
              <button type="button" aria-pressed={filter === state} key={state} disabled={busy}
                onClick={() => select(state)}>{labels[state]}</button>
            ))}
          </div>

        </div>
      </div>
      {note && <p role="status">{note}</p>}
      {error ? <p role="alert">{error}</p> : !data ? <p>Загружаем заявки…</p> :
        data.Items.length === 0 ? <div className={s.payoutEmpty}>
          <b>{filter === "reserved" ? "Нет заявок на рассмотрении" : "В этом разделе пока нет выплат"}</b>
          {filter === "reserved" && <p>Партнёр подаёт заявку в Telegram через «Кабинет партнёра → Выплаты». Здесь появятся сумма и контакт для перевода.</p>}
        </div> : data.Items.map((p) => {
          const selected = decision?.entry.ID === p.ID && decision.entry.Service === p.Service;
          const amount = money(p.Amount, p.Currency);
          return (
            <div className={s.payoutRow} key={p.ID}>
              <div><b>{p.Name || p.Bot || p.Service}</b><small>{date(p.Created)}</small></div>
              <div>
                {p.Contact ? <a href={"https://t.me/" + p.Contact.slice(1)} target="_blank" rel="noreferrer" className={s.payoutLink}>
                  {p.Contact}<ArrowUpRight size={14} /></a> : <b>Резерв № {p.Reference}</b>}
                <small>Telegram ID · {p.Beneficiary}</small>
              </div>
              <strong>{amount}</strong>
              {selected ? null : p.State === "reserved" ? (
                <div className={s.row}>
                  <Button size="sm" variant="outline" disabled={busy || !!decision}
                    onClick={() => ask({ entry: p, action: "cancel" })}>Отменить</Button>
                  <Button size="sm" leftIcon={<Check size={15} />} disabled={busy || !!decision}
                    onClick={() => ask({ entry: p, action: "settle" })}>Оплачено</Button>
                </div>
              ) : <span>{p.State === "paid" ? "Оплачено" : "Отменено"}</span>}
              {selected && decision && (
                <div className={s.payoutConfirm} role="group" aria-label="Подтверждение выплаты">
                  <b>{decision.action === "settle" ?
                    "Вы уже перевели " + amount + " партнёру " + (p.Contact || p.Beneficiary) + "?" :
                    "Отменить заявку и вернуть " + amount + " на баланс партнёра?"}</b>
                  <p>Панель только фиксирует решение. Денежный перевод выполняется вручную.</p>
                  <div className={s.row}>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => ask(undefined)}>Назад</Button>
                    <Button size="sm" variant={decision.action === "cancel" ? "danger" : "primary"} loading={busy}
                      onClick={() => submit(decision)}>{decision.action === "settle" ? "Подтвердить оплату" : "Отменить заявку"}</Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      {data && data.Total > 10 && (
        <div className={s.spread}>
          <small>{page * 10 + 1}–{Math.min(data.Total,(page + 1) * 10)} из {data.Total}</small>
          <div className={s.row}>
            <Button size="icon" variant="outline" aria-label="Предыдущие заявки" disabled={!page || busy} onClick={() => select(filter,page-1)}><ChevronLeft size={16} /></Button>
            <Button size="icon" variant="outline" aria-label="Следующие заявки" disabled={(page+1)*10 >= data.Total || busy} onClick={() => select(filter,page+1)}><ChevronRight size={16} /></Button>
          </div>
        </div>
      )}
    </section>
  );
}
