"use client";

import { useRef, useState } from "react";
import {
  CalendarClock,
  Check,
  ChevronRight,
  Gift,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  Smartphone,
  Sparkles,
  Wallet,
  Webhook,
} from "lucide-react";
import { Button } from "@/components/new/button";
import { Dialog } from "@/components/new/dialog";
import { Input } from "@/components/new/input";
import { Select } from "@/components/new/select";
import { useText } from "@/lib/state";
import type { Config, Item, Payload } from "./model";
import type { Text } from "./workspace";
import {
  changeDelay,
  changeTemplate,
  fillExample,
  schedule,
  templateFor,
  usableCatalog,
  validTemplate,
  type NoticeCatalog,
  type NoticeKind,
  type NoticeSettings,
} from "./notices";
import s from "./panel.module.css";
import a from "./automations.module.css";

type Props = {
  config: Config;
  catalog?: NoticeCatalog;
  item?: Item;
  dirty: boolean;
  editable: boolean;
  update: (change: Partial<Config>) => void;
  run: (action: string, payload: Payload) => Promise<boolean>;
};
const groups = [
  { keys: ["expiry"], icon: CalendarClock, tone: "mint" },
  { keys: ["trial"], icon: Sparkles, tone: "violet" },
  { keys: ["device"], icon: Smartphone, tone: "blue" },
  { keys: ["paid", "addon", "declined"], icon: Wallet, tone: "amber" },
  { keys: ["credit", "days"], icon: Gift, tone: "violet" },
] as const;
const names = (t: Text) => ({
  trial: t("Пробный период не активирован", "Trial not activated"),
  expiry: t("Подписка скоро закончится", "Subscription ending soon"),
  device: t("Новое устройство", "New device"),
  paid: t("Оплата подписки", "Subscription payment"),
  addon: t("Оплата дополнения", "Add-on payment"),
  declined: t("Ошибка оплаты", "Payment declined"),
  credit: t("Деньги на балансе", "Account credit"),
  days: t("Бонусные дни", "Extra days"),
});
function actionLabel(t: Text, key: string): string {
  const labels: Record<string, string> = {
    home: t("Главное меню", "Main menu"),
    trial: t("Активировать пробный период", "Activate trial"),
    renew: t("Продлить подписку", "Renew subscription"),
    account: t("Моя подписка", "My subscription"),
    devices: t("Меню устройств", "Devices"),
    support: t("Поддержка", "Support"),
    invite: t("Приглашения", "Invitations"),
    none: t("Без кнопки", "No button"),
  };
  return labels[key] || key;
}
function scopeOptions(t: Text) {
  return [
    { value: "all", label: t("Пробная и платная", "Trial and paid") },
    { value: "trial", label: t("Только пробная", "Trial only") },
    { value: "paid", label: t("Только платная", "Paid only") },
  ];
}
function gapOptions(t: Text) {
  return [
    { value: "0", label: t("Не повторять", "Do not repeat") },
    { value: "24", label: t("Раз в сутки", "Every day") },
    { value: "48", label: t("Раз в 2 дня", "Every two days") },
    { value: "72", label: t("Раз в 3 дня", "Every three days") },
  ];
}
function summary(t: Text, settings: NoticeSettings, k: NoticeKind) {
  if (k === "device")
    return t("При первом подключении устройства", "When a new device connects");
  if (k === "declined" || k === "paid" || k === "addon")
    return t(
      "Подписка, дополнения и отказы",
      "Subscriptions, add-ons and declines",
    );
  if (k === "days" || k === "credit")
    return t(
      "Зачисление денег и продление подписки",
      "Account credits and extensions",
    );
  const { delay, gap } = schedule(settings, k);
  return (
    (k === "trial"
      ? t("Через " + delay + " ч. после /start", delay + " h after /start")
      : t("За " + delay + " дн. до окончания", delay + " d before expiry")) +
    " · " +
    gapOptions(t)
      .find((x) => Number(x.value) === gap)
      ?.label.toLowerCase()
  );
}
function Toggle({
  on,
  label,
  change,
  disabled,
}: {
  on: boolean;
  label: string;
  change: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={a.toggle}
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={change}
      disabled={disabled}
    >
      <span />
    </button>
  );
}

type PreviewProps = {
  settings: NoticeSettings;
  kind: NoticeKind;
  catalog: NoticeCatalog;
  config: Config;
};
function Preview({ settings, kind, catalog, config }: PreviewProps) {
  const t = useText(),
    template = templateFor(settings, catalog, kind);
  const [now] = useState(() => Date.now());
  const format = (offset: number, timeOnly = false) =>
    new Intl.DateTimeFormat(t("ru-RU", "en-GB"), {
      timeZone: "Europe/Moscow",
      ...(timeOnly
        ? { hour: "2-digit", minute: "2-digit" }
        : { day: "numeric", month: "short" }),
    }).format(new Date(now + offset * 3600000));
  const end = (settings.ExpiryDays || 3) * 24;
  const payment = kind === "paid" || kind === "addon";
  const action =
    template.Action === "devices" && !config.Cabinet?.Enabled
      ? "account"
      : template.Action;
  const timer =
    kind === "trial" || kind === "expiry" ? schedule(settings, kind) : null;
  const date =
    kind === "expiry"
      ? end
      : kind === "days"
        ? 24 * (settings.ReferralDays ?? 5)
        : 30 * 24;
  const sample = fillExample(template.Text, {
    имя: t("Анна", "Anna"),
    тариф:
      (settings.ExpiryScope === "trial" && kind === "expiry"
        ? config.Trial?.Name || t("Пробный доступ", "Trial")
        : config.Plans[0]?.Name) || t("Плюс", "Plus"),
    дата:
      new Date(now + date * 3600000).toLocaleDateString("ru-RU", {
        timeZone: "Europe/Moscow",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }) +
      " " +
      format(date, true) +
      " МСК",
    осталось: end / 24 + " д. 0 ч.",
    устройство: "iPhone 15 · iOS 18",
    сумма: "490,00 ₽",
    дополнение: t("20 ГБ трафика", "20 GB of traffic"),
    бонус:
      ((490 * (settings.ReferralPercent ?? 10)) / 100)
        .toFixed(2)
        .replace(".", ",") + " ₽",
    баланс: "854,00 ₽",
    дни: (settings.ReferralDays ?? 5) + " дн.",
  });
  return (
    <>
      <div className={a.meta}>
        <span className={a.badge} data-paused={template.Paused}>
          {template.Paused ? t("На паузе", "Paused") : t("Включено", "Enabled")}
        </span>
        <small>
          {kind === "expiry"
            ? scopeOptions(t).find(
                (o) => o.value === (settings.ExpiryScope || "all"),
              )?.label
            : kind === "trial"
              ? t(
                  "Без пробного периода и покупок",
                  "No prior trial or purchases",
                )
              : names(t)[kind]}
        </small>
      </div>
      <div className={a.chat}>
        <div className={a.chatHeader}>
          <span>
            <Send size={17} aria-hidden />
          </span>
          <div>
            <strong>{config.Name || "Axottle"}</strong>
            <div>{t("бот", "bot")}</div>
          </div>
        </div>
        <div className={a.wall}>
          <div className={a.bubble} data-notice-example="">
            {payment && (
              <div className={a.access}>
                {t(
                  "Подписка и ссылки для подключения",
                  "Subscription details and access links",
                )}
              </div>
            )}
            {sample}
            <time>{format(0, true)}</time>
          </div>
          {action !== "none" && (
            <div className={a.chatButton}>{actionLabel(t, action)}</div>
          )}
          {timer && (
            <div className={a.chatButton}>
              {t("Настроить напоминания", "Reminder settings")}
            </div>
          )}
        </div>
      </div>
      {timer && (
        <div className={a.timeline}>
          <div className={s.spread}>
            <strong>{t("Пример расписания", "Sample schedule")}</strong>
            <small>{t("МСК", "MSK")}</small>
          </div>
          <small>
            {kind === "trial"
              ? t("Первый /start сегодня", "First /start today")
              : t("Подписка до ", "Expires ") + format(end)}{" "}
            · {format(0, true)}
          </small>
          <div className={a.times}>
            {timer.hours.map((h) => (
              <div key={h}>
                <i />
                <strong>{format(h)}</strong>
                <small>{format(h, true)}</small>
              </div>
            ))}
          </div>
          <small>
            {kind === "trial"
              ? t(
                  "После активации или оплаты напоминания прекратятся.",
                  "Stops after activation or payment.",
                )
              : t(
                  "После продления расписание пересчитается.",
                  "Renewals update the schedule.",
                )}
          </small>
        </div>
      )}
      {payment && (
        <small>
          {t(
            "Текст добавляется к сообщению с доступом. Бот выдаёт ссылки и при отключённом подтверждении.",
            "Added to the access message. Links are delivered even when confirmation is paused.",
          )}
        </small>
      )}
      {kind === "device" && (
        <small>
          {t(
            "Если один телефон зарегистрирован на двух ключах, бот отправит одно уведомление.",
            "One phone on both keys triggers a single notification.",
          )}
        </small>
      )}
      {(kind === "credit" || kind === "days") && (
        <small>
          {t(
            "Отключение сообщения сохраняет начисления.",
            "Pausing the message does not stop rewards.",
          )}
        </small>
      )}
    </>
  );
}

function Editor({
  config,
  kind,
  catalog,
  settings,
  close,
  apply,
}: PreviewProps & {
  close: () => void;
  apply: (data: NoticeSettings) => void;
}) {
  const t = useText();
  const [draft, setDraft] = useState(settings);
  const def = catalog[kind],
    value = templateFor(draft, catalog, kind);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const timer = kind === "expiry" || kind === "trial";
  const field =
    kind === "trial"
      ? "TrialHours"
      : kind === "expiry"
        ? "ExpiryDays"
        : kind === "credit"
          ? "ReferralPercent"
          : "ReferralDays";
  const repeat = kind === "trial" ? "TrialRepeatHours" : "ExpiryRepeatHours";
  const limit = {
    TrialHours: 720,
    ExpiryDays: 30,
    ReferralPercent: 100,
    ReferralDays: 365,
  }[field];
  const initial = {
    TrialHours: 24,
    ExpiryDays: 3,
    ReferralPercent: 10,
    ReferralDays: 5,
  }[field];
  const showNumber = timer || kind === "credit" || kind === "days";
  const [amount, setAmount] = useState(
    String(timer ? settings[field] || initial : (settings[field] ?? initial)),
  );
  const inRange = (v: string) =>
    /^\d+$/.test(v) && Number(v) >= (timer ? 1 : 0) && Number(v) <= limit;
  const goodAmount = !showNumber || inRange(amount);
  const valid = validTemplate(value.Text, def);
  const patch = (p: Partial<typeof value>) =>
    setDraft(changeTemplate(draft, catalog, kind, p));
  const insert = (v: string) => {
    const el = textarea.current;
    if (!el) return;
    const token = "{" + v + "}",
      at = el.selectionStart;
    const text =
      value.Text.slice(0, at) + token + value.Text.slice(el.selectionEnd);
    patch({ Text: text });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at + token.length, at + token.length);
    });
  };
  const reset = () => {
    // Reset the selected message only. Reward amounts are financial settings.
    const next = changeTemplate(draft, catalog, kind, {
      Text: def.Text,
      Action: def.Actions[0],
    });
    if (timer) {
      setAmount(String(initial));
      next[field] = initial;
      next[repeat] = 24;
      if (kind === "expiry") next.ExpiryScope = "all";
    }
    setDraft(next);
  };
  return (
    <Dialog
      open
      title={names(t)[kind]}
      onClose={close}
      size="dashboard"
      footer={
        <div className={a.footer}>
          <Button
            type="button"
            variant="ghost"
            leftIcon={<RotateCcw size={16} />}
            onClick={reset}
          >
            {t("По умолчанию", "Reset message")}
          </Button>
          <Button type="button" variant="outline" onClick={close}>
            {t("Отмена", "Cancel")}
          </Button>
          <Button
            type="button"
            disabled={!valid || !goodAmount}
            leftIcon={<Check size={16} />}
            onClick={() => apply(draft)}
          >
            {t("Применить", "Apply")}
          </Button>
        </div>
      }
    >
      <div className={s.root}>
        <div className={a.grid}>
          <div className={s.card}>
            <div className={s.spread}>
              <h3>{t("Отправлять сообщение", "Send message")}</h3>
              <Toggle
                label={t("Отправлять сообщение", "Send message")}
                on={!value.Paused}
                change={() => patch({ Paused: !value.Paused })}
              />
            </div>
            {showNumber && (
              <div className={a.numbers}>
                <label>
                  {
                    {
                      TrialHours: t("Часов после /start", "Hours after /start"),
                      ExpiryDays: t("Дней до окончания", "Days before expiry"),
                      ReferralPercent: t(
                        "С каждой покупки, %",
                        "Per purchase, %",
                      ),
                      ReferralDays: t(
                        "Дней за первую покупку",
                        "Days per first purchase",
                      ),
                    }[field]
                  }
                  <Input
                    type="number"
                    min={timer ? 1 : 0}
                    max={limit}
                    required
                    aria-invalid={!goodAmount}
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      if (!inRange(e.target.value)) return;
                      const value = Number(e.target.value);
                      setDraft(timer
                        ? changeDelay(draft, catalog, kind, value)
                        : { ...draft, [field]: value });
                    }}
                  />
                </label>
                {timer && (
                  <label>
                    {t("Повтор", "Repeat")}
                    <Select
                      ariaLabel={t("Повтор", "Repeat")}
                      value={String(draft[repeat] ?? 24)}
                      options={gapOptions(t)}
                      onChange={(v) =>
                        setDraft({ ...draft, [repeat]: Number(v) })
                      }
                    />
                  </label>
                )}
              </div>
            )}
            {!goodAmount && (
              <small role="alert">
                {t("Введите целое число", "Enter a whole number")} ·{" "}
                {timer ? 1 : 0}–{limit}
              </small>
            )}
            {kind === "expiry" && (
              <label>
                {t("Кому", "Recipients")}
                <Select
                  ariaLabel={t("Кому", "Recipients")}
                  options={scopeOptions(t)}
                  value={draft.ExpiryScope || "all"}
                  onChange={(v) =>
                    setDraft({
                      ...draft,
                      ExpiryScope: v as NoticeSettings["ExpiryScope"],
                    })
                  }
                />
              </label>
            )}
            {kind === "trial" && !config.Trial && (
              <small>
                {t(
                  "Включите пробный тариф, чтобы бот мог отправить напоминание.",
                  "Enable a trial plan to send this reminder.",
                )}
              </small>
            )}
            {(kind === "credit" || kind === "days") && (
              <small>
                {t(
                  "Размер бонуса меняется после публикации. Ноль отключает начисление.",
                  "Reward changes apply after publication. Zero disables this reward.",
                )}
              </small>
            )}
            <label>
              {t("Текст сообщения", "Message text")}
              <textarea
                rows={7}
                ref={textarea}
                aria-invalid={!valid}
                value={value.Text}
                onChange={(e) => patch({ Text: e.target.value })}
              />
            </label>
            <div className={a.meta}>
              {def.Variables.map((k) => (
                <button
                  type="button"
                  key={k}
                  className={a.token}
                  onClick={() => insert(k)}
                >
                  {"{" + k + "}"}
                </button>
              ))}
              <small>
                {Array.from(value.Text).length} / {def.Limit}
              </small>
            </div>
            {!valid && (
              <small role="alert">
                {t(
                  "Проверьте длину текста и подстановки в фигурных скобках.",
                  "Check the message length and variables in braces.",
                )}
              </small>
            )}
            <label>
              {t("Кнопка под сообщением", "Message button")}
              <Select
                ariaLabel={t("Кнопка под сообщением", "Message button")}
                value={value.Action}
                options={def.Actions.map((k) => ({
                  value: k,
                  label: actionLabel(t, k),
                }))}
                onChange={(Action) => patch({ Action })}
              />
            </label>
            <small>
              {t(
                "Примените изменения, затем сохраните и опубликуйте черновик франшизы.",
                "Apply your changes, then save and publish the franchise draft.",
              )}
            </small>
          </div>
          <aside className={s.card}>
            <h2>{t("Как видит клиент", "Customer preview")}</h2>
            <Preview
              settings={draft}
              kind={kind}
              catalog={catalog}
              config={config}
            />
          </aside>
        </div>
      </div>
    </Dialog>
  );
}

function DeviceHook({
  item,
  dirty,
  editable,
  run,
}: Pick<Props, "item" | "dirty" | "editable" | "run">) {
  const t = useText();
  const [open, show] = useState(false);
  const [valid, check] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const active = !!item?.DeviceHook;
  const close = () => {
    show(false);
    check(false);
    if (field.current) field.current.value = "";
  };
  async function save(Enabled: boolean) {
    if (!editable || dirty || !item || (Enabled && !valid)) return;
    if (
      !Enabled &&
      !window.confirm(
        t(
          "Отключить вебхук и оставить опрос Remnawave?",
          "Disable this webhook and keep polling Remnawave?",
        ),
      )
    )
      return;
    const Token = Enabled ? field.current?.value : undefined;
    close();
    await run("device-webhook", { Enabled, Token });
  }
  return (
    <div className={a.hook}>
      <h3 className={s.row}>
        <Webhook size={17} aria-hidden />
        Remnawave
      </h3>
      <small>
        {active
          ? t(
              "Вебхук настроен. Резервный опрос раз в 5 минут.",
              "Webhook configured. Fallback polling every 5 minutes.",
            )
          : t(
              "Без вебхука Core проверяет устройства каждые 30 секунд.",
              "Without a webhook Core checks devices every 30 seconds.",
            )}
      </small>
      {dirty || !item ? (
        <small>
          {t(
            "Для настройки вебхука сохраните черновик.",
            "Save the draft to manage the webhook.",
          )}
        </small>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!editable}
          onClick={() => show(true)}
        >
          {t("Настроить вебхук", "Configure webhook")}
        </Button>
      )}
      {open && item && editable && !dirty && (
        <Dialog
          open
          title={t("Вебхук устройств Remnawave", "Remnawave device webhook")}
          onClose={close}
        >
          <div className={s.root}>
            <div className={s.card}>
              <p>
                {t(
                  "Укажите этот адрес в Remnawave. Для общего подключения достаточно одного вебхука. Если адрес уже занят другой интеграцией, можно оставить опрос.",
                  "Set this URL in Remnawave. One hook covers a shared connection. Keep polling if the URL is in use.",
                )}
              </p>
              <label>
                {t("Адрес вебхука", "Webhook URL")}
                <Input
                  readOnly
                  value={
                    location.origin + "/franchise-hooks/remnawave/" + item.ID
                  }
                  onFocus={(e) => e.target.select()}
                />
              </label>
              <label>
                {t("Общий секрет Remnawave", "Remnawave shared secret")}
                <Input
                  type="password"
                  ref={field}
                  autoComplete="new-password"
                  maxLength={512}
                  onChange={(e) =>
                    check(/^[!-~]{16,512}$/.test(e.target.value))
                  }
                />
              </label>
              <small>
                {t(
                  "От 16 до 512 символов ASCII без пробелов. Настройки применяются сразу.",
                  "16–512 printable ASCII characters without spaces. Changes take effect immediately.",
                )}
              </small>
              <div className={s.row}>
                {active && (
                  <Button
                    variant="danger"
                    type="button"
                    onClick={() => save(false)}
                  >
                    {t("Отключить", "Disable")}
                  </Button>
                )}
                <Button
                  type="button"
                  disabled={!valid}
                  onClick={() => save(true)}
                >
                  {active
                    ? t("Заменить секрет", "Replace secret")
                    : t("Подключить", "Connect")}
                </Button>
              </div>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export function Automations({
  config,
  catalog,
  item,
  editable,
  dirty,
  update,
  run,
}: Props) {
  const t = useText();
  const [kind, pick] = useState<NoticeKind>("expiry"),
    [edit, show] = useState(false);
  const aside = useRef<HTMLElement>(null);
  if (!usableCatalog(catalog))
    return (
      <p className={s.note}>
        {t(
          "Обновите Core для настройки авторассылок.",
          "Update Core to configure automations.",
        )}
      </p>
    );
  const settings = config.Notifications ?? {};
  const namesByKey = names(t);
  const group = groups.find((g) => g.keys.some((k) => k === kind))!;
  const props = { settings, kind, config, catalog };
  const choose = (k: NoticeKind) => {
    pick(k);
    requestAnimationFrame(() => {
      if (
        aside.current &&
        aside.current.parentElement &&
        aside.current.parentElement.clientWidth <= 820
      ) {
        aside.current.focus({ preventScroll: true });
        aside.current.scrollIntoView({ block: "start" });
      }
    });
  };
  const rows = groups.map(({ keys, icon: Icon, tone }) => {
    const k = keys[0];
    const label =
      k === "paid"
        ? t("Платежи", "Payments")
        : k === "credit"
          ? t("Реферальные бонусы", "Referral rewards")
          : namesByKey[k];
    const on = !templateFor(settings, catalog, k).Paused;
    const timer = k === "trial" || k === "expiry";
    const selected = keys.some((v) => v === kind);
    return (
      <div className={a.rule} data-current={selected} key={k}>
        <button
          type="button"
          aria-pressed={selected}
          data-rule={k}
          className={a.pick}
          onClick={() => choose(selected ? kind : k)}
        >
          <span data-tone={tone} className={a.icon}>
            <Icon size={20} aria-hidden />
          </span>
          <span>
            <strong>{label}</strong>
            <small>{summary(t, settings, k)}</small>
          </span>
          {!timer && <ChevronRight size={17} aria-hidden />}
        </button>
        {timer && (
          <Toggle
            label={label}
            on={on}
            disabled={!editable}
            change={() => {
              pick(k);
              update({
                Notifications: changeTemplate(settings, catalog, k, {
                  Paused: on,
                }),
              });
            }}
          />
        )}
      </div>
    );
  });
  return (
    <div className={a.grid} data-franchise-automations="">
      <div className={s.stack}>
        <section className={s.card}>
          <div className={s.spread}>
            <h2>{t("Напоминания", "Reminders")}</h2>
            <div className={a.frequency}>
              <RefreshCw size={13} aria-hidden />
              <small>{t("Проверка каждые 10 минут", "Every 10 minutes")}</small>
            </div>
          </div>
          <div className={a.rules}>{rows.slice(0, 2)}</div>
          <small>
            {t(
              "Перед отправкой бот проверит срок подписки, активацию и выбор клиента.",
              "The bot checks access, expiry and customer preferences before sending.",
            )}
          </small>
        </section>
        <section className={s.card}>
          <h2>{t("Уведомления о событиях", "Event notifications")}</h2>
          <div className={a.rules}>{rows.slice(2)}</div>
        </section>
      </div>
      <aside ref={aside} tabIndex={-1} className={s.card + " " + a.preview}>
        <div className={s.spread}>
          <h2>{t("Как видит клиент", "Customer preview")}</h2>
          <Button
            type="button"
            size="sm"
            variant="outline"
            leftIcon={<Pencil size={14} />}
            disabled={!editable}
            onClick={() => show(true)}
          >
            {t("Настроить", "Edit")}
          </Button>
        </div>
        {group.keys.length > 1 && (
          <div className={a.meta}>
            {group.keys.map((k) => (
              <button
                type="button"
                key={k}
                className={a.token}
                aria-pressed={kind === k}
                onClick={() => pick(k)}
              >
                {namesByKey[k]}
              </button>
            ))}
          </div>
        )}
        <Preview {...props} />
        {kind === "device" && (
          <DeviceHook item={item} dirty={dirty} editable={editable} run={run} />
        )}
      </aside>
      {edit && editable && (
        <Editor
          {...props}
          close={() => show(false)}
          apply={(Notifications) => {
            update({ Notifications });
            show(false);
          }}
        />
      )}
    </div>
  );
}
