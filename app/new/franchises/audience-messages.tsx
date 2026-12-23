"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { Select } from "@/components/new/select";
import { Dialog } from "@/components/new/dialog";
import { useText } from "@/lib/state";
import {
  date,
  groups,
  useAction,
  useData,
  type Filter,
  type RequestData,
} from "./audience-data";
import s from "./panel.module.css";
import a from "./audience.module.css";
type Preview = {
  id: string;
  matched: number;
  ready: number;
  missing: number;
  example: string;
};
type Campaign = {
  id: string;
  body: string;
  state: string;
  created: string;
  actor: string;
  total: number;
  sent: number;
  blocked: number;
  failed: number;
  skipped: number;
  pending: number;
  unknown: number;
};
type Props = { request: RequestData; filter: Filter; running: boolean };
export function Broadcast({ request, filter, running }: Props) {
  const t = useText(),
    job = useAction(t);
  const [Filter, set] = useState(filter),
    [Text, edit] = useState(""),
    [Action, action] = useState(""),
    [ButtonText, button] = useState("");
  const [preview, review] = useState<Preview>(),
    [pair, link] = useState(""),
    [launch, confirmStart] = useState(false);
  const { data, error, reload } = useData<{
    items: Campaign[];
    paired?: number;
  }>(request, "campaigns", {}, t);
  const runningNow = data?.items.some((c) => c.state === "running");
  useEffect(() => {
    if (runningNow || (pair && !data?.paired)) {
      const timer = setInterval(reload, 5000);
      return () => clearInterval(timer);
    }
  }, [runningNow, pair, data?.paired, request]);
  const options = groups(t);
  const names: Record<string, string> = {
    running: t("Идёт отправка", "Sending"),
    paused: t("Пауза", "Paused"),
    done: t("Завершена", "Complete"),
    stopped: t("Остановлена", "Stopped"),
  };
  const group = Filter.IDs?.length
    ? t("Выбрано вручную", "Selected") + " · " + Filter.IDs.length
    : options.find((v) => v.value === (Filter.Group || ""))?.label;
  function transition(cmd: string, id: string) {
    job.run(async () => {
      await request(cmd, { Request: id });
      review(undefined);
      confirmStart(false);
      reload();
    });
  }
  return (
    <div className={s.stack}>
      <div className={a.split}>
        <section className={s.card}>
          <h2>{t("Новая рассылка", "New broadcast")}</h2>
          <fieldset disabled={job.busy} className={s.stack}>
            <label>
              {t("Получатели", "Recipients")}
              <Select
                ariaLabel={t("Получатели", "Recipients")}
                value={Filter.IDs?.length ? "selected" : Filter.Group || ""}
                options={
                  Filter.IDs?.length
                    ? [{ value: "selected", label: group! }, ...options]
                    : options
                }
                onChange={(Group) => {
                  if (Group !== "selected") {
                    set({ Group });
                    review(undefined);
                  }
                }}
              />
            </label>
            {(Filter.Search ||
              Filter.Parent ||
              Filter.Days ||
              Filter.IDs?.length) && (
              <p>
                {[
                  Filter.Search,
                  Filter.Parent,
                  Filter.Days,
                  Filter.IDs?.slice(0, 6).join(", "),
                ]
                  .filter(Boolean)
                  .join(" · ")}{" "}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    set({});
                    review(undefined);
                  }}
                >
                  {t("Сбросить", "Reset")}
                </Button>
              </p>
            )}
            <label>
              {t("Сообщение", "Message")}
              <textarea
                rows={6}
                value={Text}
                maxLength={3000}
                placeholder={t("Привет, {имя}!", "Hello, {имя}!")}
                onChange={(e) => {
                  edit(e.target.value);
                  review(undefined);
                }}
              />
            </label>
            <div className={s.row}>
              {["{имя}", "{тариф}", "{дата}"].map((k) => (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  key={k}
                  onClick={() => {
                    edit(Text + k);
                    review(undefined);
                  }}
                >
                  {k}
                </Button>
              ))}
              <small>{Text.length}/3000</small>
            </div>
            <label>
              {t("Действие кнопки", "Button action")}
              <Select
                ariaLabel={t("Действие кнопки", "Button action")}
                options={[
                  ["", t("Без кнопки", "No button")],
                  ["home", t("Меню", "Menu")],
                  ["trial", t("Пробный период", "Trial")],
                  ["account", t("Моя подписка", "Account")],
                  ["invite", t("Пригласить", "Invite")],
                  ["support", t("Поддержка", "Support")],
                ].map(([value, label]) => ({ value, label }))}
                value={Action}
                onChange={(v) => {
                  action(v);
                  button("");
                  review(undefined);
                }}
              />
            </label>
            {Action && (
              <Input
                placeholder={t("Текст кнопки", "Button label")}
                maxLength={48}
                value={ButtonText}
                onChange={(e) => {
                  button(e.target.value);
                  review(undefined);
                }}
              />
            )}
            <Button
              type="button"
              variant="outline"
              disabled={!Text.trim() || (!!Action && !ButtonText.trim())}
              onClick={() =>
                job.run(async () =>
                  review(
                    await request<Preview>("preview", {
                      Filter,
                      Mail: { Text, Action, Button: ButtonText },
                    }),
                  ),
                )
              }
            >
              {t("Проверить аудиторию", "Check audience")}
            </Button>
          </fieldset>
        </section>
        <aside className={s.card}>
          <h3>
            {t("Предпросмотр", "Preview")} · {group}
          </h3>
          <div className={a.bubble}>
            {preview?.example ||
              Text ||
              t(
                "Здесь появится текст сообщения.",
                "Your message preview will appear here.",
              )}
            {ButtonText && <div>{ButtonText}</div>}
          </div>
          {preview && (
            <>
              <div className={s.spread}>
                <small>
                  {t("В группе", "Matched")} · {preview.matched}
                </small>
                <small>
                  {t("Исключено", "Excluded")} ·{" "}
                  {preview.matched - preview.ready}
                </small>
                <b>
                  {t("Получат", "Eligible")} · {preview.ready}
                </b>
              </div>
              {preview.missing > 0 && (
                <p className={s.warn}>
                  {t("Нет срока подписки у ", "Missing expiry for ") +
                    preview.missing +
                    t(
                      " получателей. Измените фильтр или уберите {дата}.",
                      " recipients. Change group or remove {дата}.",
                    )}
                </p>
              )}
            </>
          )}
          {!running && (
            <p className={s.warn}>
              {t(
                "Для отправки запустите бота.",
                "Start the bot to send messages.",
              )}
            </p>
          )}
          {data?.paired ? (
            <Button
              type="button"
              variant="outline"
              disabled={!running || !preview || job.busy}
              onClick={() =>
                job.run(
                  async () => {
                    await request("test", {
                      Request: preview?.id,
                      Chat: data.paired,
                    });
                  },
                  t("Тест принят Telegram", "Test accepted by Telegram"),
                )
              }
            >
              {t("Тест себе", "Send test")} · {data.paired}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={!running || job.busy}
                onClick={() =>
                  job.run(async () => {
                    link((await request<{ url: string }>("pair")).url);
                    reload();
                  })
                }
              >
                {t("Подтвердить тестовый чат", "Pair test chat")}
              </Button>
              {pair && (
                <p>
                  <a
                    className={a.accent}
                    href={pair}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t("Открыть бота в Telegram", "Open Telegram bot")} ↗
                  </a>{" "}
                  ·{" "}
                  {t(
                    "Нажмите «Старт». Ссылка одноразовая, не пересылайте её.",
                    "Press Start. Do not share this one-time link.",
                  )}
                </p>
              )}
            </>
          )}
          <Button
            type="button"
            disabled={
              !running || !preview?.ready || !!preview.missing || job.busy
            }
            onClick={() => confirmStart(true)}
          >
            {t("Перейти к запуску", "Review and send")}
          </Button>
          <small>
            {t(
              "В тесте используются примерные данные. Перед отправкой бот снова проверит фильтры и блокировки.",
              "Tests use sample data. The bot checks filters and blocks again before sending.",
            )}
          </small>
          {(job.error || error) && (
            <p role="alert" className={s.warn}>
              {job.error || error}
            </p>
          )}
          {job.notice && <p className={s.note}>{job.notice}</p>}
        </aside>
      </div>
      {launch && preview && (
        <Dialog
          open
          title={t("Подтвердите запуск", "Confirm broadcast")}
          onClose={() => confirmStart(false)}
        >
          <div className={s.stack}>
            <p>
              {group} · {preview.ready}
            </p>
            <div className={a.bubble}>{preview.example}</div>
            <Button
              type="button"
              loading={job.busy}
              onClick={() => {
                confirmStart(false);
                transition("start", preview.id);
              }}
            >
              {t("Отправить", "Send")} · {preview.ready}
            </Button>
          </div>
        </Dialog>
      )}
      <section className={s.card}>
        <div className={s.spread}>
          <h2>{t("История рассылок", "Broadcast history")}</h2>
          <Button type="button" variant="ghost" onClick={reload}>
            {t("Обновить", "Refresh")}
          </Button>
        </div>
        {data?.items.length === 0 && (
          <p>{t("Запущенных рассылок пока нет.", "No broadcasts yet.")}</p>
        )}
        {data?.items.map((c) => (
          <article className={s.box} key={c.id}>
            <div className={s.spread}>
              <b>
                {names[c.state]} · {date(c.created)}
              </b>
              <small>{c.actor}</small>
            </div>
            <p>{c.body.slice(0, 180)}</p>
            <progress
              className={a.bar}
              max={c.total || 1}
              value={c.total - c.pending}
            />
            <div className={s.row}>
              {[
                t("Принято Telegram", "Accepted"),
                t("Осталось", "Remaining"),
                t("Пропущено", "Skipped"),
                t("Блокировки", "Blocked"),
                t("Ошибки", "Failed"),
                t("Неизвестно", "Unknown"),
              ].map((x, i) => (
                <small key={x}>
                  {x} ·{" "}
                  {
                    [
                      c.sent,
                      c.pending,
                      c.skipped,
                      c.blocked,
                      c.failed,
                      c.unknown,
                    ][i]
                  }
                </small>
              ))}
            </div>
            {["running", "paused"].includes(c.state) && (
              <div className={s.row}>
                <Button
                  type="button"
                  variant="outline"
                  disabled={job.busy}
                  onClick={() =>
                    transition(c.state === "running" ? "pause" : "resume", c.id)
                  }
                >
                  {c.state === "running"
                    ? t("Пауза", "Pause")
                    : t("Продолжить", "Resume")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={job.busy}
                  onClick={() => {
                    if (
                      confirm(
                        t(
                          "Остановить рассылку окончательно?",
                          "Stop this broadcast permanently?",
                        ),
                      )
                    )
                      transition("stop", c.id);
                  }}
                >
                  {t("Остановить", "Stop")}
                </Button>
              </div>
            )}
          </article>
        ))}
      </section>
    </div>
  );
}
type Rule = {
  Mode: string;
  Version: string;
  Handle: string;
  Invite: string;
  Prompt: string;
  Channel: number;
};
export function Channel({ request }: { request: RequestData }) {
  const t = useText(),
    job = useAction(t);
  const { data, error, reload } = useData<{
    rule: Rule;
    title: string;
    fault: boolean;
  }>(request, "channel", {}, t);
  const [draft, set] = useState<Rule>(),
    [check, verified] = useState<{ channel: number; title: string }>(),
    [stage, step] = useState(0);
  const v = draft || data?.rule;
  if (!v)
    return <p className={s.note}>{error || t("Загрузка…", "Loading…")}</p>;
  const change = (patch: Partial<Rule>) => {
    set({ ...v, ...patch });
    verified(undefined);
    step(0);
    job.tell("");
    job.warn("");
  };
  const modes = [
    { value: "off", label: t("Выключено", "Off") },
    { value: "entry", label: t("При входе в бота и кабинет", "Bot and account entry") },
    { value: "trial", label: t("Перед пробным периодом", "Before trial") },
  ];
  return (
    <div className={a.split}>
      <section className={s.card}>
        <h2>{t("Обязательная подписка", "Required membership")}</h2>
        <small>
          {t("Сейчас", "Current")} ·{" "}
          {modes.find((m) => m.value === data?.rule.Mode)?.label} {data?.title}
        </small>
        {data?.fault && (
          <p className={s.warn}>
            {t(
              "Последняя проверка не удалась. Проверьте права бота.",
              "Last check failed. Verify bot permissions.",
            )}
          </p>
        )}
        <fieldset className={s.stack} disabled={job.busy}>
          <label>
            {t("Когда проверять", "When to check")}
            <Select
              ariaLabel={t("Когда проверять", "When to check")}
              options={modes}
              value={v.Mode}
              onChange={(Mode) => change({ Mode })}
            />
          </label>
          {v.Mode !== "off" && (
            <>
              <label>
                {t(
                  "Публичное имя или ID частного канала",
                  "Public name or private channel ID",
                )}
                <Input
                  placeholder="@channel / -100…"
                  value={v.Handle}
                  onChange={(e) =>
                    change({ Handle: e.target.value.trim(), Invite: "" })
                  }
                />
              </label>
              {v.Handle.startsWith("-") && (
                <label>
                  {t("Ссылка-приглашение", "Invite link")}
                  <Input
                    type="password"
                    autoComplete="off"
                    placeholder={
                      v.Handle === data?.rule.Handle
                        ? t("Сохранена", "Saved")
                        : "https://t.me/+…"
                    }
                    value={v.Invite}
                    onChange={(e) => change({ Invite: e.target.value })}
                  />
                </label>
              )}
              <label>
                {t("Сообщение бота", "Bot prompt")}
                <textarea
                  value={v.Prompt}
                  maxLength={650}
                  placeholder={t(
                    "Подпишитесь на канал и нажмите «Проверить подписку».",
                    "Subscribe and check your membership.",
                  )}
                  onChange={(e) => change({ Prompt: e.target.value })}
                />
              </label>
              <p>
                {t(
                  "Назначьте бота администратором канала. Для частного канала отдельно проверьте, что ссылка открывает нужный канал.",
                  "Grant the bot channel admin rights. Verify private invite links separately.",
                )}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  job.run(async () => {
                    verified(undefined);
                    verified(await request("check", { Channel: v }));
                  })
                }
              >
                {t("Проверить права бота", "Check bot permissions")}
              </Button>
              {check && (
                <p className={s.note}>
                  {check.title} · {check.channel} ·{" "}
                  {t("Бот администратор", "Bot is admin")}
                </p>
              )}
            </>
          )}
          <Button
            type="button"
            disabled={v.Mode !== "off" ? !check : !draft}
            onClick={() =>
              job.run(
                async () => {
                  await request("saveChannel", {
                    Channel: { ...v, Channel: check?.channel || 0 },
                  });
                  verified(undefined);
                  set(undefined);
                  reload();
                },
                t("Настройка применена", "Setting applied"),
              )
            }
          >
            {t("Применить сразу", "Apply now")}
          </Button>
        </fieldset>
        {(job.error || job.notice) && (
          <p className={job.error ? s.warn : s.note}>
            {job.error || job.notice}
          </p>
        )}
      </section>
      <aside className={s.card}>
        <h3>{t("Как это выглядит в боте", "Bot simulation")}</h3>
        {v.Mode === "off" ? (
          <p>{t("Вход свободный.", "Membership is not required.")}</p>
        ) : (
          <>
            <div className={a.bubble}>
              {stage === 2
                ? t(
                    "Подписка подтверждена. Продолжаем.",
                    "Membership confirmed. Continue.",
                  )
                : stage === 1
                  ? t(
                      "Подписка на канал не найдена. Подпишитесь и повторите проверку.",
                      "Membership not found. Join the channel and check again.",
                    )
                  : v.Prompt ||
                    t(
                      "Подпишитесь на канал и нажмите «Проверить подписку».",
                      "Subscribe and check your membership.",
                    )}
              {stage < 2 && (
                <>
                  <button type="button" onClick={() => step(1)}>
                    {t("Открыть канал", "Open channel")}
                  </button>
                  <button type="button" onClick={() => step(stage ? 2 : 1)}>
                    {t("Проверить подписку", "Check membership")}
                  </button>
                </>
              )}
            </div>
            <Button type="button" variant="ghost" onClick={() => step(0)}>
              {t("Сначала", "Restart demo")}
            </Button>
          </>
        )}
        <small>
          {t(
            "Пример работает без Telegram. При проверке на входе команды бота и вход в кабинет доступны после подписки. Действующие ключи продолжают работать.",
            "This demo runs offline. Entry checks require membership for bot commands and account sign-in. Existing keys keep working.",
          )}
        </small>
      </aside>
    </div>
  );
}
