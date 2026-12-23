"use client";
import { useCallback, useState, type ComponentProps } from "react";
import {
  UsersRound,
  Gift,
  Send,
  BellRing,
  Radio,
  ChartColumn,
  Search,
  RefreshCw,
  ChevronRight,
  ChevronLeft,
  Wifi,
  Check,
} from "lucide-react";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { Select } from "@/components/new/select";
import { useText } from "@/lib/state";
import { api, lostAccess, type Payload } from "./model";
import { Automations } from "./automations";
import { Client, Opening } from "./audience-client";
import { Broadcast, Channel } from "./audience-messages";
import {
  groups,
  date,
  label,
  money,
  useData,
  useAction,
  type RequestData,
  type People,
  type Filter,
} from "./audience-data";
import s from "./panel.module.css";
import a from "./audience.module.css";

type Props = ComponentProps<typeof Automations> & {
  pid: string;
  onDenied: () => void;
};
const icons = [UsersRound, Gift, Send, BellRing, Radio, ChartColumn];
export function Audience({ pid, onDenied, ...props }: Props) {
  const t = useText(),
    id = props.item?.ID;
  const [tab, pick] = useState(() =>
    !id ||
    (typeof window !== "undefined" &&
      new URLSearchParams(location.search).get("section") === "notifications")
      ? 3
      : 0,
  );
  const [filter, apply] = useState<Filter>({}),
    [page, move] = useState(0),
    [chosen, choose] = useState<number[]>([]),
    [chat, open] = useState(0);
  const [target, select] = useState<Filter>({});
  const request: RequestData = useCallback(
    async <T,>(Action: string, body: Payload = {}, signal?: AbortSignal) => {
      try {
        const res = await api<{ audience: T }>(
          pid,
          "audience",
          { ...body, ID: id, Action },
          signal,
        );
        return res.audience;
      } catch (e) {
        if (lostAccess(e)) onDenied();
        throw e;
      }
    },
    [id, pid, onDenied],
  );
  const names = [
    t("Пользователи", "Users"),
    t("Рефералы", "Referrals"),
    t("Рассылки", "Broadcasts"),
    t("Авторассылки", "Automations"),
    t("Канал", "Channel"),
    t("Статистика", "Statistics"),
  ];
  const browse = (v: Filter) => {
    move(0);
    choose([]);
    apply(v);
  };
  const show = (next: number) => {
    open(0);
    pick(next);
    if (next === 1) browse({ Group: "parents" });
    if (next === 0 && tab !== 0) browse({});
    if (next === 2) select({});
  };
  const go = (v: Filter) => {
    pick(0);
    open(0);
    browse(v);
  };
  const write = (v: Filter) => {
    open(0);
    select(v);
    pick(2);
  };
  const people = useData<People>(
    request,
    id && (tab === 0 || tab === 1) ? "users" : "",
    { Filter: filter, Page: page },
    t,
  );
  const job = useAction(t),
    data = people.data;
  const settings = props.config.Notifications || {},
    rate = settings.ReferralPercent ?? 10,
    days = settings.ReferralDays ?? 5;
  const [amount, calc] = useState(490);
  return (
    <div className={s.stack} data-franchise-audience="">
      <nav className={a.tabs} aria-label={t("Аудитория", "Audience")}>
        {names.map((name, i) => {
          const Icon = icons[i];
          return (
            <button
              type="button"
              key={name}
              onClick={() => show(i)}
              aria-pressed={tab === i}
              disabled={!id && i !== 3}
            >
              <Icon size={16} />
              {name}
            </button>
          );
        })}
      </nav>
      {!id && (
        <p className={s.note}>
          {t(
            "Сохраните франшизу для доступа к аудитории.",
            "Save this franchise to access its audience.",
          )}
        </p>
      )}
      {tab === 3 ? (
        <Automations {...props} />
      ) : !props.editable ? (
        <p className={s.note}>
          {t("Дождитесь обновления данных.", "Waiting for a refresh.")}
        </p>
      ) : (
        <>
          {tab === 1 && (
            <div className={a.split}>
              <section className={s.card}>
                <h2>
                  {t("Условия для новых покупок", "Rules for new purchases")}
                </h2>
                <div className={a.pair}>
                  <label>
                    {t("Ставка, %", "Rate, %")}
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={rate}
                      onChange={(e) =>
                        props.update({
                          Notifications: {
                            ...settings,
                            ReferralPercent: Number(e.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    {t("Дней за первую оплату", "Days for first purchase")}
                    <Input
                      type="number"
                      min={0}
                      max={365}
                      value={days}
                      onChange={(e) =>
                        props.update({
                          Notifications: {
                            ...settings,
                            ReferralDays: Number(e.target.value),
                          },
                        })
                      }
                    />
                  </label>
                </div>
                <p>
                  {t(
                    "Сохраните и опубликуйте франшизу. Индивидуальная ставка имеет приоритет. Возвраты уменьшают бонус.",
                    "Save and publish the franchise. Personal rates override the default. Refunds reduce credits.",
                  )}
                </p>
                <Opening request={request} />
              </section>
              <aside className={s.card}>
                <h3>{t("Пример сообщения", "Message example")}</h3>
                <div className={a.bubble}>
                  {t("За покупки друзей", "Friends’ purchases")} · {rate}%{"\n"}
                  {t("За первую покупку друга", "First purchase")} · {days}{" "}
                  {t("дн. подписки", "days of access")}
                </div>
                <label>
                  {t("Сумма после скидки, ₽", "After discount, ₽")}
                  <Input
                    type="number"
                    min={0}
                    value={amount}
                    onChange={(e) => calc(Number(e.target.value))}
                  />
                </label>
                <strong className={a.accent}>
                  {t("На баланс", "Credit")} ·{" "}
                  {money(Math.floor((Math.round(amount * 100) * rate) / 100))}
                </strong>
              </aside>
            </div>
          )}
          {(tab === 0 || tab === 1) && (
            <>
              {tab === 0 && (
                <div className={a.metrics}>
                  {[
                    ["", names[0], data?.all],
                    ["active", t("С подпиской", "Active"), data?.active],
                    [
                      "online",
                      t("VPN за 5 минут", "VPN in 5 min"),
                      data?.verified ? data.online : t("Нет данных", "No data"),
                    ],
                  ].map(([group, text, n], i) => (
                    <button
                      type="button"
                      className={s.card}
                      key={i}
                      onClick={() =>
                        browse({ ...filter, Group: String(group) })
                      }
                    >
                      <small>{text}</small>
                      <strong>{n ?? "—"}</strong>
                    </button>
                  ))}
                </div>
              )}
              <section className={s.card}>
                <div className={s.spread}>
                  <div>
                    <h2>
                      {filter.Parent
                        ? t("Приглашены пользователем ", "Referred by ") +
                          filter.Parent
                        : names[tab]}{" "}
                      · {data?.total ?? "…"}
                    </h2>
                    <small>
                      {t("Сверка с Remnawave", "Remnawave sync")} ·{" "}
                      {date(data?.synced)} {t("МСК", "MSK")}
                    </small>
                  </div>
                  <div className={s.row}>
                    <Button
                      type="button"
                      variant="outline"
                      loading={job.busy}
                      leftIcon={<RefreshCw size={15} />}
                      onClick={() =>
                        job.run(async () => {
                          await request("sync");
                          people.reload();
                        })
                      }
                    >
                      {t("Обновить VPN", "Refresh VPN")}
                    </Button>
                    <Button
                      type="button"
                      leftIcon={<Send size={15} />}
                      disabled={!chosen.length && !data?.total}
                      onClick={() =>
                        write(chosen.length ? { IDs: chosen } : filter)
                      }
                    >
                      {chosen.length
                        ? t("Написать", "Message") + " · " + chosen.length
                        : t("Рассылка по фильтру", "Message group")}
                    </Button>
                  </div>
                </div>
                <div className={a.filters}>
                  <Input
                    placeholder={t(
                      "Имя, @username или Telegram ID",
                      "Name, @username or Telegram ID",
                    )}
                    leftIcon={<Search size={16} />}
                    value={filter.Search || ""}
                    onChange={(e) =>
                      browse({ ...filter, Search: e.target.value })
                    }
                  />
                  <Select
                    ariaLabel={t("Группа", "Group")}
                    value={filter.Group || ""}
                    options={groups(t)}
                    onChange={(Group) => browse({ ...filter, Group })}
                  />
                  <Select
                    ariaLabel={t("Сортировка", "Order")}
                    value={filter.Sort || "joined"}
                    options={[
                      { value: "joined", label: t("Сначала новые", "Newest") },
                      { value: "seen", label: t("Визит в бот", "Bot visit") },
                      { value: "expires", label: t("По сроку", "Expiry") },
                    ]}
                    onChange={(Sort) => browse({ ...filter, Sort })}
                  />
                </div>
                {filter.Parent || filter.Days || chosen.length > 0 ? (
                  <div className={s.row}>
                    {filter.Days && (
                      <small>
                        {filter.Days} {t("дней", "days")}
                      </small>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => browse({})}
                    >
                      {t("Сбросить выбор", "Clear selection")}
                    </Button>
                  </div>
                ) : null}
                {(people.error || job.error) && (
                  <p role="alert" className={s.warn}>
                    {people.error || job.error}{" "}
                    <Button type="button" size="sm" onClick={people.reload}>
                      {t("Обновить", "Refresh")}
                    </Button>
                  </p>
                )}
                <div>
                  <div className={a.head}>
                    <span />
                    {[
                      t("Пользователь", "User"),
                      t("Подписка", "Subscription"),
                      t("Последний визит", "Bot visit"),
                      t("Приглашено", "Invited"),
                    ].map((x) => (
                      <small key={x}>{x}</small>
                    ))}
                  </div>
                  {data?.rows.map((u) => (
                    <div key={u.chat} className={a.person}>
                      <input
                        type="checkbox"
                        aria-label={t("Выбрать ", "Select ") + u.chat}
                        checked={chosen.includes(u.chat)}
                        disabled={
                          !chosen.includes(u.chat) && chosen.length >= 1000
                        }
                        onChange={(e) =>
                          choose(
                            e.target.checked
                              ? [...chosen, u.chat]
                              : chosen.filter((n) => n !== u.chat),
                          )
                        }
                      />
                      <button
                        type="button"
                        className={a.entry}
                        onClick={() => open(u.chat)}
                      >
                        <span className={a.identity}>
                          <i>{label(u).slice(0, 1).toUpperCase()}</i>
                          <span>
                            <b>{label(u)}</b>
                            <small>
                              {u.username ? "@" + u.username + " · " : ""}
                              {u.chat}
                            </small>
                            {(u.banned || u.blocked || u.muted) && (
                              <small>
                                {u.banned
                                  ? t("Запрет", "Banned")
                                  : u.blocked
                                    ? t("Бот заблокирован", "Bot blocked")
                                    : t("Без рассылок", "Opted out")}
                              </small>
                            )}
                          </span>
                        </span>
                        <span>
                          <b>
                            {u.plan ||
                              (u.expires
                                ? t("Подписка", "Access")
                                : t("Нет подписки", "No access"))}
                          </b>
                          <small>
                            {date(u.expires)}{" "}
                            {u.status && u.status !== "ACTIVE" ? u.status : ""}
                          </small>
                        </span>
                        <span>
                          {date(u.seen)}
                          <small className={u.online ? a.accent : ""}>
                            <Wifi size={13} />{" "}
                            {u.online
                              ? t("VPN активен", "Recent VPN")
                              : u.online === false
                                ? date(u.vpn_seen)
                                : t("Нет данных VPN", "No VPN data")}
                          </small>
                        </span>
                        <span>
                          {u.invites}{" "}
                          <small>
                            {u.rate == null
                              ? t("Общая ставка", "Default rate")
                              : u.rate + "%"}
                          </small>
                        </span>
                        <ChevronRight size={16} />
                      </button>
                    </div>
                  ))}
                  {!data?.rows.length && !people.error && (
                    <p className={a.empty}>
                      {data
                        ? t(
                            "В этой группе нет пользователей.",
                            "No users in this group.",
                          )
                        : t("Загрузка…", "Loading…")}
                    </p>
                  )}
                </div>
                <div className={s.spread}>
                  <small>
                    {t("Время указано по Москве", "Moscow time")} ·{" "}
                    {t("Страница", "Page")} {page + 1} /{" "}
                    {Math.max(1, Math.ceil((data?.total || 0) / 25))}
                  </small>
                  <div className={s.row}>
                    <Button
                      aria-label={t("Назад", "Previous")}
                      type="button"
                      variant="outline"
                      disabled={!page}
                      onClick={() => move(page - 1)}
                    >
                      <ChevronLeft size={16} />
                    </Button>
                    <Button
                      aria-label={t("Дальше", "Next")}
                      type="button"
                      variant="outline"
                      disabled={(page + 1) * 25 >= (data?.total || 0)}
                      onClick={() => move(page + 1)}
                    >
                      <ChevronRight size={16} />
                    </Button>
                  </div>
                </div>
              </section>
              {chat > 0 && (
                <Client
                  key={chat}
                  {...{ request, chat, open, go, write }}
                  refresh={people.reload}
                />
              )}
            </>
          )}
          {tab === 2 && (
            <Broadcast
              request={request}
              filter={target}
              running={!!props.item?.Running}
            />
          )}
          {tab === 4 && <Channel request={request} />}
          {tab === 5 && <Stats request={request} go={go} />}
        </>
      )}
    </div>
  );
}
type Day = {
  day: string;
  joined: number;
  buyers: number;
  invited: number;
  converted: number;
  revenue: number;
  stars: number;
  bonus: number;
};
function Stats({
  request,
  go,
}: {
  request: RequestData;
  go: (v: Filter) => void;
}) {
  const t = useText(),
    [Days, change] = useState(30);
  const { data, error } = useData<Day[]>(
    request,
    "stats",
    { Filter: { Days } },
    t,
  );
  const total = (key: Exclude<keyof Day, "day">) =>
    data?.reduce((n, d) => n + d[key], 0) || 0;
  const joined = total("joined"),
    max = Math.max(1, ...(data || []).map((d) => Math.max(d.joined, d.buyers)));
  return (
    <section className={s.card}>
      <div className={s.spread}>
        <h2>{t("Статистика франшизы", "Franchise statistics")}</h2>
        <div className={s.row}>
          {[7, 30, 90].map((n) => (
            <Button
              type="button"
              key={n}
              size="sm"
              variant={n === Days ? "primary" : "outline"}
              onClick={() => change(n)}
            >
              {n} {t("дней", "days")}
            </Button>
          ))}
        </div>
      </div>
      {!data ? (
        <p>{error || t("Загрузка…", "Loading…")}</p>
      ) : (
        <>
          <div className={a.metrics}>
            <button
              type="button"
              className={s.box}
              onClick={() => go({ Days, Group: "new" })}
            >
              <small>{t("Регистрации", "Registrations")} ↗</small>
              <strong>{joined}</strong>
              <small>
                {t("По приглашению", "By referral")} · {total("invited")}
              </small>
            </button>
            <button
              type="button"
              className={s.box}
              onClick={() => go({ Days, Group: "buyers" })}
            >
              <small>{t("Первые покупки", "First purchases")} ↗</small>
              <strong>{total("buyers")}</strong>
              <small>
                {t("Оплатили из новых", "New users converted")} ·{" "}
                {joined
                  ? ((100 * total("converted")) / joined).toFixed(1) + "%"
                  : "—"}
              </small>
            </button>
            <div className={s.box}>
              <small>{t("После возвратов", "Net of refunds")}</small>
              <strong>{money(total("revenue"))}</strong>
              <small>
                {total("stars")} XTR · {t("Бонусы", "Bonuses")}{" "}
                {money(total("bonus"))}
              </small>
            </div>
          </div>
          <h3>
            {t(
              "Регистрации и первые покупки",
              "Registrations and first purchases",
            )}
          </h3>
          <div className={a.chart}>
            {data
              .slice()
              .reverse()
              .map((d) => (
                <div
                  key={d.day}
                  title={d.day + " · " + d.joined + " / " + d.buyers}
                >
                  <i style={{ height: (100 * d.joined) / max + "%" }} />
                  <i style={{ height: (100 * d.buyers) / max + "%" }} />
                </div>
              ))}
          </div>
          <div className={s.spread}>
            <small>{data.at(-1)?.day}</small>
            <small className={a.legend}>
              {t("Регистрации", "Registrations")}{" "}
              <span>{t("Покупки", "Purchases")}</span>
            </small>
            <small>{data[0]?.day}</small>
          </div>
          <details>
            <summary>{t("Разбивка по дням, МСК", "Daily totals, MSK")}</summary>
            {data.map((d) => (
              <div className={s.spread} key={d.day}>
                <b>{d.day}</b>
                <small>
                  {d.joined} {t("новых", "new")} · {d.invited}{" "}
                  {t("по ссылке", "referred")} · {d.buyers}{" "}
                  {t("первых оплат", "first purchases")}
                </small>
                <span>
                  {money(d.revenue)} · {d.stars} XTR
                </span>
              </div>
            ))}
          </details>
        </>
      )}
    </section>
  );
}
