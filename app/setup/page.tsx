"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Circle,
  CircleAlert,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { AccessScene } from "@/app/login/access-scene";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { APIError, request } from "@/lib/api";
import { useText } from "@/lib/state";
import { setupStatus, validResponse } from "./status";
import s from "./setup.module.css";

const steps = ["token", "username", "password", "review"] as const;
type Step = (typeof steps)[number];
type Stage =
  | Step
  | "loading"
  | "creating"
  | "checking"
  | "unavailable"
  | "unknown"
  | "sealed"
  | "redirecting";
type Failure = "refused" | "invalid" | "conflict" | "limited" | "uncertain";
type Issue = Failure | "private" | "key" | "name" | "blank" | "length" | "mismatch" | "large";
const bytes = (value: string) => new TextEncoder().encode(value).length;
const keyState = (value: string) =>
  !value ? "empty" : !/^[a-f0-9]{1,64}$/i.test(value) ? "invalid" : value.length < 64 ? "partial" : "valid";
const passwordState = (value: string) =>
  !value
    ? "empty"
    : !value.trim()
      ? "blank"
      : bytes(value) > 72
        ? "long"
        : bytes(value) < 8
          ? "short"
          : "valid";
type MatchState = "empty" | "mismatch" | "match";

export default function Setup() {
  const t = useText();
  const [stage, setStage] = useState<Stage>("loading");
  const [issue, warn] = useState<Issue>();
  const [username, setUsername] = useState("");
  // Only publish validation states. Neither the key nor the password
  // is a controlled value or part of the review or validation markup.
  const [keyFormat, setKeyFormat] = useState<ReturnType<typeof keyState>>("empty");
  const [passFormat, setPassFormat] = useState<ReturnType<typeof passwordState>>("empty");
  const [match, setMatch] = useState<MatchState>("empty");
  const heading = useRef<HTMLHeadingElement>(null);
  const key = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const repeat = useRef<HTMLInputElement>(null);
  // Keep credentials only while moving between steps.
  const credentials = useRef({ token: "", password: "" });
  const active = useRef<AbortController | null>(null);
  const phase = useRef<Stage>("loading");

  function move(next: Stage, problem?: Issue) {
    phase.current = next;
    setKeyFormat("empty");
    setPassFormat("empty");
    setMatch("empty");
    setStage(next);
    warn(problem);
  }
  function checkPassword() {
    warn(undefined);
    const value = password.current?.value || "";
    const confirmation = repeat.current?.value || "";
    setPassFormat(passwordState(value));
    setMatch(!confirmation ? "empty" : confirmation === value ? "match" : "mismatch");
  }
  function clearFields() {
    for (const field of [key, password, repeat]) {
      if (field.current) field.current.value = "";
    }
  }
  function forget() {
    credentials.current = { token: "", password: "" };
    clearFields();
  }
  function signIn() {
    forget();
    setUsername("");
    move("redirecting");
    window.location.replace("/login/");
  }
  async function check(failure?: Failure) {
    if (
      active.current ||
      !["loading", "unavailable", "unknown", "sealed", "creating"].includes(phase.current)
    )
      return;
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    move(failure ? "checking" : "loading");
    let status: ReturnType<typeof setupStatus> = "unknown";
    try {
      const data = await request("setup/status", { project: "", signal: controller.signal });
      if (!controller.signal.aborted) status = setupStatus(data);
    } catch {
      // Only a valid status may open the wizard.
    } finally {
      clearTimeout(timer);
    }
    if (active.current !== controller) return;
    active.current = null;
    if (status === "complete") return signIn();
    if (status === "open") return move("token", failure);
    setUsername("");
    if (status === "sealed") return move("sealed");
    move(failure ? "unknown" : "unavailable");
  }

  useEffect(() => {
    void check();
    const leave = () => {
      active.current?.abort();
      active.current = null;
      forget();
    };
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      forget();
      setUsername("");
      const submitted = ["creating", "checking", "unknown"].includes(phase.current);
      phase.current = "loading";
      void check(submitted ? "uncertain" : undefined);
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", restore);
      leave();
    };
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [stage]);

  function includesKey(value: string) {
    const { token } = credentials.current;
    return !!token && value.toLowerCase().includes(token.toLowerCase());
  }
  function next() {
    if (active.current || phase.current !== stage) return;
    if (stage === "token") {
      const token = key.current?.value.trim() || "";
      if (keyState(token) !== "valid") return warn("key");
      credentials.current.token = token;
      clearFields();
      // A retry can carry the previous username into a different key attempt.
      if (includesKey(username)) {
        setUsername("");
        move("username", "private");
      } else move("username");
    } else if (stage === "username") {
      if (issue === "private") return;
      if (!username.trim() || username.includes("\0")) return warn("name");
      if (bytes(JSON.stringify({ username: username.trim(), password: "" })) + 8 > 16384)
        return warn("large");
      setUsername(username.trim());
      move("password");
    } else if (stage === "password") {
      const value = password.current?.value || "";
      const validity = passwordState(value);
      if (validity === "blank" || validity === "empty") return warn("blank");
      if (validity !== "valid") return warn("length");
      if (value !== repeat.current?.value) return warn("mismatch");
      if (bytes(JSON.stringify({ username, password: value })) > 16384) return warn("large");
      credentials.current.password = value;
      clearFields();
      move("review");
    }
  }
  function back() {
    if (active.current || phase.current !== stage) return;
    if (stage === "username") {
      setUsername("");
      forget();
      move("token");
    } else if (stage === "review" || stage === "password") {
      credentials.current.password = "";
      clearFields();
      move(stage === "review" ? "password" : "username");
    }
  }

  function editUsername() {
    if (active.current || phase.current !== "review") return;
    credentials.current.password = "";
    clearFields();
    move("username");
  }

  async function create() {
    if (active.current || phase.current !== "review") return;
    const { token, password } = credentials.current;
    forget();
    if (!token || !username || !password) return move("token");
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 20000);
    move("creating");
    let created = false;
    let failure: Failure = "uncertain";
    try {
      const result = await request<unknown>("setup/admin", {
        method: "POST",
        project: "",
        setupToken: token,
        body: { username, password },
        signal: controller.signal,
      });
      created =
        !controller.signal.aborted &&
        validResponse(result) &&
        result.status === "admin created" &&
        result.ok !== false;
    } catch (e) {
      if (!controller.signal.aborted && e instanceof APIError) {
        if (e.status === 403) failure = "refused";
        if (e.status === 409) failure = "conflict";
        if (e.status === 400) failure = "invalid";
        if (e.status === 429) failure = "limited";
      }
    } finally {
      clearTimeout(timer);
    }
    if (active.current !== controller) return;
    active.current = null;
    if (created) return signIn();
    // A competing installation may have closed setup. Verify by reading
    // status, never by replaying the submitted header and password.
    void check(failure);
  }

  const errors: Record<Issue, string> = {
    key: t(
      "Введите 64 символа ключа. Допустимы цифры и буквы от A до F.",
      "Enter all 64 characters of the key, using digits and letters A to F.",
    ),
    private: t(
      "Ключ установки нельзя использовать как имя. Выберите другой логин.",
      "The setup key cannot be used as a username. Choose a different sign-in name.",
    ),
    name: t("Укажите имя пользователя.", "Enter a username."),
    large: t("Имя слишком длинное. Укажите более короткое имя.", "Username too long. Choose a shorter name."),
    blank: t(
      "Введите пароль, содержащий хотя бы один символ кроме пробела.",
      "Enter a password with at least one non-space character.",
    ),
    length: t("Пароль должен занимать от 8 до 72 байт.", "Use a password of 8 to 72 bytes."),
    mismatch: t("Пароли не совпадают. Повторите ввод.", "Passwords do not match. Try again."),
    refused: t(
      "Сервер отклонил запрос. Проверьте ключ установки и его регистр.",
      "The server rejected the request. Check the setup key, including letter case.",
    ),
    invalid: t(
      "Проверьте имя и пароль. Чтобы продолжить, введите ключ заново.",
      "Check the username and password. Re-enter the setup key to continue.",
    ),
    conflict: t(
      "Установка ещё открыта. Создать владельца не удалось. Проверьте данные перед новой попыткой.",
      "Setup is still open. Could not create the owner. Check the details before trying again.",
    ),
    limited: t(
      "Слишком много попыток. Подождите перед повторной настройкой.",
      "Too many attempts. Wait before trying setup again.",
    ),
    uncertain: t(
      "Установка ещё открыта. Сервер не подтвердил создание владельца. Для новой попытки введите ключ заново.",
      "Setup is still open. The server did not confirm owner creation. Re-enter the key to start a new attempt.",
    ),
  };
  const labels = {
    token: t("Ключ", "Key"),
    username: t("Владелец", "Owner"),
    password: t("Пароль", "Password"),
    review: t("Итог", "Review"),
  };
  const titles: Record<Stage, string> = {
    loading: t("Проверяем установку", "Checking setup"),
    token: t("Ключ установки", "Setup key"),
    username: t("Владелец панели", "Panel owner"),
    password: t("Создайте пароль", "Create a password"),
    review: t("Проверьте данные", "Review details"),
    creating: t("Создаём владельца", "Creating the owner"),
    checking: t("Проверяем результат", "Verifying the result"),
    redirecting: t("Переходим ко входу", "Opening sign-in"),
    unavailable: t("Нет данных об установке", "Setup status unavailable"),
    unknown: t("Нет подтверждения", "Result not confirmed"),
    sealed: t("Установка закрыта", "Setup closed"),
  };
  const descriptions: Record<Stage, React.ReactNode> = {
    loading: t("Запрашиваем состояние панели.", "Reading the current panel status."),
    token: (
      <>
        {t("Откройте файл ", "Open ")}
        <code>bootstrap.token</code>
        {t(
          " в каталоге данных на сервере и скопируйте ключ целиком.",
          " in the server data directory and copy the full key.",
        )}
      </>
    ),
    username: t(
      "Укажите логин для входа в панель. Владелец управляет доступом команды и всеми проектами.",
      "Choose a sign-in name. The owner manages team access and all projects.",
    ),
    password: t(
      "От 8 до 72 байт. Буква кириллицы занимает два байта. Сохраните пароль в надёжном месте.",
      "Use 8 to 72 bytes. Non-ASCII characters can take several bytes. Keep the password somewhere safe.",
    ),
    review: t(
      "После создания владельца настройка закроется. Для входа понадобятся этот логин и пароль.",
      "Creating the owner closes setup. Use this username and password to sign in.",
    ),
    creating: t("Дождитесь ответа панели.", "Waiting for the panel to respond."),
    checking: t("Уточняем, создана ли учётная запись.", "Checking whether the account exists."),
    redirecting: t(
      "Если переход не начался, откройте страницу входа.",
      "If you are not redirected, open sign-in.",
    ),
    unavailable: t(
      "Связь с панелью прервалась или пришёл неполный ответ. Повторите проверку.",
      "The panel did not return a valid status. Try checking again.",
    ),
    unknown: t(
      "Запрос уже отправлен. Проверьте состояние панели. Ключ и пароль повторно не отправляются.",
      "The request was sent. Check the panel status. Your key and password will not be sent again.",
    ),
    sealed: t(
      "Сервер закрыл настройку, но не подтвердил наличие владельца. Проверьте состояние панели на сервере.",
      "The server closed setup without confirming an owner. Check the panel on the installation host.",
    ),
  };
  const index = steps.findIndex((step) => step === stage);
  const pending = stage === "loading" || stage === "creating" || stage === "checking";
  const passwordIssue = issue === "length" || issue === "blank";
  const intro = (
    <div className={s.intro}>
      <h1 ref={heading} tabIndex={-1}>
        {titles[stage]}
      </h1>
      <p>{descriptions[stage]}</p>
    </div>
  );
  return (
    <AccessScene wide>
      <div className={s.content} data-setup={stage} aria-busy={pending}>
        <div className={s.line}>
          <strong>
            <ShieldCheck size={18} aria-hidden />
            {t("Первый запуск", "First launch")}
          </strong>
          {index >= 0 && (
            <span>
              {t("Шаг", "Step")} {index + 1} {t("из", "of")} {steps.length}
            </span>
          )}
        </div>
        {index >= 0 ? (
          <>
            <ol className={s.steps} aria-label={t("Шаги настройки", "Setup steps")}>
              {steps.map((step, position) => (
                <li
                  key={step}
                  data-done={position < index}
                  aria-current={stage === step ? "step" : undefined}
                >
                  {labels[step]}
                </li>
              ))}
            </ol>
            {intro}
            <form
              className={s.form}
              onSubmit={(e) => {
                e.preventDefault();
                next();
              }}
              noValidate
            >
              {stage === "token" && (
                <div className={s.field} data-setup-key-state={keyFormat}>
                  <label htmlFor="setup-token">{t("Ключ первичной настройки", "Bootstrap key")}</label>
                  <Input
                    id="setup-token"
                    type="password"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    ref={key}
                    required
                    leftIcon={<KeyRound size={17} aria-hidden />}
                    invalid={issue === "key" || keyFormat === "invalid"}
                    aria-describedby={issue ? "setup-error setup-token-hint" : "setup-token-hint"}
                    onChange={(event) => {
                      warn(undefined);
                      setKeyFormat(keyState(event.target.value.trim()));
                    }}
                  />
                  <div
                    className={s.indicator}
                    data-valid={keyFormat === "valid"}
                    id="setup-token-hint"
                    role="status"
                  >
                    {keyFormat === "valid" ? <Check size={16} aria-hidden /> : <Lock size={15} aria-hidden />}
                    <span>
                      {keyFormat === "valid"
                        ? t(
                            "Формат верный. Сервер проверит ключ при создании владельца.",
                            "Format accepted. The server will check the key when creating the owner.",
                          )
                        : t(
                            "64 знака, цифры и буквы A–F. Никому не передавайте ключ.",
                            "64 characters, digits and letters A–F. Keep the key private.",
                          )}
                    </span>
                  </div>
                </div>
              )}
              {stage === "username" && (
                <div className={s.field}>
                  <label htmlFor="setup-user">{t("Имя пользователя", "Username")}</label>
                  <Input
                    id="setup-user"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={username}
                    required
                    leftIcon={<UserRound size={17} aria-hidden />}
                    invalid={!!issue}
                    aria-describedby={issue ? "setup-error" : "setup-user-hint"}
                    onChange={(e) => {
                      const entered = e.target.value;
                      if (includesKey(entered)) {
                        setUsername("");
                        warn("private");
                      } else {
                        warn(undefined);
                        setUsername(entered);
                      }
                    }}
                  />
                  <small id="setup-user-hint">
                    {t(
                      "Пробелы в начале и конце имени будут удалены.",
                      "Leading and trailing spaces will be removed.",
                    )}
                  </small>
                </div>
              )}
              {stage === "password" && (
                <>
                  <div className={s.field}>
                    <label htmlFor="setup-password">{t("Пароль", "Password")}</label>
                    <Input
                      id="setup-password"
                      type="password"
                      autoComplete="new-password"
                      ref={password}
                      required
                      leftIcon={<Lock size={17} aria-hidden />}
                      invalid={passwordIssue || passFormat === "long"}
                      aria-describedby={
                        passwordIssue ? "setup-error setup-password-hint" : "setup-password-hint"
                      }
                      onChange={checkPassword}
                    />
                  </div>
                  <div className={s.field}>
                    <label htmlFor="setup-repeat">{t("Повторите пароль", "Confirm password")}</label>
                    <Input
                      id="setup-repeat"
                      type="password"
                      autoComplete="new-password"
                      ref={repeat}
                      required
                      leftIcon={<Lock size={17} aria-hidden />}
                      invalid={issue === "mismatch"}
                      aria-describedby={
                        issue === "mismatch" ? "setup-error setup-password-hint" : "setup-password-hint"
                      }
                      onChange={checkPassword}
                    />
                  </div>
                  <div className={s.checklist} id="setup-password-hint" role="status">
                    <div data-setup-password-state={passFormat} data-valid={passFormat === "valid"}>
                      {passFormat === "valid" ? (
                        <Check size={16} aria-hidden />
                      ) : (
                        <Circle size={16} aria-hidden />
                      )}
                      {passFormat === "blank"
                        ? t("Нужен символ кроме пробела", "Include a non-space character")
                        : passFormat === "long"
                          ? t("Превышен предел 72 байта", "Over the 72-byte limit")
                          : passFormat === "short"
                            ? t("Пока меньше 8 байт", "Fewer than 8 bytes")
                            : passFormat === "valid"
                              ? t("Длина подходит", "Length accepted")
                              : t("От 8 до 72 байт", "8 to 72 bytes")}
                    </div>
                    <div data-setup-match={match} data-valid={match === "match"}>
                      {match === "match" ? <Check size={16} aria-hidden /> : <Circle size={16} aria-hidden />}
                      {match === "match"
                        ? t("Пароли совпадают", "Passwords match")
                        : match === "mismatch"
                          ? t("Пароли пока не совпадают", "Passwords do not match yet")
                          : t("Повторите пароль", "Confirm the password")}
                    </div>
                  </div>
                </>
              )}
              {stage === "review" && (
                <dl className={s.review}>
                  <div>
                    <dt>{t("Имя пользователя", "Username")}</dt>
                    <dd>
                      <bdi>{username}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt>{t("Доступ", "Access")}</dt>
                    <dd>{t("Владелец панели", "Panel owner")}</dd>
                  </div>
                  <div>
                    <dt>{t("Пароль", "Password")}</dt>
                    <dd>
                      <Check size={16} aria-hidden />
                      {t("Введён дважды", "Confirmed")}
                    </dd>
                  </div>
                </dl>
              )}
              {stage === "review" && (
                <div className={s.edit}>
                  <button type="button" data-setup-edit-user="" onClick={editUsername}>
                    {t("Изменить логин", "Edit username")}
                  </button>
                  <small>
                    {t("Пароль нужно будет ввести заново.", "You will need to re-enter your password.")}
                  </small>
                </div>
              )}
              {issue && (
                <p role="alert" id="setup-error" className={s.error}>
                  <CircleAlert size={17} aria-hidden />
                  {errors[issue]}
                </p>
              )}
              <div className={s.actions}>
                {index > 0 && (
                  <Button type="button" variant="outline" onClick={back} leftIcon={<ArrowLeft size={16} />}>
                    {t("Назад", "Back")}
                  </Button>
                )}
                {stage === "review" ? (
                  <Button key="create" type="button" onClick={create}>
                    {t("Создать владельца", "Create owner")}
                  </Button>
                ) : (
                  <Button type="submit" rightIcon={<ArrowRight size={16} />}>
                    {t("Продолжить", "Continue")}
                  </Button>
                )}
              </div>
            </form>
          </>
        ) : (
          <>
            <div className={s.result} role={pending || stage === "redirecting" ? "status" : "alert"}>
              {pending ? (
                <RefreshCw className={s.spinner} size={24} aria-hidden />
              ) : stage === "redirecting" ? (
                <Check size={24} aria-hidden />
              ) : (
                <CircleAlert size={24} aria-hidden />
              )}
              {intro}
            </div>
            {stage === "redirecting" ? (
              <a href="/login/">{t("Перейти ко входу", "Go to sign-in")}</a>
            ) : (
              !pending && (
                <Button
                  type="button"
                  onClick={() => check(stage === "unknown" ? "uncertain" : undefined)}
                  leftIcon={<RefreshCw size={16} />}
                >
                  {t("Проверить состояние", "Check status")}
                </Button>
              )
            )}
          </>
        )}
      </div>
    </AccessScene>
  );
}
