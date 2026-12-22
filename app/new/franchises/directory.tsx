import { useState } from "react";
import {
  ArrowUpRight,
  Bot,
  Plus,
  Search,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { PanelEditor } from "@/components/new/editor-host";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { SectionIntro, Facts } from "@/components/new/section-intro";
import { StatusLabel } from "@/components/new/section-nav";
import { useText } from "@/lib/state";
import { money, type Item, type List, type Overview } from "./model";
import { botState, readOverview, useReading } from "./workspace";
import { Payouts } from "./payouts";
import s from "./panel.module.css";

export function State({
  item,
  now,
  showNode,
}: {
  item: Item;
  now: number;
  showNode?: boolean;
}) {
  const t = useText();
  const status = botState(item, now);
  const title = {
    deleting: t("Удаление", "Deleting"),
    paused: t("Приостановлен", "Paused"),
    draft: t("Черновик", "Draft"),
    fault: t("Ошибка бота", "Bot error"),
    waiting: t("Ждём агента", "Waiting for agent"),
    online: showNode
      ? t("Нода на связи", "Node online")
      : t("На связи", "Online"),
    stale: t("Нет свежей связи", "No recent contact"),
  }[status];
  return (
    <span data-bot-state={status}>
      <StatusLabel
        tone={
          status === "online"
            ? "ok"
            : status === "fault"
              ? "crit"
              : status === "stale"
                ? "warn"
                : "muted"
        }
      >
        {title}
      </StatusLabel>
    </span>
  );
}

export function Directory({
  pid,
  project,
  list,
  source,
  stale,
  stamp,
  now,
  refresh,
  open,
  busy,
  onDenied,
  children,
}: {
  pid: string;
  project: string;
  list: List;
  source: List;
  stale?: Set<string>;
  stamp: number;
  now: number;
  busy: boolean;
  refresh: () => Promise<void>;
  onDenied: () => void;
  open: (x?: Item, k?: number) => void;
  children?: React.ReactNode;
}) {
  const t = useText(),
    locale = t("ru-RU", "en-GB");
  const [query, search] = useState("");
  const [paying, onBusy] = useState(false);
  const { data, failed, retry, loading } = useReading(
    pid,
    "overview",
    list.canBill && !!list.items.length,
    stamp,
    (v: { summaries: Overview[] }) => readOverview(v, list),
    onDenied,
  );
  const all = data ? [...data.values()] : [];
  const total = (pick: (s: Overview) => number) =>
    data ? all.reduce((n, x) => n + pick(x), 0) : undefined;
  const amount = total(
    (x) =>
      x.Balances?.reduce(
        (n, b) => n + (b.Currency === "RUB" ? Math.max(0, b.Available) : 0),
        0,
      ) || 0,
  );
  const sales = total((x) => x.RUB);
  const q = query.toLowerCase().trim().replace(/^@/, "");
  const rows = list.items.filter((x) =>
    [x.Username, x.Draft.Name, x.Draft.Business.Partner, x.Draft.Domain]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
  const online = list.items.filter(
    (x) => !stale?.has(x.ID) && botState(x, now) === "online",
  ).length;
  return (
    <PanelEditor project={pid} tag="div" saving={paying}>
      <div
        className={s.root}
        data-franchises
        data-franchise-section="directory"
      >
        <link rel="stylesheet" href="/assets/franchise/typography.css?v=117" />
        <SectionIntro
          art="shop"
          compact
          title={t("Франшизы", "Franchises")}
          context={
            <>
              <span>{project}</span>
              <StatusLabel tone={online ? "ok" : "muted"}>
                {t("Ботов на связи", "Bots online")} · {online} /{" "}
                {list.items.length}
              </StatusLabel>
            </>
          }
          description={
            !list.canBill
              ? t(
                  "Только просмотр. Управление доступно владельцу панели.",
                  "Read only. Only the panel owner can make changes.",
                )
              : !list.items.length
                ? t(
                    "Начните с названия сервиса и адреса поддержки. Бота можно подключить позднее.",
                    "Start with a service name and support address. Connect the bot later.",
                  )
                : undefined
          }
          actions={
            <>
              {list.canBill && (
                <Button
                  disabled={busy || paying}
                  leftIcon={<Plus size={17} />}
                  onClick={() => open()}
                >
                  {t("Новая франшиза", "New franchise")}
                </Button>
              )}
              <Button
                variant="outline"
                loading={busy}
                disabled={paying}
                leftIcon={<RefreshCw size={16} />}
                onClick={() => void refresh().catch(() => {})}
              >
                {t("Обновить", "Refresh")}
              </Button>
            </>
          }
          footer={
            list.canBill &&
            !!list.items.length && (
              <Facts
                items={[
                  [
                    t("Новых за 30 дней", "New in 30 days"),
                    total((x) => x.NewClients),
                  ],
                  [
                    t("Активных подписок", "Active subscriptions"),
                    total((x) => x.Active),
                  ],
                  [
                    t("Продажи сайта за всё время", "All-time site sales"),
                    sales === undefined ? "—" : money(sales, "RUB", locale),
                  ],
                  [
                    t("Доступно к выплате", "Available for payout"),
                    amount === undefined ? "—" : money(amount, "RUB", locale),
                  ],
                ]}
              />
            )
          }
        />
        {children}
        {failed && (
          <div role="alert" className={s.warn + " " + s.spread}>
            <span>
              {t(
                "Сводка недоступна. Суммы и счётчики скрыты.",
                "Summary unavailable. Totals and counts are hidden.",
              )}
            </span>
            <Button size="sm" variant="outline" onClick={retry}>
              {t("Повторить", "Retry")}
            </Button>
          </div>
        )}
        {list.canBill && !!list.items.length && (
          <Payouts
            pid={pid}
            list={source}
            refresh={refresh}
            onBusy={onBusy}
            onDenied={onDenied}
          />
        )}
        {!!list.items.length && (
          <section className={s.card} aria-busy={loading}>
            <div className={s.searchRow}>
              <h2>
                {t("Франшизы проекта", "Project franchises")}{" "}
                <small>{rows.length}</small>
              </h2>
              <Input
                leftIcon={<Search size={16} />}
                value={query}
                aria-label={t("Поиск по франшизам", "Search franchises")}
                onChange={(e) => search(e.target.value)}
                placeholder={t("Найти франшизу", "Find franchise")}
              />
            </div>
            {!rows.length && (
              <div className={s.spread}>
                <span>{t("Ничего не найдено", "No matches")}</span>
                <Button variant="outline" size="sm" onClick={() => search("")}>
                  {t("Сбросить поиск", "Clear search")}
                </Button>
              </div>
            )}
            {rows.map((x) => {
              const changed = stale?.has(x.ID);
              const v = changed ? undefined : data?.get(x.ID);
              return (
                <article
                  key={x.ID}
                  className={s.serviceRow}
                  data-service={x.ID}
                >
                  <div className={s.identity}>
                    <span className={s.badge}>
                      <Bot size={20} />
                    </span>
                    <div>
                      <button
                        className={s.name}
                        disabled={busy || paying || changed}
                        onClick={() => open(x)}
                      >
                        {x.Draft.Name}
                      </button>
                      <small>
                        {x.Draft.Domain || t("Домен не задан", "No domain")}
                      </small>
                    </div>
                  </div>
                  <div>
                    {changed ? (
                      <StatusLabel tone="warn">
                        {t("Нужно обновить", "Refresh needed")}
                      </StatusLabel>
                    ) : (
                      <State item={x} now={now} />
                    )}
                    <small>
                      {x.Username
                        ? "@" + x.Username
                        : t("Бот не подключён", "No bot connected")}
                    </small>
                  </div>
                  <div>
                    <small>{t("Партнёр", "Partner")}</small>
                    <b>{x.Draft.Business.Partner || "—"}</b>
                    {x.Draft.Business.Partner && (
                      <small>
                        {x.Draft.Business.Rate / 100}% ·{" "}
                        {t("в настройках", "configured")}
                      </small>
                    )}
                  </div>
                  {list.canBill && (
                    <>
                      <div>
                        <small>{t("Клиенты", "Clients")}</small>
                        <b>{v?.Clients ?? "—"}</b>
                        {v && (
                          <small>
                            +{v.NewClients} {t("за 30 дней", "in 30 days")}
                          </small>
                        )}
                      </div>
                      <div>
                        <small>
                          {t("Доступно к выплате", "Available for payout")}
                        </small>
                        {!v
                          ? "—"
                          : v.Balances?.length
                            ? v.Balances.map((b) => (
                                <div key={b.Beneficiary + b.Currency}>
                                  <b>
                                    {money(b.Available, b.Currency, locale)}
                                  </b>
                                  {b.Beneficiary !==
                                    x.Draft.Business.Partner && (
                                    <small>{b.Beneficiary}</small>
                                  )}
                                </div>
                              ))
                            : t("Нет начислений", "No earnings")}
                      </div>
                    </>
                  )}
                  <div className={s.row}>
                    {v && v.Pending > 0 && (
                      <Button
                        size="sm"
                        disabled={busy || paying || changed}
                        onClick={() => open(x, 3)}
                        leftIcon={<Wallet size={15} />}
                      >
                        {t("Заявки на вывод", "Payout requests")}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || paying || changed}
                      onClick={() => open(x)}
                      rightIcon={<ArrowUpRight size={15} />}
                    >
                      {t("Открыть", "Open")}
                    </Button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </div>
    </PanelEditor>
  );
}
