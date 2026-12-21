"use client";
import { useEffect, useRef, useState } from "react";
import { Clock, Monitor, LogOut } from "lucide-react";
import { Button } from "@/components/new/button";
import { Dialog } from "@/components/new/dialog";
import { useText } from "@/lib/state";
import { sameSessions, type AccountState, type SessionList, type Result } from "./account";
import s from "./profile.module.css";

type Props = {
  state: AccountState;
  reload: () => void;
  submit: (action: { kind: "revoke"; expected: SessionList }) => Promise<Result | null>;
};
const preview = 6;

export function Sessions({ state, reload, submit }: Props) {
  const t = useText();
  const [notice, setNotice] = useState<{ bad?: boolean; text: string }>();
  const [selected, confirm] = useState<SessionList>();
  const [expanded, expand] = useState(false);
  const sending = useRef(false);
  const resultRef = useRef<HTMLParagraphElement>(null);
  const locked = state.reading || !!state.busy;
  const list = state.sessions;
  const matches = selected && sameSessions(selected, list);
  const changed = t(
    "Список сеансов изменился. Проверьте его и подтвердите действие заново.",
    "The session list changed. Review it before confirming again.",
  );
  const format = (date: string) => (
    <time dateTime={date}>
      {new Date(date).toLocaleString(t("ru-RU", "en-GB"), { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );

  useEffect(() => {
    if (selected && !matches && !sending.current) {
      confirm(undefined);
      if (list) setNotice({ bad: true, text: changed });
    }
  }, [selected, matches, changed, list]);
  useEffect(() => {
    if (notice && !selected) resultRef.current?.focus({ preventScroll: true });
  }, [notice, selected]);
  const close = () => {
    if (!sending.current) confirm(undefined);
  };
  async function revoke() {
    if (!selected || !matches || locked || sending.current) return;
    sending.current = true;
    try {
      const result = await submit({ kind: "revoke", expected: selected });
      if (result?.kind === "complete") {
        expand(false);
        setNotice({
          text:
            result.revoked === 0
              ? t("Других активных сеансов уже нет.", "There were no other active sessions.")
              : t("Завершено сеансов · ", "Sessions closed · ") + result.revoked,
        });
      } else if (result?.kind === "error") {
        const message =
          result.reason === "changed"
            ? changed
            : result.reason === "limited"
              ? t(
                  "Слишком много попыток. Подождите перед повтором.",
                  "Too many attempts. Wait before retrying.",
                )
              : result.reason === "unknown"
                ? t(
                    "Панель не подтвердила завершение сеансов. Сверьте список перед повтором.",
                    "Sign-out unconfirmed. Verify the list before trying again.",
                  )
                : t(
                    "Не удалось проверить или завершить сеансы. Обновите список.",
                    "Could not verify or end sessions. Refresh the list.",
                  );
        setNotice({ bad: true, text: message });
      }
    } finally {
      sending.current = false;
      confirm(undefined);
    }
  }

  return (
    <section
      id="account-sessions"
      tabIndex={-1}
      className={s.card}
      data-account-sessions=""
      aria-busy={state.reading || state.busy === "revoke"}
      data-state={list ? "ready" : state.reading ? "loading" : "unavailable"}
    >
      <header className={s.line}>
        <div className={s.heading}>
          <Clock aria-hidden size={19} />
          <h2>{t("Активные сеансы", "Active sessions")}</h2>
          {list && (
            <span className={s.count} data-session-total={list.total}>
              {list.total}
            </span>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          aria-label={t("Обновить сеансы", "Refresh sessions")}
          onClick={() => {
            setNotice(undefined);
            reload();
          }}
          disabled={locked}
        >
          {t("Обновить", "Refresh")}
        </Button>
      </header>
      {notice && (
        <p ref={resultRef} tabIndex={-1} className={s.notice} role={notice.bad ? "alert" : "status"}>
          {notice.text}
        </p>
      )}
      {!list ? (
        <p role={state.reading ? "status" : "alert"}>
          {state.reading
            ? t("Обновляем сеансы…", "Refreshing sessions…")
            : t(
                "Список сеансов недоступен. Повторите обновление.",
                "Session list unavailable. Try refreshing.",
              )}
        </p>
      ) : (
        <>
          <p className={s.note}>
            {t("Время указано для вашего устройства.", "Times are shown in your local time zone.")}
          </p>
          <ul className={s.sessions} id="account-session-list" role="list">
            {list.items.slice(0, expanded ? list.items.length : preview).map((row, i) => (
              <li key={i} data-current={row.current}>
                <div className={s.heading}>
                  <Monitor size={16} aria-hidden />
                  <strong>
                    {row.current ? t("Этот сеанс", "Current session") : t("Другой сеанс", "Other session")}
                  </strong>
                </div>
                <dl>
                  <div>
                    <dt>{t("Вход", "Signed in")}</dt>
                    <dd>{format(row.started_at)}</dd>
                  </div>
                  <div>
                    <dt>{t("Истекает", "Expires")}</dt>
                    <dd>{format(row.expires_at)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
          {list.items.length > preview && (
            <div className={s.line}>
              <p className={s.note}>
                {t("Показано", "Showing")} {expanded ? list.items.length : preview} / {list.total}
              </p>
              <Button
                type="button"
                variant="outline"
                aria-controls="account-session-list"
                aria-expanded={expanded}
                onClick={() => expand(!expanded)}
              >
                {expanded
                  ? t("Свернуть", "Show fewer")
                  : t("Показать ещё · ", "Show more · ") + (list.items.length - preview)}
              </Button>
            </div>
          )}
          {list.total > list.items.length && (
            <p className={s.note}>
              {t(
                "В списке доступны этот сеанс и 19 последних входов.",
                "This list shows the current session and 19 recent sign-ins.",
              )}
            </p>
          )}
          {list.total > 1 ? (
            <div className={s.sessionActions}>
              <p>
                {t(
                  "Если вы не узнаёте время входа, завершите остальные сеансы и смените пароль.",
                  "If a sign-in looks unfamiliar, end other sessions and change your password.",
                )}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setNotice(undefined);
                  confirm(list);
                }}
                disabled={locked}
              >
                {t("Завершить другие сеансы", "Sign out other sessions")}
              </Button>
            </div>
          ) : (
            <p className={s.note}>{t("Активен только этот сеанс.", "Only this session is active.")}</p>
          )}
        </>
      )}
      {selected && matches && (
        <Dialog open size="sm" onClose={close} title={t("Завершить другие сеансы?", "End other sessions?")}>
          <div data-session-revoke="" className={s.dialog}>
            <div className={s.inset}>
              <div className={s.heading}>
                <LogOut aria-hidden size={18} />
                <strong data-session-count={selected.total - 1}>
                  {t("Будет завершено · ", "Sessions to close · ")}
                  {selected.total - 1}
                </strong>
              </div>
              <p>
                {t(
                  "Этот сеанс останется открытым. На других устройствах понадобится снова войти.",
                  "This session stays open. Other devices will need to sign in again.",
                )}
              </p>
            </div>
            {selected.total > selected.items.length && (
              <p className={s.note}>
                {t(
                  "Завершатся и сеансы, которые не вошли в список.",
                  "Sessions outside the displayed list are also included.",
                )}
              </p>
            )}
            <div className={s.actions}>
              <Button
                type="button"
                data-action="cancel"
                variant="outline"
                disabled={state.busy === "revoke"}
                onClick={close}
              >
                {t("Отмена", "Cancel")}
              </Button>
              <Button
                type="button"
                data-action="confirm"
                variant="danger"
                loading={state.busy === "revoke"}
                onClick={revoke}
                disabled={locked}
              >
                {t("Завершить сеансы", "End sessions")}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
