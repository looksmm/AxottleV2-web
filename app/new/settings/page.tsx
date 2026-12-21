"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Globe2, Monitor, Moon, RefreshCw, Sun } from "lucide-react";
import { SectionIntro } from "@/components/new/section-intro";
import { Operations, Tabs } from "@/components/new/operations/host";
import { Protection } from "@/components/new/operations/protection";
import { Updates } from "@/components/new/operations/updates";
import { SignInMethods } from "@/components/new/workspace/embedded";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { Select } from "@/components/new/select";
import { PageHeader } from "@/components/new/feedback";
import { InlineLoader } from "@/components/new/state";
import { useI18n } from "@/lib/i18n";
import { usePresentation } from "@/lib/presentation";
import { useSession, useText } from "@/lib/state";
import { useAxoTheme } from "../theme";
import { GeneralEditor, changes, invalidField, type Field } from "./general";
import s from "./general.module.css";

const languages = [{ value: "ru", label: "Русский" }, { value: "en", label: "English" }];
const popular = ["UTC", "Europe/Moscow", "Asia/Yekaterinburg", "Asia/Novosibirsk", "Europe/Berlin", "America/New_York"];
const available = Intl.supportedValuesOf?.("timeZone") ?? [];
const zones = [...new Set([...popular, ...available])].map(value => ({ value, label: value }));
function zoneOptions(current: string) {
  return zones.some(z => z.value === current) ? zones : [{ value: current, label: current }, ...zones];
}

function preview(zone: string, language: string) {
  if (!zone || zone === "Local") return "";
  try {
    return new Intl.DateTimeFormat(language === "en" ? "en-GB" : "ru-RU", {
      timeZone: zone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "longOffset",
    }).format(new Date());
  } catch {
    return "";
  }
}

function PanelPreferences({ editor, canView }: { editor: GeneralEditor; canView: boolean }) {
  const t = useText();
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot, editor.snapshot);
  const { busy, checking, error, form, conflicts, saved, canEdit } = state;
  const changed = changes(state);
  const invalid = invalidField(state);
  const locked = !canEdit || !!busy || checking || error === "load";
  const name = form["panel.name"], zone = form["panel.timezone"], language = form["panel.language"];
  const labels = {
    "panel.name": t("Название панели", "Panel name"),
    "panel.language": t("Язык панели по умолчанию", "Default panel language"),
    "panel.timezone": t("Часовой пояс", "Time zone"),
  };
  const notices = {
    saved: t("Настройки сохранены", "Settings saved"),
    matched: t("Значения на сервере совпадают с вашими.", "Server values match your changes."),
    changed: t("Настройки изменились. Проверьте значения перед сохранением.", "Settings changed. Review before saving."),
    unconfirmed: t("Сервер не подтвердил запись. Проверьте черновик перед повтором.",
      "Save unconfirmed. Review your draft before retrying."),
  };
  const mode = error === "denied" ? "denied" : error === "load" ? "error" : checking ? "verifying"
    : busy === "saving" ? "saving" : !saved ? "loading" : !canEdit ? "readonly" : conflicts.length ? "conflict"
    : changed.length ? "draft" : state.notice === "saved" ? "saved" : "ready";
  const blocked = (key: Field) => locked || conflicts.includes(key);
  function display(key: Field, value: string) {
    return key === "panel.language" ? languages.find(l => l.value === value)?.label ?? value : value || "—";
  }
  const bytes = new TextEncoder().encode(name).length;
  const example = preview(zone, language);
  const nameError = invalid === "panel.name";
  return (
    <section className={s.card} data-general-panel="" id="panel-defaults" tabIndex={-1} data-state={mode} aria-labelledby="general-heading">
      <header className={s.line}>
        <h3 id="general-heading"><Globe2 size={19} aria-hidden />{t("Для всей панели", "Panel defaults")}</h3>
        {canView && <Button type="button" variant="outline" loading={busy === "reading"} disabled={!!busy}
          leftIcon={<RefreshCw size={15} />} onClick={editor.refresh}>
          {error === "load" || error === "denied" ? t("Повторить", "Retry") : t("Обновить", "Refresh")}
        </Button>}
      </header>
      {error === "denied" && <p role="alert" className={s.alert}>
        {t("Нет доступа к общим настройкам панели.", "You do not have access to panel preferences.")}
      </p>}
      {error === "load" && <p role="alert" className={s.alert}>
        {checking ? t("Не удалось проверить результат записи. Повторите загрузку перед сохранением.",
          "Could not verify the write. Reload settings before saving.")
          : t("Не удалось загрузить актуальные настройки. Повторите загрузку.",
            "Could not load current settings. Retry the request.")}
      </p>}
      {!saved && !error && <InlineLoader />}
      {saved && <form className={s.stack} data-settings-dirty={changed.length > 0} onSubmit={e => { e.preventDefault(); void editor.save(); }}>
        <div className={s.scope}>
          <span>{t("Общие для всех проектов", "Shared by all projects")}</span>
          {!canEdit && <strong>{t("Только просмотр", "Read only")}</strong>}
        </div>
        <div className={s.field}>
          <div className={s.line}>
            <label htmlFor="panel-name">{labels["panel.name"]}</label>
            <span className={s.note}>{bytes} / 120 {t("байт", "bytes")}</span>
          </div>
          <Input id="panel-name" value={name} autoComplete="off" disabled={blocked("panel.name")}
            invalid={nameError} aria-describedby={nameError ? "panel-name-error" : undefined}
            onChange={e => editor.update("panel.name", e.target.value)} />
          {nameError && <p id="panel-name-error" role="alert" className={s.warning}>
            {!name.trim() ? t("Введите название панели.", "Enter a panel name.")
              : /[\r\n]/.test(name) ? t("Укажите название в одну строку.", "Use a single line for the name.")
              : t("Сократите название до 120 байт. Буква кириллицы занимает два байта.",
                "Shorten the name to 120 bytes. Each Cyrillic letter takes two bytes.")}
          </p>}
        </div>
        <div className={s.field}>
          <span>{labels["panel.language"]}</span>
          <Select ariaLabel={labels["panel.language"]} value={language}
            disabled={blocked("panel.language")} onChange={v => editor.update("panel.language", v)}
            options={languages.some(l => l.value === language) ? languages :
              [...languages, { value: language, label: language, disabled: true }]} />
          <p className={s.note}>{t("Используется при первом входе без сохранённого выбора.",
            "Used on first visit when no language is saved.")}</p>
        </div>
        <div className={s.field}>
          <span>{labels["panel.timezone"]}</span>
          <Select ariaLabel={labels["panel.timezone"]} value={zone} searchable
            searchPlaceholder={t("Поиск по городу или региону", "Search by city or region")}
            options={zoneOptions(zone)} disabled={blocked("panel.timezone")}
            onChange={v => editor.update("panel.timezone", v)} />
          {example && <div className={s.preview} data-timezone-preview={zone}>
            <span>{t("Пример даты и времени", "Date and time preview")}</span><strong>{example}</strong>
          </div>}
          {invalid === "panel.timezone" && <p className={s.warning} role="alert">
            {t("Выберите допустимый часовой пояс.", "Choose a valid time zone.")}
          </p>}
        </div>
        {changed.length > 0 && <div className={s.diff}>
          <h4>{t("Перед сохранением", "Review changes")}</h4>
          {conflicts.length > 0 && <p className={s.warning} role="alert">
            {t("Эти поля изменились в другом окне. Выберите, какие значения сохранить.",
              "These fields changed in another window. Choose which values to keep.")}
          </p>}
          {changed.map(key => <div key={key} className={s.change} data-change={key}
            data-conflict={conflicts.includes(key) ? key : undefined}>
            <strong>{labels[key]}</strong>
            <dl>
              <dt>{t("На сервере", "On server")}</dt><dd>{display(key, saved[key])}</dd>
              <dt>{t("Черновик", "Draft")}</dt><dd>{display(key, form[key])}</dd>
            </dl>
            {conflicts.includes(key) && <div role="group" aria-label={labels[key]} className={s.actions}>
              <Button type="button" variant="outline" disabled={locked} onClick={() => editor.resolve(key, true)}>
                {t("Оставить моё", "Keep mine")}
              </Button>
              <Button type="button" variant="outline" disabled={locked} onClick={() => editor.resolve(key, false)}>
                {t("Принять с сервера", "Use server value")}
              </Button>
            </div>}
          </div>)}
        </div>}
        {canEdit && <div className={s.footer}>
          {checking && !error && <p className={s.note} role="status">
            {t("Сверяем значения с сервером…", "Checking values with the server…")}
          </p>}
          {error === "invalid" && <p role="alert" className={s.alert}>
            {t("Сервер отклонил изменения. Проверьте введённые значения.", "The server rejected the changes. Check the fields.")}
          </p>}
          {state.presentationError && <p role="alert" className={s.alert}>
            {t("Не удалось применить настройки в этом окне. Нажмите «Обновить».",
              "Could not apply settings in this window. Select Refresh.")}
          </p>}
          <div className={s.line}>
            {!error && !checking && !conflicts.length && <span className={s.note} role="status">
              {state.notice ? notices[state.notice] : changed.length
                ? t("Изменено полей", "Fields changed") + " · " + changed.length
                : t("Нет изменений", "No changes")}
            </span>}
            <div className={s.actions}>
              {changed.length > 0 && <Button type="button" variant="outline" disabled={locked} onClick={editor.reset}>
                {t("Сбросить", "Reset")}
              </Button>}
              <Button type="submit" disabled={locked || !changed.length || !!conflicts.length || !!invalid}
                loading={busy === "saving"} leftIcon={<Check size={16}/>}>
                {busy === "saving" ? t("Сохраняем…", "Saving…") : t("Сохранить", "Save")}
              </Button>
            </div>
          </div>
        </div>}
      </form>}
    </section>
  );
}

function BrowserPreferences() {
  const t = useText();
  const theme = useAxoTheme();
  const { lang, setLang } = useI18n();
  const groups = [
    { label: t("Тема", "Theme"), choices: [
      { label: t("Светлая", "Light"), icon: <Sun size={18}/>, selected: theme.mode === "light", choose: () => theme.setMode("light") },
      { label: t("Тёмная", "Dark"), icon: <Moon size={18}/>, selected: theme.mode === "dark", choose: () => theme.setMode("dark") },
    ] },
    { label: t("Цвет акцента", "Accent color"), choices: [
      { label: t("Коралловый", "Coral"), icon: <i className={s.coral}/>, selected: theme.palette === "coral", choose: () => theme.setPalette("coral") },
      { label: t("Мятный", "Mint"), icon: <i className={s.mint}/>, selected: theme.palette === "mint", choose: () => theme.setPalette("mint") },
    ] },
    { label: t("Язык интерфейса", "Interface language"), choices: [
      { label: "Русский", icon: null, selected: lang === "ru", choose: () => setLang("ru") },
      { label: "English", icon: null, selected: lang === "en", choose: () => setLang("en") },
    ] },
  ];
  return <section className={s.card} data-general-browser="" id="browser-defaults" tabIndex={-1} aria-labelledby="browser-heading">
    <h3 id="browser-heading"><Monitor size={19} aria-hidden />{t("В этом браузере", "This browser")}</h3>
    <p className={s.scope}>{t("Личные настройки применяются сразу.", "Personal choices apply immediately.")}</p>
    {groups.map(group => <div key={group.label} className={s.field}>
      <span>{group.label}</span>
      <div role="group" aria-label={group.label} className={s.choices}>
        {group.choices.map(option => <button key={option.label} type="button"
          aria-pressed={option.selected} onClick={option.choose}>
          {option.icon && <span aria-hidden>{option.icon}</span>}{option.label}
        </button>)}
      </div>
    </div>)}
  </section>;
}

function General({ editor, canView }: { editor: GeneralEditor; canView: boolean }) {
  const t = useText();
  const { me } = useSession();
  return <div className={s.root}>
    <SectionIntro compact nested art="settings" title={t("Параметры панели", "Panel preferences")}
      description={t("Общие параметры действуют во всех проектах. Тему, цвет и язык интерфейса каждый выбирает для себя.",
        "Panel defaults apply across projects. Each operator can choose a theme, accent and language.")} />
    <nav className={s.jump} aria-label={t("Разделы общих настроек", "General settings sections")}>
      <a href="#panel-defaults">{t("Для всей панели", "Panel defaults")}</a>
      <a href="#browser-defaults">{t("В этом браузере", "This browser")}</a>
      {me?.is_bootstrap_superuser && <a href="#panel-protection">{t("Защита сервера", "Server protection")}</a>}
    </nav>
    <div className={s.columns}>
      <PanelPreferences editor={editor} canView={canView} />
      <BrowserPreferences />
    </div>
    {me?.is_bootstrap_superuser && <div id="panel-protection" tabIndex={-1}><Protection /></div>}
  </div>;
}

function SettingsPage({ canView, canEdit }: { canView: boolean; canEdit: boolean }) {
  const presentation = usePresentation();
  const t = useText();
  const [editor] = useState(() => new GeneralEditor(canView, canEdit, presentation.refresh));
  const [section, setSection] = useState("");
  const workspace = presentation.workspace_tools === "enabled";
  useEffect(() => {
    if (workspace || presentation.state === "loading") return;
    const read = () => setSection(new URLSearchParams(location.search).get("tab") === "updates" ? "updates" : "general");
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [workspace, presentation.state]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!changes(editor.snapshot()).length && !document.querySelector('[data-settings-dirty="true"]')) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editor]);
  const general = <General editor={editor} canView={canView}/>;
  const title = t("Настройки", "Settings");
  if (presentation.state === "loading") return <InlineLoader />;
  if (workspace) return <Operations title={title} general={general} auth={<SignInMethods />} />;
  return <>
    <PageHeader title={title}/>
    <div className="sc-tabs"><Tabs label={title} value={section} items={[
      { value: "general", label: t("Общие", "General") },
      { value: "updates", label: t("Обновления", "Updates") },
    ]} onChange={(key: string) => {
      const url = new URL(location.href);
      url.searchParams.set("tab", key);
      history.replaceState(history.state, "", url);
      setSection(key);
    }}/></div>
    {section === "updates" ? <Updates /> : section === "general" && general}
  </>;
}

export default function Settings() {
  const { me, can } = useSession();
  const canView = can("settings.view"), canEdit = can("settings.manage");
  return <SettingsPage key={JSON.stringify([me?.id, canView, canEdit])} canView={canView} canEdit={canEdit}/>;
}
