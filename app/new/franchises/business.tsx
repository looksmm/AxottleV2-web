"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BadgePercent,
  Calculator,
  CreditCard,
  LockKeyhole,
  Plus,
  Wallet,
  Clock3,
  CircleDollarSign,
  BadgeCheck,
  CircleAlert,
  KeyRound,
} from "lucide-react";
import { Button } from "@/components/new/button";
import { Input, Textarea } from "@/components/new/input";
import { StatusLabel } from "@/components/new/section-nav";
import { useText } from "@/lib/state";
import {
  type Balance,
  type Business,
  type Merchant,
  type Payload,
  type Report,
  type Summary,
  type Plan,
  type Catalog,
  money,
  date,
} from "./model";
import {
  units,
  partner,
  preview,
  reference,
  matches,
  type Decision,
  type Payout,
} from "./commerce";
import type { Verification } from "./workspace";
import { PayoutRow } from "./payouts";
import s from "./commerce.module.css";

export type Run = (action: string, data?: Payload) => Promise<boolean>;
type T = ReturnType<typeof useText>;

export function Field({
  label,
  value,
  onChange,
  onValidity,
  disabled,
  issue,
  scale = 1,
  max = 100000000,
  min = 0,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  onValidity?: (valid: boolean) => void;
  disabled?: boolean;
  issue?: string;
  scale?: number;
  max?: number;
  min?: number;
}) {
  const t = useText();
  const [draft, setDraft] = useState<string>();
  const raw = draft ?? String(value / scale);
  const parsed = units(raw, scale);
  const maxUnits = Math.round(max * scale);
  const minUnits = Math.round(min * scale);
  const invalid =
    parsed === undefined || parsed > maxUnits || parsed < minUnits;
  return (
    <label>
      {label}
      <Input
        type="text"
        disabled={disabled}
        inputMode={scale === 1 ? "numeric" : "decimal"}
        value={raw}
        invalid={invalid || !!issue}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          const n = units(next, scale);
          onValidity?.(n !== undefined && n <= maxUnits && n >= minUnits);
          if (n !== undefined && n <= maxUnits) onChange(n);
        }}
        onBlur={() => {
          if (!invalid) {
            if (parsed !== value) onChange(parsed);
            setDraft(undefined);
          }
        }}
      />
      {issue || min > max ? (
        <span className={s.invalid}>
          {issue ||
            t(
              "Поднимите верхний предел или удалите скидку.",
              "Raise the limit or remove this discount.",
            )}
        </span>
      ) : (
        invalid && (
          <span className={s.invalid}>
            {t("Допустимо", "Allowed")} {min}–{max}
            {scale === 100
              ? t(" · до 2 знаков после запятой", " · up to 2 decimals")
              : t(" · целое число", " · whole numbers")}
          </span>
        )
      )}
    </label>
  );
}

export function Stat({
  name,
  value,
  detail,
}: {
  name: string;
  value: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <div className={s.stat}>
      <small>{name}</small>
      <b>{value}</b>
      {detail && <small>{detail}</small>}
    </div>
  );
}
const merchants = [
  ["cardlink", "Cardlink"],
  ["rollypay", "RollyPay"],
  ["cryptobot", "CryptoBot"],
];

export function ConnectionResult({
  provider,
  result,
  pending,
}: {
  provider: string;
  result?: Verification;
  pending: boolean;
}) {
  const t = useText();
  if (!result && !pending) return null;
  const error = result && "error" in result ? t(...result.error) : "";
  const time = result && "at" in result ? result.at : "";
  const Icon = pending ? Clock3 : error ? CircleAlert : BadgeCheck;
  return (
    <div
      className={s.connectionResult}
      data-connection-result={provider}
      data-result={pending ? "pending" : error ? "error" : "ok"}
      role={!pending && error ? "alert" : "status"}
    >
      <Icon aria-hidden size={18} />
      <div>
        {pending
          ? t("Проверяем доступ…", "Checking access…")
          : error ||
            (provider === "telegram"
              ? t(
                  "Telegram подтвердил бота. Webhook отключён.",
                  "Telegram verified the bot. No webhook is active.",
                )
              : t(
                  "Доступ к API подтверждён. Счёт не создавался.",
                  "API access verified. No invoice was created.",
                ))}
        {!pending &&
          !error &&
          (time ? (
            <time dateTime={time}>{date(time, t("ru-RU", "en-GB"))}</time>
          ) : (
            <small>
              {t("При сохранении токена", "When the token was saved")}
            </small>
          ))}
      </div>
    </div>
  );
}

function Register({
  name,
  id,
  merchant,
  run,
  editing,
  onEdit,
  result,
  clearResult,
  confirmed,
}: {
  name: string;
  id: string;
  merchant?: Merchant;
  run: Run;
  editing: string;
  onEdit: (id: string) => void;
  result?: Verification;
  clearResult: () => void;
  confirmed: boolean;
}) {
  const t = useText();
  const [shop, setShop] = useState(merchant?.Shop || "");
  const [enabled, setEnabled] = useState(!!merchant?.Enabled);
  const [hasKey, key] = useState(false);
  const [badKey, invalid] = useState(false);
  const [retry, requireKey] = useState(false);
  const token = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const [busy, wait] = useState<"check" | "save" | "">("");
  const shopChanged = shop.trim() !== (merchant?.Shop || "");
  const badShop = id === "cardlink" && !reference.test(shop.trim());
  const required = !merchant || shopChanged || retry;
  const changed =
    shopChanged || enabled !== !!merchant?.Enabled || hasKey || retry;
  const blocked = !!busy || (!!editing && editing !== id);
  const hint =
    id === "cardlink"
      ? t("API-токен магазина Cardlink", "Cardlink shop API token")
      : id === "cryptobot"
        ? t(
            "Токен Crypto Pay · счета в рублях",
            "Crypto Pay token · RUB invoices",
          )
        : t("API-ключ кассы RollyPay", "RollyPay API key");
  function reset() {
    if (token.current) token.current.value = "";
    key(false);
    invalid(false);
    requireKey(false);
    setShop(merchant?.Shop || "");
    setEnabled(!!merchant?.Enabled);
    onEdit("");
    clearResult();
  }
  function mark(nextShop: string, isEnabled: boolean, filled: boolean) {
    onEdit(
      nextShop.trim() !== (merchant?.Shop || "") ||
        isEnabled !== !!merchant?.Enabled ||
        filled ||
        retry
        ? id
        : "",
    );
    clearResult();
  }
  const valid = (value: string) => /^[!-~]{8,512}$/.test(value);
  async function send(check: boolean) {
    if (blocked || locked.current || (check ? !merchant || changed : !changed))
      return;
    const Token = token.current?.value.trim() || "";
    if (!check && (badShop || (Token ? !valid(Token) : required || hasKey))) {
      invalid(!Token || !valid(Token));
      return;
    }
    locked.current = true;
    wait(check ? "check" : "save");
    try {
      if (!check && token.current) {
        token.current.value = "";
        key(false);
      }
      const ok = await run(
        check ? "merchant-check" : "merchant",
        check
          ? { Provider: id }
          : { Provider: id, Token, Shop: shop.trim(), Enabled: enabled },
      );
      if (!check && ok) onEdit("");
      // Do not silently retry a failed replacement with the previous key.
      if (!check && !ok && Token) requireKey(true);
    } finally {
      locked.current = false;
      wait("");
    }
  }
  return (
    <form
      data-register={id}
      data-key-state={
        merchant ? (merchant.Enabled ? "enabled" : "disabled") : "missing"
      }
      className={s.panel + " " + s.register}
      autoComplete="off"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void send(false);
      }}
    >
      <div className={s.meta}>
        <div className={s.line}>
          <h2 className={s.heading}>
            <CreditCard size={19} aria-hidden />
            {name}
          </h2>
          <StatusLabel tone={merchant?.Enabled ? "ok" : "muted"}>
            {merchant?.Enabled
              ? t("Включена", "Enabled")
              : merchant
                ? t("Отключена", "Disabled")
                : t("Нет ключа", "No key")}
          </StatusLabel>
        </div>
        <p>{hint}</p>
      </div>
      {merchant && (
        <div className={s.keyStatus}>
          <div className={s.heading}>
            <KeyRound size={16} aria-hidden />
            <b>
              {merchant.Shop
                ? t("Магазин · ", "Shop · ") + merchant.Shop
                : t("Ключ сохранён", "Key saved")}
            </b>
          </div>
          {confirmed && !changed && !result && (
            <p role="status">
              {t(
                "Настройки сохранены. Проверьте доступ к API.",
                "Settings saved. Test API access.",
              )}
            </p>
          )}
          <ConnectionResult
            result={result}
            pending={busy === "check"}
            provider={id}
          />
          <Button
            type="button"
            data-connection-check={id}
            disabled={blocked || changed}
            loading={busy === "check"}
            variant="outline"
            onClick={() => send(true)}
          >
            {t("Проверить сохранённый ключ", "Test saved key")}
          </Button>
        </div>
      )}
      {!merchant && result && "error" in result && (
        <ConnectionResult result={result} pending={false} provider={id} />
      )}
      <div className={s.registerFields}>
        {id === "cardlink" && (
          <label>
            {t("ID магазина", "Shop ID")}
            <Input
              value={shop}
              required
              invalid={badShop && changed}
              disabled={blocked}
              onChange={(e) => {
                setShop(e.target.value);
                mark(e.target.value, enabled, hasKey);
              }}
            />
            {badShop && changed && (
              <small className={s.invalid}>
                {t(
                  "Укажите 1–128 латинских букв, цифр, дефисов или подчёркиваний.",
                  "Use 1–128 letters (A–Z), digits, hyphens or underscores.",
                )}
              </small>
            )}
          </label>
        )}
        <label>
          {merchant
            ? t("Новый ключ для замены", "Replacement key")
            : t("Секретный ключ", "Secret key")}
          <Input
            name="token"
            autoComplete="new-password"
            type="password"
            required={required}
            invalid={badKey || (retry && !hasKey)}
            ref={token}
            disabled={blocked}
            placeholder={
              !required
                ? t("Оставить прежний", "Keep existing key")
                : t("Введите токен", "Enter token")
            }
            onChange={(e) => {
              const value = e.target.value;
              key(!!value);
              invalid(!!value && !valid(value.trim()));
              mark(shop, enabled, !!value);
            }}
          />
          {badKey ? (
            <small role="alert" className={s.invalid}>
              {t(
                "Нужно от 8 до 512 печатных символов ASCII без пробелов.",
                "Use 8–512 printable ASCII characters without spaces.",
              )}
            </small>
          ) : (
            required &&
            !hasKey &&
            (retry || changed) &&
            !busy && (
              <small className={s.invalid}>
                {retry
                  ? t(
                      "Замена не подтверждена. Введите ключ заново или сбросьте изменения.",
                      "Key not confirmed. Enter it again or reset your edits.",
                    )
                  : shopChanged && merchant
                    ? t(
                        "Для смены магазина нужен новый ключ.",
                        "Changing shops requires a new key.",
                      )
                    : t("Сначала введите ключ.", "Enter a key first.")}
              </small>
            )
          )}
        </label>
      </div>
      <div className={s.registerActions}>
        <label className={s.check}>
          <input
            type="checkbox"
            checked={enabled}
            disabled={blocked}
            onChange={(e) => {
              setEnabled(e.target.checked);
              mark(shop, e.target.checked, hasKey);
            }}
          />
          {t("Принимать оплату", "Accept payments")}
        </label>
        {changed && !busy && (
          <p data-register-draft="">
            {enabled
              ? t(
                  "После сохранения касса сразу начнёт принимать новые заказы.",
                  "The provider will be enabled for new orders as soon as you save.",
                )
              : t(
                  "После сохранения новые счета здесь не выставляются.",
                  "After saving, this provider won't issue new invoices.",
                )}
          </p>
        )}
        <div className={s.actions}>
          <Button
            type="submit"
            disabled={
              blocked || !changed || badKey || badShop || (required && !hasKey)
            }
            loading={busy === "save"}
          >
            {t("Сохранить кассу", "Save provider")}
          </Button>
          {changed && (
            <Button
              type="button"
              disabled={!!busy}
              onClick={reset}
              variant="outline"
            >
              {t("Сбросить", "Reset")}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}

export function Registers({
  summary,
  domain,
  run,
  onDirty,
  checks,
  savingProvider,
  clearResult,
}: {
  summary: Summary;
  domain: string;
  run: Run;
  onDirty?: (value: boolean) => void;
  checks: Record<string, Verification>;
  savingProvider: string;
  clearResult: (provider: string) => void;
}) {
  const t = useText();
  const [editing, select] = useState("");
  const edit = (id: string) => {
    select(id);
    onDirty?.(!!id);
  };
  const enabled = summary.Merchants?.filter((m) => m.Enabled).length || 0;
  return (
    <div className={s.stack}>
      <section className={s.panel}>
        <div className={s.line}>
          <div className={s.heading}>
            <span className={s.symbol}>
              <LockKeyhole size={19} aria-hidden />
            </span>
            <div>
              <h2>{t("Приём платежей", "Payment processing")}</h2>
              <small>
                {domain
                  ? "https://" + domain + "/shop"
                  : t("Укажите домен выдачи", "Set the delivery domain")}
              </small>
            </div>
          </div>
          <StatusLabel tone={enabled ? "ok" : "muted"}>
            {t("Включено касс · ", "Enabled providers · ")}
            {enabled} / {merchants.length}
          </StatusLabel>
        </div>
        <div className={s.paymentGuide}>
          <p>
            <b>{t("Проверка ключа", "Testing a key")}</b>
            {t(
              "Сохраните ключ с выключенным приёмом оплаты, проверьте доступ и затем включите кассу.",
              "Save a key with payments disabled, test access, then enable the provider.",
            )}
          </p>
          <p>
            <b>{t("Сохранение", "Saving settings")}</b>
            {t(
              "Изменения действуют сразу. После отключения кассы панель продолжит проверять уже выставленные счета.",
              "Changes apply immediately. The panel still checks existing invoices after you disable a provider.",
            )}
          </p>
        </div>
        {editing && (
          <div className={s.notice} role="status">
            {t(
              "Сохраните изменения этой кассы или сбросьте их перед настройкой другой.",
              "Save or reset this provider before editing another.",
            )}
          </div>
        )}
      </section>
      <div className={s.registers}>
        {merchants.map(([id, name]) => (
          <Register
            key={id}
            id={id}
            name={name}
            merchant={summary.Merchants?.find((m) => m.Provider === id)}
            run={run}
            editing={editing}
            onEdit={edit}
            result={checks[id]}
            confirmed={savingProvider === id}
            clearResult={() => clearResult(id)}
          />
        ))}
      </div>
    </div>
  );
}

function Transaction({
  run,
  balance,
  order,
  recheck = false,
}: {
  run: Run;
  balance?: Balance;
  order?: Report["Orders"][number];
  recheck?: boolean;
}) {
  const t = useText();
  const [amount, change] = useState(0),
    [ref, identify] = useState(""),
    [confirm, ask] = useState(false),
    [busy, wait] = useState(false);
  const active = useRef(false);
  const [valid, validate] = useState(true);
  const currency = balance?.Currency || order?.Currency || "RUB";
  const scale = currency === "RUB" ? 100 : 1;
  const max = balance
    ? balance.Available
    : order
      ? order.Amount - order.Returned
      : 0;
  const missing = recheck && order?.CanDismiss === true;
  const refOK = reference.test(ref.trim()) || (recheck && !missing && !ref.trim());
  const allowed =
    valid &&
    refOK &&
    (recheck || (amount >= 1 && amount <= max && Number.isSafeInteger(amount)));
  const label = balance
    ? t("Зарезервировать", "Reserve")
    : recheck
      ? t("Сверить с кассой", "Check invoice")
      : t("Учесть возврат", "Record refund");
  async function submit(dismiss = false) {
    if (active.current || (dismiss ? !missing || !order || !!ref.trim() : !allowed))
      return;
    active.current = true;
    wait(true);
    try {
      if (dismiss && order) {
        await run("dismiss", { Payment: order.ID });
        return;
      }
      const Reference = ref.trim();
      const done = balance
        ? await run("reserve", {
            Beneficiary: balance.Beneficiary,
            Currency: currency,
            Amount: amount,
            Reference,
          })
        : order &&
          (recheck
            ? await run("recheck", { Payment: order.ID, Reference })
            : await run("reverse", {
                Payment: order.ID,
                Reference,
                Amount: amount,
              }));
      if (done) {
        change(0);
        identify("");
      }
    } finally {
      ask(false);
      wait(false);
      active.current = false;
    }
  }
  return (
    <form
      className={s.section}
      onSubmit={(e) => {
        e.preventDefault();
        if (
          !allowed ||
          busy ||
          e.currentTarget.querySelector("[aria-invalid=true]")
        )
          return;
        if (!confirm) return ask(true);
        void submit();
      }}
    >
      <div className={s.grid} inert={confirm || busy || undefined}>
        {!recheck && (
          <Field
            value={amount}
            onValidity={validate}
            scale={scale}
            max={max / scale}
            label={
              balance
                ? t("Резерв", "Reserve") + " · " + currency
                : t("Сумма возврата, ₽", "Refund, ₽")
            }
            onChange={change}
          />
        )}
        <label>
          {balance
            ? t("Номер операции", "Transaction reference")
            : recheck
              ? t(
                  "ID счёта · если ещё не привязан",
                  "Invoice ID · if not linked",
                )
              : t("Номер возврата", "Refund reference")}
          <Input
            value={ref}
            disabled={busy}
            maxLength={128}
            onChange={(e) => identify(e.target.value)}
            invalid={!!ref.trim() && !refOK}
          />
          {!!ref.trim() && !refOK && (
            <span className={s.invalid}>
              {t(
                "Латинские буквы, цифры, дефис и подчёркивание",
                "Letters A–Z, digits, hyphens and underscores",
              )}
            </span>
          )}
        </label>
      </div>
      {confirm ? (
        <div className={s.confirm} role="group" aria-label={label}>
          <strong>
            {label}
            {recheck
              ? ""
              : " · " + money(amount, currency, t("ru-RU", "en-GB"))}
          </strong>
          <p>
            {balance
              ? t(
                  "Сумма станет недоступна для других заявок до оплаты или отмены.",
                  "The amount stays reserved until paid or released.",
                )
              : recheck
                ? t(
                    "Проверяется состояние счёта без создания нового платежа.",
                    "Checks the existing invoice without creating a payment.",
                  )
                : t(
                    "Подтверждайте только возврат, уже выполненный в кассе. Сумма будет вычтена из расчётов.",
                    "Only confirm a completed refund. The amount will be deducted from settlements.",
                  )}
          </p>
          <div className={s.actions}>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => ask(false)}
            >
              {t("Назад", "Back")}
            </Button>
            <Button type="submit" loading={busy} disabled={!allowed}>
              {t("Подтвердить", "Confirm")}
            </Button>
          </div>
        </div>
      ) : (
        <div className={s.actions}>
          <Button type="submit" variant="outline" disabled={busy || !allowed}>
            {label}
          </Button>
          {missing && order && (
            <Button
              type="button"
              variant="outline"
              disabled={busy || !!ref.trim()}
              loading={busy}
              onClick={() => {
                if (window.confirm(
                  t(
                    "Проверьте заказ " + order.ID + " в кассе. Подтверждаете, что счёт не создан и оплаты нет? Клиент сможет оформить новый заказ.",
                    "Check order " + order.ID + " with the provider. Confirm no invoice or payment exists? The customer will be able to order again.",
                  ),
                )) void submit(true);
              }}
            >
              {t("Закрыть без счёта", "Close without invoice")}
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

function statusText(t: T): Record<string, string> {
  return {
    pending: t("Ожидает", "Pending"),
    verify: t("Сверка", "Checking"),
    refund_check: t("Сверка возврата", "Checking refund"),
    paid: t("Выдача", "Processing"),
    delivered: t("Выдано", "Delivered"),
    refunded: t("Возврат", "Refunded"),
    creating: t("Создаётся", "Creating"),
    review: t("Нужна сверка", "Review needed"),
    invoiced: t("Выставлен", "Invoiced"),
    closed: t("Закрыт · сверка", "Closed · review"),
    cancelled: t("Отменён", "Cancelled"),
    failed: t("Закрыт", "Failed"),
  };
}

export function Finance({
  summary: x,
  report,
  run,
}: {
  summary: Summary;
  report: Report;
  run: Run;
}) {
  const t = useText();
  const locale = t("ru-RU", "en-GB");
  const [choice, ask] = useState<{ item: Payout; action: Decision }>();
  const [done, remember] = useState<string[]>([]);
  const [busy, wait] = useState(false);
  const posted = useRef(false);
  const status = statusText(t);
  useEffect(() => {
    ask(undefined);
    remember([]);
  }, [x.ID]);
  useEffect(() => {
    if (choice && !x.Payouts?.some((p) => matches(p, choice.item)))
      ask(undefined);
  }, [choice, x.Payouts]);
  async function submit(p: Payout) {
    if (
      posted.current ||
      done.includes(p.ID) ||
      !choice ||
      !matches(p, choice.item) ||
      p.State !== "reserved"
    )
      return;
    posted.current = true;
    wait(true);
    try {
      if (await run(choice.action, { Payment: p.ID }))
        remember((old) => [...old, p.ID]);
    } finally {
      ask(undefined);
      wait(false);
      posted.current = false;
    }
  }
  return (
    <div className={s.stack} data-franchise-finance="">
      <section className={s.panel}>
        <div className={s.heading}>
          <span className={s.symbol}>
            <Wallet size={19} aria-hidden />
          </span>
          <div>
            <h2>{t("Заявки и резервы", "Requests and reservations")}</h2>
            <small>
              {t(
                "Переведите деньги вручную и только затем отметьте выплату.",
                "Transfer the money manually before marking it paid.",
              )}
            </small>
          </div>
        </div>
        {!x.Payouts?.length ? (
          <div className={s.empty}>
            {t("Заявок пока нет", "No requests yet")}
          </div>
        ) : (
          x.Payouts.map((p) => (
            <PayoutRow
              key={p.ID}
              item={p}
              busy={busy}
              disabled={busy || !!choice || done.includes(p.ID)}
              action={
                choice && matches(choice.item, p) ? choice.action : undefined
              }
              onChoose={(action) =>
                ask(action ? { item: p, action } : undefined)
              }
              onSubmit={() => void submit(p)}
            />
          ))
        )}
      </section>
      {!x.Balances?.length && (
        <div className={s.notice}>
          {t(
            "Баланс появится после выдачи оплаченной подписки.",
            "Balances appear after a paid subscription is delivered.",
          )}
        </div>
      )}
      {x.Balances?.map((b) => {
        const cash = (v: number) => money(v, b.Currency, locale);
        return (
          <section className={s.panel} key={b.Beneficiary + b.Currency}>
            <div className={s.line}>
              <h2>
                {t("Баланс", "Balance")} · ID {b.Beneficiary}
              </h2>
              <div className={s.meta}>
                <small>
                  {b.Available < 0
                    ? t("Долг", "Debt")
                    : t("Доступно", "Available")}
                </small>
                <strong className={s.amount}>
                  {cash(Math.abs(b.Available))}
                </strong>
              </div>
            </div>
            <div className={s.stats}>
              <Stat name={t("Начислено", "Earned")} value={cash(b.Earned)} />
              <Stat name={t("Ожидает", "Waiting")} value={cash(b.Waiting)} />
              <Stat
                name={t("В резерве", "Reserved")}
                value={cash(b.Reserved)}
              />
              <Stat name={t("Выплачено", "Paid")} value={cash(b.Paid)} />
            </div>
            {b.Available > 0 && (
              <details>
                <summary>{t("Создать резерв", "Create reservation")}</summary>
                <Transaction key={b.Available} balance={b} run={run} />
              </details>
            )}
          </section>
        );
      })}
      <section className={s.panel}>
        <h2>{t("Заказы", "Orders")}</h2>
        {!report.Orders?.length && (
          <div className={s.empty}>
            {t("Заказов ещё нет.", "No orders yet.")}
          </div>
        )}
        {report.Orders?.map((o) => (
          <details key={o.ID} className={s.order}>
            <summary>
              <span>{o.Plan || o.ID}</span>
              <span>
                {o.Currency === "TRIAL"
                  ? t("Пробный", "Trial")
                  : money(o.Amount, o.Currency, locale)}
              </span>
              <span>{status[o.Status] || o.Status}</span>
            </summary>
            <div className={s.section}>
              <small>
                {date(o.At, locale)} · Telegram ID {o.Chat} · {o.Provider} ·{" "}
                {o.ID}
              </small>
              {o.Returned > 0 && (
                <p>
                  {t("Возвращено", "Refunded")}{" "}
                  {money(o.Returned, o.Currency, locale)} ·{" "}
                  {t("Остаток", "Remaining")}{" "}
                  {money(o.Amount - o.Returned, o.Currency, locale)}
                </p>
              )}
              {o.Detail && <p>{o.Detail}</p>}
              {(o.Status === "review" ||
                (o.Currency === "RUB" &&
                  o.Status === "delivered" &&
                  o.Returned < o.Amount)) && (
                <Transaction
                  key={o.Status + ":" + o.Returned}
                  order={o}
                  run={run}
                  recheck={o.Status === "review"}
                />
              )}
            </div>
          </details>
        ))}
      </section>
    </div>
  );
}

export function Tariff({
  p,
  trial = false,
  cat,
  onChange,
  onRemove,
}: {
  p: Plan;
  trial?: boolean;
  cat: Catalog;
  onChange: (change: Partial<Plan>) => void;
  onRemove: () => void;
}) {
  const t = useText();
  const [removing, ask] = useState(false);
  const fields = [
    ["Days", t("Срок, дней", "Duration, days"), 1, 3660],
    ["Devices", t("Устройства", "Devices"), 1, 100],
    ["GB", t("Трафик, ГБ", "Data, GB"), 0, 100000],
    ["ExtraGB", t("Второй ключ, ГБ", "Second key, GB"), 0, 100000],
  ] as const;
  return (
    <section data-tariff={trial ? "trial" : "paid"} className={s.panel}>
      <div className={s.line}>
        <div className={s.heading}>
          <span className={s.symbol}>
            <CircleDollarSign size={19} aria-hidden />
          </span>
          <div>
            <h2>
              {trial
                ? t("Пробный период", "Trial")
                : p.Name || t("Новый тариф", "New plan")}
            </h2>
            <small>
              {trial
                ? t("Бесплатно", "Free")
                : money(p.Kopecks || 0, "RUB", t("ru-RU", "en-GB"))}{" "}
              · {p.Days} {t("дн.", "days")}
            </small>
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => ask(!removing)}
        >
          {t("Убрать", "Remove")}
        </Button>
      </div>
      {removing && (
        <div className={s.confirm}>
          <strong>
            {t(
              "Убрать тариф из черновика?",
              "Remove this plan from the draft?",
            )}
          </strong>
          <div className={s.actions}>
            <Button type="button" variant="outline" onClick={() => ask(false)}>
              {t("Назад", "Back")}
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                ask(false);
                onRemove();
              }}
            >
              {t("Убрать тариф", "Remove plan")}
            </Button>
          </div>
        </div>
      )}
      <div className={s.grid}>
        <label>
          {t("Название", "Name")}
          <Input
            value={p.Name}
            maxLength={32}
            onChange={(e) => onChange({ Name: e.target.value })}
          />
        </label>
        {!trial && (
          <Field
            value={p.Kopecks ?? 0}
            label={t("Цена, ₽", "Price, ₽")}
            max={1000000}
            scale={100}
            onChange={(Kopecks) => onChange({ Kopecks })}
          />
        )}
      </div>
      {!trial && (
        <label>
          {t("Описание на странице оплаты", "Checkout description")}
          <Textarea
            rows={2}
            maxLength={600}
            value={p.Description || ""}
            onChange={(e) => onChange({ Description: e.target.value })}
          />
        </label>
      )}
      <div className={s.grid}>
        {fields.map(([k, label, min, max]) => (
          <Field
            key={k}
            value={p[k] || 0}
            label={label}
            min={min}
            max={max}
            onChange={(v) => onChange({ [k]: v })}
          />
        ))}
      </div>
      <small>
        {t(
          "0 ГБ для основного ключа означает безлимитный трафик.",
          "Set the main key to 0 GB for unlimited traffic.",
        )}
      </small>
      {!trial && (
        <>
          <label className={s.check}>
            <input
              type="checkbox"
              checked={p.PartnerRate != null}
              onChange={(e) =>
                onChange({ PartnerRate: e.target.checked ? 0 : undefined })
              }
            />
            {t(
              "Отдельная доля партнёра на этом тарифе",
              "Override partner share for this plan",
            )}
          </label>
          {p.PartnerRate != null && (
            <Field
              label={t("Доля на тарифе, %", "Plan share, %")}
              max={100}
              value={p.PartnerRate}
              scale={100}
              onChange={(PartnerRate) => onChange({ PartnerRate })}
            />
          )}
        </>
      )}
      {(["Squads", "Extra"] as const).map((key) => (
        <details key={key}>
          <summary>
            {key === "Squads"
              ? t("Внутренние сквады", "Internal squads")
              : t("Сквады второго ключа", "Second key squads")}{" "}
            · {p[key].length}
          </summary>
          <div className={s.section}>
            {!cat.Internal?.length && (
              <p>
                {t(
                  "Выберите подключение Remnawave.",
                  "Choose a Remnawave connection.",
                )}
              </p>
            )}
            {[
              ...new Set([
                ...(cat.Internal?.map((x) => x.uuid) || []),
                ...p[key],
              ]),
            ].map((id) => (
              <label key={id} className={s.check}>
                <input
                  type="checkbox"
                  checked={p[key].includes(id)}
                  disabled={
                    !p[key].includes(id) &&
                    (p[key].length >= 48 ||
                      p[key === "Squads" ? "Extra" : "Squads"].includes(id))
                  }
                  onChange={(e) =>
                    onChange({
                      [key]: e.target.checked
                        ? [...p[key], id]
                        : p[key].filter((x) => x !== id),
                    })
                  }
                />
                {cat.Internal?.find((x) => x.uuid === id)?.name || id}
              </label>
            ))}
          </div>
        </details>
      ))}
    </section>
  );
}

export function CalculatorCard({ b, plans }: { b: Business; plans: Plan[] }) {
  const t = useText();
  const [index, select] = useState(0);
  const [simulation, simulate] = useState<string>();
  const priced = plans.filter((p) => !!p.Kopecks);
  const current = priced[index] || priced[0];
  const example = simulation ?? String(b.Promo ? b.PromoPercent : 0);
  const percent = units(example);
  const cash = (v: number) => money(v, "RUB", t("ru-RU", "en-GB"));
  const messages = {
    invalid: t(
      "Проверьте цену, долю и Telegram ID партнёра.",
      "Check the price, share and partner Telegram ID.",
    ),
    limit: t(
      "Скидка выше установленного потолка.",
      "The discount exceeds the cap.",
    ),
    share: t(
      "Скидка превышает долю партнёра на этом тарифе.",
      "Discount exceeds the partner share on this plan.",
    ),
    floor: t(
      "Цена после скидки ниже минимальной.",
      "The discounted price is below the minimum.",
    ),
    budget: t(
      "Даже одной скидке не хватит месячного бюджета.",
      "The monthly budget cannot cover this discount.",
    ),
    rounding: t(
      "Скидка меньше копейки. Код не сработает.",
      "The discount is below one kopeck. The code won’t apply.",
    ),
  };
  if (!current)
    return (
      <div className={s.notice}>
        {t(
          "Укажите цену тарифа для примера расчёта.",
          "Enter a plan price to preview the split.",
        )}
      </div>
    );
  const result =
    percent === undefined ? undefined : preview(b, current, percent);
  return (
    <section data-promo-example="" className={s.panel}>
      <h2 className={s.heading}>
        <Calculator size={19} aria-hidden />
        {t("Расчёт оплаты", "Payment breakdown")}
      </h2>
      <div className={s.grid}>
        <label>
          {t("Тариф", "Plan")}
          <select
            value={priced.indexOf(current)}
            onChange={(e) => select(Number(e.target.value))}
          >
            {priced.map((p, i) => (
              <option key={i} value={i}>
                {p.Name || "#" + (i + 1)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("Пример скидки, %", "Test discount, %")}
          <Input
            inputMode="numeric"
            value={example}
            onChange={(e) => simulate(e.target.value)}
          />
        </label>
      </div>
      {simulation !== undefined && (
        <Button
          type="button"
          variant="outline"
          onClick={() => simulate(undefined)}
        >
          {t("Вернуть условия промокода", "Use promo settings")}
        </Button>
      )}
      <div className={s.estimate} aria-live="polite">
        <div>
          {t("Полная цена", "Full price")}
          <b>{cash(current.Kopecks!)}</b>
        </div>
        {!result ? (
          <p className={s.invalid}>
            {t(
              "Укажите целую скидку в процентах.",
              "Enter a whole percentage.",
            )}
          </p>
        ) : "problem" in result ? (
          <p className={s.invalid}>{messages[result.problem!]}</p>
        ) : (
          <>
            <div>
              {t("Скидка", "Discount")} · {percent}%
              <b>{cash(result.discount)}</b>
            </div>
            <div data-share="paid">
              {t("Клиент платит", "Customer pays")}
              <b>{cash(result.paid)}</b>
            </div>
            <div data-share="partner">
              {t("Партнёру", "Partner")}
              <b>{cash(result.partner)}</b>
            </div>
            <div data-share="platform">
              {t("Вам до расходов", "Platform before costs")}
              <b>{cash(result.platform)}</b>
            </div>
          </>
        )}
      </div>
      <small>
        {t(
          "Пример без учёта уже потраченного бюджета и числа активаций. Процент здесь не меняет настройки.",
          "This example excludes previous spending and redemptions. The test percentage does not change settings.",
        )}
      </small>
    </section>
  );
}

export function Rules({
  b,
  set,
  plans,
  published = false,
  hideCalculator = false,
}: {
  b: Business;
  set: (v: Partial<Business>) => void;
  plans: Plan[];
  published?: boolean;
  hideCalculator?: boolean;
}) {
  const t = useText();
  const personal = b.Personal ?? [];
  const missingPartner =
    !b.Partner && plans.some((plan) => plan.PartnerRate != null);
  const belowFloor = plans.find(
    (plan) => !!plan.Kopecks && plan.Kopecks < b.Floor,
  );
  const cap = partner(b.Partner)
    ? Math.min(Math.floor(b.Rate / 100), b.MaxDiscount)
    : 0;
  const update = (index: number, patch: Partial<(typeof personal)[number]>) =>
    set({
      Personal: personal.map((d, i) => (i === index ? { ...d, ...patch } : d)),
    });
  return (
    <div className={s.stack}>
      <section data-partner-rules="" className={s.panel}>
        <div className={s.line}>
          <h2 className={s.heading}>
            <BadgePercent size={19} aria-hidden />
            {t("Условия партнёра", "Partner terms")}
          </h2>
          <StatusLabel tone={published ? "ok" : "muted"}>
            {published
              ? t("Опубликовано", "Published")
              : t("Черновик", "Draft")}
          </StatusLabel>
        </div>
        <label>
          {t("Telegram ID владельца", "Partner Telegram ID")}
          <Input
            inputMode="numeric"
            value={b.Partner}
            invalid={missingPartner || (!!b.Partner && !partner(b.Partner))}
            onChange={(e) => {
              const Partner = e.target.value.trim();
              set({ Partner, Rate: !Partner ? 0 : b.Partner ? b.Rate : 5000 });
            }}
          />
          {!!b.Partner && !partner(b.Partner) && (
            <span className={s.invalid}>
              {t(
                "Укажите числовой ID без пробелов.",
                "Use a numeric ID without spaces.",
              )}
            </span>
          )}
          {missingPartner && (
            <span className={s.invalid}>
              {t(
                "Укажите Telegram ID или отключите отдельную долю партнёра в тарифах.",
                "Enter a Telegram ID or remove the partner share overrides from your plans.",
              )}
            </span>
          )}
        </label>
        <div className={s.grid}>
          <Field
            label={t("Доля партнёра, %", "Partner share, %")}
            key={b.Partner ? "partner" : "none"}
            disabled={!b.Partner}
            max={100}
            value={b.Rate}
            scale={100}
            onChange={(Rate) => set({ Rate })}
          />
          <Field
            label={t("Ожидание, дней", "Hold, days")}
            max={365}
            value={b.Hold}
            onChange={(Hold) => set({ Hold })}
          />
        </div>
        <div className={s.heading}>
          <span className={s.symbol}>
            <Clock3 size={18} aria-hidden />
          </span>
          <p>
            {t(
              "Отсчёт начинается с оплаты. Вывод доступен после выдачи подписки и окончания ожидания.",
              "The hold starts at payment. Funds become available after delivery and the end of the hold.",
            )}
          </p>
        </div>
      </section>
      <section className={s.panel}>
        <h2>{t("Промокоды и скидки", "Promo codes and discounts")}</h2>
        <div className={s.notice}>
          <strong>
            {cap > 0
              ? t(
                  "Новые промокоды партнёра до " + cap + "%",
                  "New partner codes up to " + cap + "%",
                )
              : t(
                  "Создание промокодов отключено",
                  "New partner codes disabled",
                )}
          </strong>
          <p>
            {cap > 0
              ? t(
                  "В Telegram через /partner. Скидка целиком вычитается из доли партнёра. На отдельных тарифах действует их собственная доля.",
                  "Available via /partner in Telegram. The partner funds the entire discount. Plan overrides apply.",
                )
              : t(
                  "Нужны Telegram ID, доля от 1% и ненулевой потолок.",
                  "Set a Telegram ID, a share of at least 1% and a positive discount cap.",
                )}
          </p>
          {!published && (
            <small>
              {t(
                "Условия изменятся после публикации бота.",
                "These terms take effect after publishing the bot.",
              )}
            </small>
          )}
        </div>
        <div className={s.grid}>
          <Field
            label={t("Потолок, %", "Discount cap, %")}
            value={b.MaxDiscount}
            max={99}
            onChange={(MaxDiscount) => set({ MaxDiscount })}
          />
          <Field
            label={t("Мин. цена, ₽", "Minimum price, ₽")}
            issue={
              belowFloor
                ? t(
                    "Минимум выше цены тарифа",
                    "Minimum exceeds the plan price",
                  ) +
                  " · " +
                  (belowFloor.Name ||
                    money(belowFloor.Kopecks!, "RUB", t("ru-RU", "en-GB")))
                : undefined
            }
            value={b.Floor}
            scale={100}
            max={1000000}
            onChange={(Floor) => set({ Floor })}
          />
          <Field
            label={t("Активаций в месяц", "Monthly redemptions")}
            value={b.PromoUses}
            max={100000}
            onChange={(PromoUses) => set({ PromoUses })}
          />
          <Field
            label={t("Бюджет в месяц, ₽", "Monthly budget, ₽")}
            value={b.Budget}
            scale={100}
            max={100000000}
            onChange={(Budget) => set({ Budget })}
          />
        </div>
        <small>
          {t(
            "Потолок 0% отключает скидки. Ноль в бюджете или активациях снимает соответствующий месячный лимит.",
            "A 0% cap disables discounts. A zero budget or redemption count removes that monthly limit.",
          )}
        </small>
        <div className={s.section}>
          <h3>{t("Промокод платформы", "Platform promo code")}</h3>
          <div className={s.grid}>
            <label>
              {t("Код · необязательно", "Code · optional")}
              <Input
                value={b.Promo}
                maxLength={32}
                invalid={!!b.Promo && !reference.test(b.Promo)}
                onChange={(e) => set({ Promo: e.target.value.trim() })}
              />
              {!!b.Promo && !reference.test(b.Promo) && (
                <span className={s.invalid}>
                  {t(
                    "Латинские буквы, цифры, дефис и подчёркивание",
                    "Letters A–Z, digits, hyphens and underscores",
                  )}
                </span>
              )}
            </label>
            <Field
              label={t("Скидка, %", "Discount, %")}
              value={b.PromoPercent}
              min={b.Promo ? 1 : 0}
              max={b.MaxDiscount}
              onChange={(PromoPercent) => set({ PromoPercent })}
            />
          </div>
        </div>
        <details>
          <summary>
            {t("Личные скидки", "Personal discounts")} · {personal.length} / 100
          </summary>
          <div className={s.section}>
            <p>
              {t(
                "Берётся большая скидка. При равенстве действует личная. Дата включительно по Москве.",
                "The larger discount applies. Personal discounts win ties. End dates include the full day in Moscow.",
              )}
            </p>
            {personal.map((d, i) => (
              <div className={s.subpanel} key={i}>
                <label>
                  {t("Telegram ID клиента", "Customer Telegram ID")}
                  <Input
                    value={d.Chat}
                    inputMode="numeric"
                    required
                    invalid={
                      !partner(d.Chat) ||
                      personal.some((q, k) => k !== i && q.Chat === d.Chat)
                    }
                    onChange={(e) => update(i, { Chat: e.target.value.trim() })}
                  />
                  {(!partner(d.Chat) ||
                    personal.some((q, k) => k !== i && q.Chat === d.Chat)) && (
                    <span className={s.invalid}>
                      {t(
                        "Укажите числовой ID без повторов.",
                        "Enter a unique numeric ID.",
                      )}
                    </span>
                  )}
                </label>
                <div className={s.grid}>
                  <Field
                    label={t("Скидка, %", "Discount, %")}
                    value={d.Percent}
                    min={1}
                    max={b.MaxDiscount}
                    onChange={(Percent) => update(i, { Percent })}
                  />
                  <label>
                    {t("Действует до", "Valid until")}
                    <Input
                      type="date"
                      value={d.Until}
                      required
                      onChange={(e) => update(i, { Until: e.target.value })}
                    />
                  </label>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    set({ Personal: personal.filter((_, k) => k !== i) })
                  }
                >
                  {t("Убрать скидку", "Remove discount")}
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              leftIcon={<Plus size={16} />}
              disabled={personal.length >= 100 || !b.MaxDiscount}
              onClick={() =>
                set({
                  Personal: [...personal, { Chat: "", Until: "", Percent: 0 }],
                })
              }
            >
              {t("Добавить личную скидку", "Add personal discount")}
            </Button>
          </div>
        </details>
      </section>
      {!hideCalculator && <CalculatorCard b={b} plans={plans} />}
    </div>
  );
}
