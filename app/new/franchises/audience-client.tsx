"use client";
import { useState } from "react";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { Dialog } from "@/components/new/dialog";
import { useText } from "@/lib/state";
import { DayReview, DayStatus, type DayGrant } from "./day-review";
import {
  date,
  label,
  money,
  useAction,
  useData,
  type RequestData,
  type Filter,
  type User,
} from "./audience-data";
import s from "./panel.module.css";
import a from "./audience.module.css";
type Profile = {
  remote: boolean;
  rate: number;
  keys: {
    slot: string;
    status: string;
    expires: string;
    limit: number;
    used?: number;
    seats: number;
    devices?: string[];
    online?: string;
  }[];
  info: {
    person: User;
    balance: number;
    opening?: DayGrant & { cutoff: string };
    orders: {
      id: string;
      name: string;
      kind: string;
      status: string;
      amount: number;
      currency: string;
      created_at: string;
      refunded: number;
    }[];
    credits: (DayGrant & {
      payer: number;
      percent: number;
      paid: number;
      amount: number;
      credit: number;
      delivered: string;
    })[];
    adjustments: {
      amount: number;
      at: string;
      reason: string;
      actor: string;
    }[];
  };
};
const gb = (n?: number) =>
  n == null ? "—" : (n / 1073741824).toFixed(2) + " GB";
type Props = {
  request: RequestData;
  chat: number;
  open: (id: number) => void;
  go: (v: Filter) => void;
  write: (v: Filter) => void;
  refresh: () => void;
};
export function Client({ request, chat, open, go, write, refresh }: Props) {
  const t = useText(),
    job = useAction(t);
  const { data, error, reload } = useData<Profile>(
      request,
      "profile",
      { Chat: chat },
      t,
    ),
    u = data?.info.person;
  const [link, reveal] = useState<{ slot: string; url: string }>(),
    [rate, setRate] = useState<string>(),
    [amount, setAmount] = useState(""),
    [reason, setReason] = useState(""),
    [requestID, setID] = useState(() => crypto.randomUUID());
  const update = (action: string, body: Record<string, unknown>) =>
    job.run(
      async () => {
        await request(action, { Chat: chat, ...body });
        if (action === "adjust") {
          setAmount("");
          setReason("");
          setID(crypto.randomUUID());
        }
        reload();
        refresh();
      },
      t("Сохранено", "Saved"),
    );
  const value = Math.round(Number(amount.replace(",", ".")) * 100);
  const review = (grant: DayGrant, source: string) => (
    <DayReview
      key={grant.id + "/" + grant.version}
      {...{ grant, source, chat, request }}
      refresh={() => {
        reload();
        refresh();
      }}
    />
  );
  const disputed = data?.info.credits.filter((c) => c.review) ?? [];
  return (
    <Dialog
      open
      size="xl"
      title={u ? label(u) + " · " + chat : t("Карточка клиента", "Client")}
      onClose={() => open(0)}
    >
      <div className={s.root}>
        {data && u ? (
          <>
            <div className={s.spread}>
              <div>
                {u.username && <b>@{u.username}</b>}
                <p>
                  {t("Регистрация", "Joined")} · {date(u.joined)} ·{" "}
                  {t("Визит в бот", "Bot visit")} · {date(u.seen)}{" "}
                  {t("МСК", "MSK")}
                </p>
              </div>
              <Button type="button" onClick={() => write({ IDs: [chat] })}>
                {t("Написать", "Message")}
              </Button>
            </div>
            <div className={a.pair}>
              {data.keys.map((k) => (
                <section className={s.card} key={k.slot}>
                  <div className={s.spread}>
                    <h3>
                      {k.slot === "main"
                        ? t("Основной ключ", "Main key")
                        : t("Белые списки", "Allowlist")}
                    </h3>
                    <span className={a.accent}>{k.status}</span>
                  </div>
                  <strong>
                    {u.plan || "—"} · {date(k.expires)}
                  </strong>
                  <p>
                    {gb(k.used)} / {k.limit ? gb(k.limit) : "∞"}
                    <br />
                    VPN · {date(k.online)}
                  </p>
                  <p>
                    {t("Устройства", "Devices")} · {k.devices?.length ?? "—"} /{" "}
                    {k.seats || "∞"}
                  </p>
                  {k.devices?.map((d, i) => (
                    <small key={i}>{d}</small>
                  ))}
                  {link?.slot === k.slot ? (
                    <>
                      <Input
                        aria-label={t("Ссылка", "URL")}
                        value={link.url}
                        readOnly
                        onFocus={(e) => e.target.select()}
                      />
                      <div className={s.row}>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() =>
                            job.run(
                              () => navigator.clipboard.writeText(link.url),
                              t("Скопировано", "Copied"),
                            )
                          }
                        >
                          {t("Копировать", "Copy")}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => reveal(undefined)}
                        >
                          {t("Скрыть", "Hide")}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={job.busy}
                      onClick={() =>
                        job.run(async () => {
                          const { url } = await request<{ url: string }>(
                            "link",
                            { Chat: chat, Slot: k.slot },
                          );
                          reveal({ slot: k.slot, url });
                        })
                      }
                    >
                      {t("Показать ссылку", "Reveal URL")}
                    </Button>
                  )}
                </section>
              ))}
            </div>
            {!data.remote ? (
              <p className={s.warn}>
                {t(
                  "Не удалось сверить ключи. Ссылки скрыты.",
                  "Key ownership unavailable. Links hidden.",
                )}
              </p>
            ) : (
              !data.keys.length && (
                <p className={s.note}>
                  {t("Ключи ещё не выдавались.", "No keys issued yet.")}
                </p>
              )
            )}
            <section className={s.card}>
              <div className={s.spread}>
                <h3>{t("Реферальный баланс", "Referral balance")}</h3>
                <strong className={a.accent}>{money(data.info.balance)}</strong>
                <Button type="button" size="sm" variant="ghost" onClick={reload}>
                  {t("Обновить карточку", "Refresh profile")}
                </Button>
              </div>
              {(data.info.opening?.review || disputed.length > 0) && (
                <div className={s.stack}>
                  <h3>{t("Нужна сверка с Remnawave", "Check against Remnawave")}</h3>
                  <p>
                    {t(
                      "Сравните исходный и ожидаемый срок каждого ключа с историей продлений в Remnawave. Укажите результат перед подтверждением.",
                      "Compare each original and expected expiry with the renewal history in Remnawave. Record the outcome before confirming.",
                    )}
                  </p>
                  {data.info.opening?.review &&
                    review(data.info.opening, t("Входящий остаток", "Opening balance"))}
                  {disputed.map((c) =>
                    review(c, t("Заказ ", "Order ") + c.id + " · " + c.payer),
                  )}
                </div>
              )}
              <div className={s.row}>
                {u.ref && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => open(u.ref!)}
                  >
                    {t("Пригласил", "Invited by")} · {u.ref}
                  </Button>
                )}
                <Button
                  type="button"
                  disabled={!u.invites}
                  variant="outline"
                  onClick={() => go({ Parent: chat })}
                >
                  {t("Приглашённые", "Referred")} · {u.invites}
                </Button>
              </div>
              <div className={a.pair}>
                <label>
                  {t("Личная ставка, %", "Personal rate, %")}
                  <Input
                    type="number"
                    placeholder={
                      t("Общая", "Default") + " · " + data.rate + "%"
                    }
                    min={0}
                    max={100}
                    value={rate ?? u.rate ?? ""}
                    onChange={(e) => setRate(e.target.value)}
                  />
                </label>
                <Button
                  type="button"
                  variant="outline"
                  disabled={
                    job.busy ||
                    rate === undefined ||
                    !Number.isInteger(Number(rate)) ||
                    Number(rate) < 0 ||
                    Number(rate) > 100
                  }
                  onClick={() =>
                    update("rate", { Rate: rate === "" ? null : Number(rate) })
                  }
                >
                  {rate === ""
                    ? t("Вернуть общую ставку", "Use default")
                    : t("Изменить ставку", "Set rate")}
                </Button>
              </div>
              <details>
                <summary>
                  {t(
                    "Начисление или выплата через поддержку",
                    "Credit or manual payout",
                  )}
                </summary>
                <p>
                  {t(
                    "Для списания укажите сумму со знаком минус. Деньги клиенту переводит поддержка.",
                    "Use a negative amount to record a payout. Support transfers the funds.",
                  )}
                </p>
                <div className={a.pair}>
                  <label>
                    {t("Сумма, ₽", "Amount, ₽")}
                    <Input
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                  </label>
                  <label>
                    {t("Основание", "Reason")}
                    <Input
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                </div>
                <Button
                  type="button"
                  disabled={
                    job.busy ||
                    !reason.trim() ||
                    !value ||
                    !/^-?\d+([.,]\d{1,2})?$/.test(amount) ||
                    (value < 0 && -value > data.info.balance)
                  }
                  onClick={() => {
                    if (
                      confirm(
                        t("Изменить баланс на ", "Adjust balance by ") +
                          money(value) +
                          "?",
                      )
                    )
                      update("adjust", {
                        Amount: value,
                        Reason: reason,
                        Request: requestID,
                      });
                  }}
                >
                  {t("Подтвердить операцию", "Confirm entry")}
                </Button>
              </details>
              {data.info.opening && (
                <p>
                  {t("Входящий остаток", "Opening balance")} ·{" "}
                  {date(data.info.opening.cutoff)}
                  <DayStatus grant={data.info.opening} />
                </p>
              )}
              <details>
                <summary>
                  {t("Начисления и списания", "Credits and debits")} ·{" "}
                  {data.info.credits.length + data.info.adjustments.length}
                </summary>
                {data.info.credits.map((c) => (
                  <div className={s.box} key={c.id}>
                    <b>
                      {date(c.delivered)} · {c.payer}
                    </b>
                    <small>
                      {money(c.paid)} × {c.percent}% · {money(c.credit)}
                    </small>
                    <DayStatus grant={c} refunded={!c.paid} />
                    {c.paid < c.amount && (
                      <p>
                        {t("Возврат", "Refund")} · {money(c.amount - c.paid)}
                      </p>
                    )}
                  </div>
                ))}
                {data.info.adjustments.map((x, i) => (
                  <p key={i}>
                    {date(x.at)} · {money(x.amount)} · {x.reason} · {x.actor}
                  </p>
                ))}
              </details>
              <details>
                <summary>
                  {t("Последние заказы", "Recent orders")} ·{" "}
                  {data.info.orders.length}
                </summary>
                {data.info.orders.map((o) => (
                  <div key={o.id}>
                    <b>
                      {o.name || o.kind || o.currency} ·{" "}
                      {o.currency === "RUB"
                        ? money(o.amount)
                        : o.amount + " " + o.currency}
                    </b>
                    <small>
                      {date(o.created_at)} · {o.status} · {o.id}
                    </small>
                    {!!o.refunded && (
                      <small>
                        {t("Возврат", "Refund")} ·{" "}
                        {o.currency === "RUB"
                          ? money(o.refunded)
                          : o.refunded + " XTR"}
                      </small>
                    )}
                  </div>
                ))}
              </details>
              <p>
                {u.blocked && t("Бот заблокирован · ", "Bot blocked · ")}
                {u.reminders_off
                  ? t("Напоминания отключены", "Reminders muted")
                  : t("Напоминания разрешены", "Reminders allowed")}
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={job.busy}
                onClick={() => {
                  if (
                    u.banned ||
                    confirm(
                      t(
                        "Закрыть доступ к кабинету и новым покупкам, остановить рассылки и бонусы? Сеансы завершатся. Действующие ключи сохранятся.",
                        "Block account access and new purchases, broadcasts and rewards? Sessions will end. Existing keys stay active.",
                      ),
                    )
                  )
                    update("ban", { Banned: !u.banned });
                }}
              >
                {u.banned
                  ? t("Снять ограничение", "Lift restriction")
                  : t("Ограничить доступ", "Restrict access")}
              </Button>
            </section>
          </>
        ) : (
          <p>{error || t("Проверяем подписки…", "Checking access…")}</p>
        )}
        {job.error && (
          <p role="alert" className={s.warn}>
            {job.error}
          </p>
        )}
        {job.notice && (
          <p role="status" className={s.note}>
            {job.notice}
          </p>
        )}
      </div>
    </Dialog>
  );
}
type Report = {
  request: string;
  ready: boolean;
  rows: {
    chat: number;
    ref: number;
    source: number;
    days: number;
    balance: number;
    state: string;
  }[];
};
export function Opening({ request }: { request: RequestData }) {
  const t = useText(),
    job = useAction(t),
    [file, change] = useState<unknown>(),
    [report, show] = useState<Report>();
  const states: Record<string, string> = {
    ready: t("Готово", "Ready"),
    imported: t("Перенесено", "Imported"),
    conflict: t("Расхождение", "Conflict"),
    parent: t("Нет пригласившего", "Unknown inviter"),
    overlap: t("Уже есть начисления", "Overlapping credits"),
    missing: t("Нет в Core", "Missing in Core"),
  };
  return (
    <details>
      <summary>
        {t("Перенос из прежнего бота", "Import from previous bot")}
      </summary>
      <p>
        {t(
          "Выберите проверенную выгрузку того же бота. До подтверждения доступен только отчёт. Баланс в копейках.",
          "Use a verified export from this bot. Review the report before importing. Balances are in kopecks.",
        )}
      </p>
      <Input
        type="file"
        accept=".json"
        disabled={job.busy}
        onChange={(e) => {
          const f = e.target.files?.[0];
          show(undefined);
          change(undefined);
          if (f)
            job.run(async () => {
              if (f.size > 500000) throw Error();
              const v = JSON.parse(await f.text());
              change(v);
              show(await request<Report>("report", { Import: v }));
            });
        }}
      />
      {report && (
        <>
          <div className={a.scroll}>
            {report.rows.map((r) => (
              <p key={r.chat}>
                {r.chat} · {states[r.state]} · {r.ref || "—"} →{" "}
                {r.source || "—"} · {money(r.balance)} · {r.days}{" "}
                {t("дн.", "days")}
              </p>
            ))}
          </div>
          <Button
            type="button"
            disabled={!report.ready || job.busy}
            onClick={() => {
              if (
                confirm(
                  t(
                    "Перенести остатки, ставки и связи?",
                    "Import balances, rates and referrals?",
                  ),
                )
              )
                job.run(
                  async () => {
                    await request("import", {
                      Import: file,
                      Request: report.request,
                    });
                    show(undefined);
                  },
                  t("Данные перенесены", "Import complete"),
                );
            }}
          >
            {t("Подтвердить перенос", "Confirm import")}
          </Button>
        </>
      )}
      {job.error || job.notice}
    </details>
  );
}
