import { useText } from "@/lib/state";
import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw, RotateCcw, Upload, Eye, X } from "lucide-react";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { Select } from "@/components/new/select";
import {
  type MarkFont,
  markFonts,
  isMarkFont,
  loadMarkFonts,
  scenes,
  themes,
  renderAsset,
  canvas,
  landscape,
  blobOf,
  save,
  icoFile,
  readLogo,
  asData,
  zip,
} from "@/components/new/franchise-art/renderer";
import { screenNames, type Config } from "./model";
import s from "./panel.module.css";
import a from "./artwork.module.css";

const themeNames: Record<string, string> = {
  horizon: "Horizon",
  north: "North",
  orbit: "Orbit",
  forma: "Amber",
};
const sceneNames: Record<string, string> = {
  start: "Main menu",
  subscriptions: "My subscriptions",
  buy: "Checkout",
  devices: "Devices",
  traffic: "Traffic",
  gift: "Gifts",
  support: "Support",
  partner: "Partner",
  promo: "Promo code",
};
const screenLabels: Record<string, string> = {
  new: "New customer",
  account: "My subscription",
  active: "Subscriber",
  expired: "Expired",
  about: "About",
  help: "Help",
};
class AssetError extends Error {}
const defaults: Record<string, string> = {
  new: "start",
  active: "start",
  expired: "buy",
  account: "subscriptions",
  help: "support",
  about: "start",
};
const firstLetter = (v: string) =>
  v
    .trim()
    .toUpperCase()
    .match(/[\p{L}\p{N}]/u)?.[0] || "";
export type ArtDraft = {
  selected: Record<string, string>;
  custom: HTMLCanvasElement | null;
  avatar: boolean;
  changed: boolean;
};
export function artDraft(config: Config): ArtDraft {
  return {
    custom: null,
    avatar:
      !!config.BotAvatar ||
      (!config.Favicon &&
        (!config.Logo ||
          config.Logo.startsWith(
            "https://" + config.Domain + "/assets/franchise/banners/",
          ))),
    changed: false,
    selected: Object.fromEntries(
      Object.entries(defaults).map(([k, d]) => {
        const cur = config.Screens[k];
        return [
          k,
          cur?.Image
            ? scenes.find(([id]) => id === cur.ArtScene)?.[0] || ""
            : d,
        ];
      }),
    ),
  };
}
function style(c: Config) {
  const theme =
    c.Business.Theme && Object.hasOwn(themes, c.Business.Theme)
      ? c.Business.Theme
      : "horizon";
  return {
    theme,
    letter: c.Business.BrandMark || firstLetter(c.Name) || "A",
    font: isMarkFont(c.Business.BrandFont) ? c.Business.BrandFont : "",
    color: c.Business.Accent || themes[theme].color,
    variation: c.Business.ArtVariation || 0,
  };
}
async function fonts() {
  const sheet = document.querySelector<HTMLLinkElement>(
    'link[href="/assets/franchise/typography.css?v=117"]',
  );
  if (sheet && !sheet.sheet)
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        sheet.removeEventListener("load", finish);
        sheet.removeEventListener("error", finish);
        resolve();
      };
      const timer = setTimeout(finish, 6000);
      sheet.addEventListener("load", finish);
      sheet.addEventListener("error", finish);
    });
  const [available, text] = await Promise.all([
    loadMarkFonts(),
    document.fonts.load("500 15px Onest", "H Я"),
  ]);
  if (!text.length)
    throw Error("Шрифты оформления не загрузились. Повторите попытку.");
  return available;
}
function surface(c: Config, d: ArtDraft, bg: HTMLCanvasElement, key: string) {
  const size =
    ({ avatar: 1080, icon: 512, logo: 1024 } as Record<string, number>)[key] ||
    0;
  const el = canvas(size || 1920, size || 1080);
  renderAsset(el, key, style(c), bg, d.custom);
  return el;
}
async function file(
  c: Config,
  d: ArtDraft,
  bg: HTMLCanvasElement,
  key: string,
) {
  const el = surface(c, d, bg, key);
  try {
    return await (key === "icon"
      ? icoFile(el)
      : blobOf(el, key === "logo" ? "image/png" : "image/jpeg"));
  } finally {
    el.width = 1;
  }
}
export async function materializeArt(
  config: Config,
  d: ArtDraft,
  upload: (f: Blob) => Promise<string>,
): Promise<Config> {
  if (!d.changed) return config;
  const targets = Object.entries(d.selected).filter(([, v]) => v);
  const Screens = { ...config.Screens };
  for (const k of Object.keys(defaults)) {
    if (!d.selected[k] && Screens[k]?.ArtScene)
      Screens[k] = { ...Screens[k], ArtScene: undefined };
  }
  const { theme, font, variation } = style(config);
  const available = await fonts();
  if (!d.custom && !available.includes(font))
    throw Error("Шрифт значка не загрузился. Повторите попытку.");
  const bg = landscape(themes[theme], variation);
  const cache = new Map<string, string>();
  try {
    for (const [k, scene] of targets) {
      if (!cache.has(scene))
        cache.set(scene, await upload(await file(config, d, bg, scene)));
      const Image = cache.get(scene)!,
        prev = Screens[k];
      Screens[k] = {
        ...(prev || { Text: "", Buttons: [] }),
        Image,
        ArtScene: scene,
        ImageVersion:
          prev?.Image === Image ? prev.ImageVersion : String(Date.now()),
      };
    }
    const Logo = d.avatar
      ? await upload(await file(config, d, bg, "avatar"))
      : config.Logo;
    const Favicon = await upload(await file(config, d, bg, "icon"));
    return {
      ...config,
      Screens,
      Logo,
      Favicon,
      BotAvatar: d.avatar ? Logo : undefined,
    };
  } finally {
    bg.width = 1;
  }
}
type Props = {
  config: Config;
  ready: boolean;
  draft: ArtDraft;
  change: (config: Partial<Config>, draft: ArtDraft) => void;
  onWork: (v: boolean) => void;
};
export function Artwork({ config, ready, draft, change, onWork }: Props) {
  const tx = useText();
  const lock = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [unavailable, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [available, setAvailable] = useState<MarkFont[]>([]);
  const { theme, letter, font, color, variation } = style(config);
  const { selected, custom, avatar } = draft;
  const [message, tell] = useState(""),
    [working, work] = useState(false),
    [rendered, drawn] = useState(false);
  const [caption, title] = useState(""),
    [preview, display] = useState(""),
    [loaded, redraw] = useState(0);
  const root = useRef<HTMLDivElement>(null),
    art = useRef<HTMLCanvasElement | null>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const [initial, edit] = useState(letter);
  useEffect(() => edit(letter), [letter]);
  const [hex, setHex] = useState(color);
  useEffect(() => setHex(color), [color]);
  const count = Object.values(selected).filter(Boolean).length;
  function patch(
    b: Partial<Config["Business"]>,
    p: Partial<ArtDraft> = {},
    name?: string,
  ) {
    if (!mounted.current) return;
    tell("");
    change(
      {
        Business: { ...config.Business, ...b },
        ...(name !== undefined ? { Name: name } : {}),
      },
      { ...draft, ...p, changed: ready },
    );
  }
  useEffect(() => {
    drawn(false);
    fail(false);
    let disposed = false;
    const frame = requestAnimationFrame(async () => {
      try {
        const loadedFonts = await fonts();
        if (disposed) return;
        const bg = landscape(themes[theme], variation);
        setAvailable(loadedFonts);
        art.current = bg;
        redraw((n) => n + 1);
      } catch {
        if (!disposed) fail(true);
      }
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      if (art.current) art.current.width = 1;
      art.current = null;
    };
  }, [theme, variation, attempt]);
  useEffect(() => {
    const bg = art.current;
    if (!bg) return;
    root.current
      ?.querySelectorAll<HTMLCanvasElement>("canvas[data-font]")
      .forEach((el) => {
        const id = el.dataset.font;
        if (isMarkFont(id) && available.includes(id))
          renderAsset(el, "logo", { letter, color, font: id }, bg);
      });
    const missing = !custom && !available.includes(font);
    root.current
      ?.querySelectorAll<HTMLCanvasElement>("canvas[data-art]")
      .forEach((el) => {
        if (missing) el.getContext("2d")?.clearRect(0, 0, el.width, el.height);
        else
          renderAsset(el, el.dataset.art!, { letter, color, font }, bg, custom);
      });
    fail(missing);
    drawn(!missing);
  }, [loaded, available, custom, letter, color, font]);
  useEffect(() => {
    const cards = Array.from(
      root.current?.querySelectorAll<HTMLCanvasElement>("canvas[data-theme]") ||
        [],
    );
    let id = 0;
    function draw() {
      const el = cards.shift();
      if (!el) return;
      const bg = landscape(themes[el.dataset.theme!], 0);
      el.getContext("2d")?.drawImage(bg, 0, 0, el.width, el.height);
      bg.width = 1;
      id = requestAnimationFrame(draw);
    }
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, []);
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    tell("");
    work(true);
    onWork(true);
    try {
      await fn();
    } catch (err) {
      if (mounted.current)
        tell(
          err instanceof AssetError
            ? err.message
            : tx(
                "Не удалось обработать файл. Проверьте формат и размер.",
                "Could not process this file. Check its format and size.",
              ),
        );
    } finally {
      lock.current = false;
      if (mounted.current) {
        work(false);
        onWork(false);
      }
    }
  }
  function background() {
    if (!art.current)
      throw new AssetError(
        tx(
          "Дождитесь загрузки предпросмотра.",
          "Wait for the preview to load.",
        ),
      );
    return art.current;
  }
  function output(k: string) {
    return file(config, draft, background(), k);
  }
  function styleFile() {
    return new Blob(
      [
        JSON.stringify({
          format: "axottle-style-1",
          brand: config.Name.slice(0, 48),
          theme,
          letter,
          font,
          color,
          variation,
          logo: custom?.toDataURL() || "",
        }),
      ],
      { type: "application/json" },
    );
  }
  async function download() {
    const data: [string, Blob][] = [];
    for (const [k, name] of [
      ["icon", "favicon.ico"],
      ["avatar", "avatar.jpeg"],
      ["logo", "logo.png"],
      ...scenes.map(([id]) => [id, "images/" + id + ".jpeg"]),
    ])
      data.push([name, await output(k)]);
    data.push(["style.json", styleFile()]);
    save("bot-design.zip", await zip(data));
  }
  async function restore(f: File) {
    if (f.size > 8000000)
      throw new AssetError(
        tx("Файл стиля больше 8 МБ.", "Style file exceeds 8 MB."),
      );
    let v: Record<string, unknown>;
    try {
      v = JSON.parse(await f.text());
    } catch {
      throw new AssetError(
        tx(
          "Нужен файл style.json из комплекта оформления.",
          "Select style.json from the artwork package.",
        ),
      );
    }
    if (
      !v ||
      v.format !== "axottle-style-1" ||
      typeof v.theme !== "string" ||
      !Object.hasOwn(themes, v.theme) ||
      typeof v.letter !== "string" ||
      (v.font !== undefined && !isMarkFont(v.font)) ||
      !/^[\p{L}\p{N}]$/u.test(v.letter) ||
      typeof v.color !== "string" ||
      !/^#[0-9a-f]{6}$/i.test(v.color) ||
      typeof v.variation !== "number" ||
      !Number.isInteger(v.variation) ||
      v.variation < 0 ||
      v.variation >= 10000 ||
      typeof v.logo !== "string"
    )
      throw new AssetError(
        tx(
          "Нужен файл style.json из комплекта оформления.",
          "Select style.json from the artwork package.",
        ),
      );
    const custom = v.logo ? await readLogo(v.logo) : null;
    patch(
      {
        Theme: v.theme,
        Accent: v.color,
        ArtVariation: v.variation,
        BrandMark: v.letter,
        BrandFont: v.font ?? "",
      },
      { custom },
    );
    if (mounted.current)
      tell(
        tx(
          "Стиль загружен. Название франшизы не изменилось.",
          "Style imported. Your franchise name is unchanged.",
        ),
      );
  }
  function uploadInput(type: "png" | "json") {
    const text =
      type === "png"
        ? tx("Свой логотип · PNG", "Upload logo · PNG")
        : tx("Импорт стиля", "Import style");
    return (
      <label className={a.picker}>
        <Upload size={16} />
        {text}
        <input
          type="file"
          accept={type === "png" ? "image/png" : ".json"}
          aria-label={text}
          disabled={working}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            void run(async () => {
              if (type === "json") return restore(f);
              if (f.size > 8000000)
                throw new AssetError(
                  tx("Логотип больше 8 МБ.", "Logo exceeds 8 MB."),
                );
              patch({}, { custom: await readLogo(await asData(f)) });
            });
          }}
        />
      </label>
    );
  }
  function open(key: string, name: string) {
    if (!rendered || !art.current || lock.current) return;
    title(name);
    display(
      surface(config, draft, background(), key).toDataURL("image/jpeg", 0.92),
    );
    dialog.current?.showModal();
  }
  const link = (key: string, name: string, ext: string) => (
    <button
      type="button"
      className={a.link}
      disabled={!rendered || working}
      aria-label={tx("Скачать · ", "Download · ") + name}
      onClick={() => run(async () => save(key + "." + ext, await output(key)))}
    >
      {key === "avatar" ? tx("Скачать аватар", "Download avatar") : null}
      <Download size={16} />
    </button>
  );
  const tg = caption === "Telegram";
  return (
    <div
      ref={root}
      className={a.design}
      data-franchise-art=""
      aria-busy={working}
    >
      <div className={a.mast}>
        <div>
          <h2>{tx("Оформление бота", "Bot artwork")}</h2>
          <p>
            {tx("Тема", "Theme")} · {tx(themes[theme].name, themeNames[theme])}{" "}
            · {tx("Вариант", "Variation")} {variation + 1}
          </p>
        </div>
        <div className={s.row}>
          <Button
            variant="outline"
            leftIcon={<RefreshCw size={16} />}
            disabled={working}
            onClick={() => patch({ ArtVariation: (variation + 1) % 10000 })}
          >
            {tx("Другой пейзаж", "New landscape")}
          </Button>
          <Button
            variant="outline"
            leftIcon={<Download size={16} />}
            disabled={!rendered || working}
            onClick={() => run(download)}
          >
            {working
              ? tx("Готовим файлы…", "Preparing files…")
              : tx("Скачать комплект", "Download package")}
          </Button>
        </div>
      </div>
      {unavailable && (
        <div role="alert" className={a.alert}>
          <span>
            {tx(
              "Не удалось подготовить предпросмотр.",
              "Could not prepare the preview.",
            )}
          </span>
          <Button
            variant="outline"
            type="button"
            onClick={() => retry((n) => n + 1)}
          >
            {tx("Повторить", "Retry")}
          </Button>
        </div>
      )}
      {ready && count === 0 && (
        <div className={s.note}>
          <div className={s.spread}>
            <span>
              {tx(
                "Выберите экраны, на которых нужно обновить баннеры.",
                "Select which screens should get new banners.",
              )}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => patch({}, { selected: { ...defaults } })}
            >
              {tx("Выбрать все экраны", "Select all screens")}
            </Button>
          </div>
        </div>
      )}
      {message && (
        <div className={s.note} role="status">
          {message}
        </div>
      )}
      <div className={a.layout} inert={working}>
        <section className={s.card}>
          <div className={a.identity}>
            <canvas
              width="420"
              height="420"
              data-art="avatar"
              aria-label={tx("Аватар бота", "Bot avatar")}
            />
            <div>
              <h3>{config.Name || tx("Мой сервис", "My service")}</h3>
              <small>Telegram</small>
              {link("avatar", tx("Аватар", "Avatar"), "jpeg")}
            </div>
          </div>
          <div className={a.inputs}>
            <label>
              {tx("Название", "Name")}
              <Input
                value={config.Name}
                maxLength={48}
                onChange={(e) => patch({}, {}, e.target.value)}
              />
            </label>
            <label>
              {tx("Буква", "Initial")}
              <Input
                value={initial}
                disabled={!!custom}
                maxLength={2}
                onChange={(e) => {
                  const v = firstLetter(e.target.value);
                  edit(v);
                  if (v) patch({ BrandMark: v });
                }}
                onBlur={() => edit(letter)}
              />
            </label>
          </div>
          {!custom && (
            <div className={a.fontChoice}>
              <span>{tx("Шрифт значка", "Icon font")}</span>
              <div
                role="group"
                aria-label={tx("Шрифт значка", "Icon font")}
                className={a.fonts}
              >
                {markFonts.map(({ id, family }) => (
                  <button
                    key={id}
                    type="button"
                    data-mark-font={id}
                    aria-pressed={font === id}
                    disabled={!available.includes(id)}
                    onClick={() => patch({ BrandFont: id })}
                  >
                    <canvas data-font={id} width={96} height={96} aria-hidden />
                    {id ? family : tx("Классика", "Classic")}
                  </button>
                ))}
              </div>
            </div>
          )}
          {custom ? (
            <Button
              variant="outline"
              onClick={() => patch({}, { custom: null })}
            >
              {tx("Убрать логотип", "Remove logo")}
            </Button>
          ) : (
            uploadInput("png")
          )}
          <h3 className={a.divider}>
            {tx("Тема подписки", "Subscription theme")}
          </h3>
          <div className={a.variants}>
            {Object.entries(themes).map(([id, t]) => (
              <button
                type="button"
                key={id}
                aria-pressed={id === theme}
                onClick={() => patch({ Theme: id, Accent: t.color })}
              >
                <canvas data-theme={id} width={236} height={106} />
                <span>
                  <i style={{ background: t.color }} />
                  {tx(t.name, themeNames[id])}
                </span>
              </button>
            ))}
          </div>
          <div>
            <small>{tx("Цвет значка", "Icon color")}</small>
            <div className={a.color}>
              <input
                type="color"
                aria-label={tx("Цвет значка", "Icon color")}
                value={color}
                onChange={(e) => patch({ Accent: e.target.value })}
              />
              <input
                aria-label={tx("Код цвета", "Hex color code")}
                maxLength={7}
                value={hex}
                onBlur={() => setHex(color)}
                onChange={(e) => {
                  const v = e.target.value;
                  setHex(v);
                  if (/^#[0-9a-f]{6}$/i.test(v)) patch({ Accent: v });
                }}
              />
              <button
                type="button"
                aria-label={tx("Цвет темы", "Restore theme color")}
                onClick={() => patch({ Accent: themes[theme].color })}
              >
                <RotateCcw size={16} />
              </button>
            </div>
          </div>
          <label className={s.check}>
            <input
              type="checkbox"
              checked={avatar}
              disabled={!ready}
              onChange={(e) => patch({}, { avatar: e.target.checked })}
            />
            {tx(
              "Обновлять аватар в Telegram и в кабинете",
              "Update avatar in Telegram and the customer dashboard",
            )}
          </label>
          <div className={a.divider}>{uploadInput("json")}</div>
          <small>
            {ready
              ? tx(
                  "Значок сайта обновится после публикации. Новые баннеры появятся при следующем открытии меню.",
                  "The site icon updates on publication. Customers see the banners the next time they open the menu.",
                )
              : tx(
                  "Сейчас можно сохранить тему, цвет, букву и шрифт. Для загрузки изображений подтвердите привязку домена.",
                  "For now you can save the theme, color, initial and font. Verify the domain to upload images.",
                )}
          </small>
        </section>
        <div className={s.stack}>
          <section className={s.card}>
            <div className={s.spread}>
              <h3>{tx("Баннеры меню", "Menu banners")}</h3>
              <small>
                {scenes.length} {tx("изображений", "images")} · 1920 × 1080
              </small>
            </div>
            <div className={a.gallery}>
              {scenes.map(([key, name]) => (
                <div key={key}>
                  <button
                    type="button"
                    aria-label={
                      tx("Увеличить · ", "Enlarge · ") +
                      tx(name, sceneNames[key])
                    }
                    onClick={() => open(key, tx(name, sceneNames[key]))}
                    disabled={!rendered}
                  >
                    <canvas width={640} height={360} data-art={key} />
                  </button>
                  <div className={a.legend}>
                    {tx(name, sceneNames[key])}
                    {link(key, tx(name, sceneNames[key]), "jpeg")}
                  </div>
                </div>
              ))}
            </div>
            <div className={a.files}>
              <div>
                <canvas data-art="logo" width={128} height={128} />
                <div>
                  {tx("Логотип сайта", "Site logo")}
                  <small>PNG · {tx("прозрачный фон", "transparent")}</small>
                </div>
                {link("logo", tx("Логотип", "Logo"), "png")}
              </div>
              <div>
                <canvas data-art="icon" width={128} height={128} />
                <div>
                  {tx("Значок вкладки", "Site icon")}
                  <small>ICO · 16, 32, 48, 256 px</small>
                </div>
                {link("icon", tx("Значок", "Icon"), "ico")}
              </div>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Eye size={16} />}
                disabled={!rendered}
                onClick={() => open(selected.active || "start", "Telegram")}
              >
                {tx("В Telegram", "Preview in Telegram")}
              </Button>
            </div>
          </section>
          <section className={s.card}>
            <div className={s.spread}>
              <h3>{tx("Экраны бота", "Bot screens")}</h3>
              {ready && (
                <div className={s.row}>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => patch({}, { selected: { ...defaults } })}
                  >
                    {tx("Выбрать все", "Select all")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => patch({}, { selected: {} })}
                  >
                    {tx("Снять выбор", "Clear selection")}
                  </Button>
                </div>
              )}
            </div>
            {ready ? (
              <>
                <small>
                  {count
                    ? tx(
                        "Экраны с новым баннером",
                        "Screens with new banners",
                      ) +
                      " · " +
                      count +
                      " / " +
                      Object.keys(defaults).length
                    : tx(
                        "Текущие баннеры останутся без изменений.",
                        "Existing banners stay in place.",
                      )}
                  {" · "}
                  {tx(
                    "Тексты и кнопки сохранятся.",
                    "Text and buttons stay the same.",
                  )}
                </small>
                <div className={a.assign}>
                  {Object.keys(defaults).map((k) => (
                    <label key={k}>
                      {tx(screenNames[k], screenLabels[k])}
                      <Select
                        value={selected[k] || ""}
                        options={[
                          {
                            value: "",
                            label: tx("Оставить как есть", "Keep current"),
                          },
                          ...scenes.map(([value, label]) => ({
                            value,
                            label: tx(label, sceneNames[value]),
                          })),
                        ]}
                        onChange={(v) =>
                          patch({}, { selected: { ...selected, [k]: v } })
                        }
                      />
                    </label>
                  ))}
                </div>
              </>
            ) : (
              <small>
                {tx(
                  "Для выбора баннеров сохраните домен франшизы и подтвердите привязку.",
                  "Save and verify your domain before assigning banners.",
                )}
              </small>
            )}
          </section>
        </div>
      </div>
      <dialog
        ref={dialog}
        aria-label={caption}
        className={a.preview}
        onClose={() => display("")}
      >
        <div className={s.spread}>
          <h3>{caption}</h3>
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            aria-label={tx("Закрыть", "Close")}
          >
            <X size={20} />
          </button>
        </div>
        {preview &&
          (tg ? (
            <div className={a.telegram}>
              <strong>{config.Name}</strong>
              <img alt="" src={preview} />
              <p>
                {config.Screens.active?.Text ||
                  tx("Подписка активна", "Subscription active")}
              </p>
              {config.Screens.active?.Buttons?.map((b, i) => (
                <div key={i}>{b.Label}</div>
              ))}
            </div>
          ) : (
            <img src={preview} alt={caption} />
          ))}
      </dialog>
    </div>
  );
}
