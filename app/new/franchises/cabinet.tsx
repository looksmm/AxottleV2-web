"use client";

import { useRef, useState } from "react";
import {
  ArrowUpRight,
  Layers,
  Smartphone,
  Trash2,
  Upload,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/new/button";
import { Input } from "@/components/new/input";
import { useText } from "@/lib/state";
import { Field } from "./business";
import {
  type Cabinet,
  type Config,
  money,
  preset,
  type Defaults,
  type Catalog,
  type Plan,
} from "./model";
import s from "./commerce.module.css";

type Props = {
  defaults: Defaults;
  config: Config;
  update: (patch: Partial<Config>) => void;
};
export function CatalogPreset({ config, update, defaults }: Props) {
  const t = useText();
  const [show, set] = useState(false);
  const next = preset(defaults, config);
  const cash = (v: number) => money(v, "RUB", t("ru-RU", "en-GB"));
  const table = (plans: Plan[], trial?: Plan | null) => (
    <div className={s.estimate}>
      {trial && (
        <div>
          {t("Пробный", "Trial")} · {trial.Days} {t("дн.", "days")}
          <b>
            {trial.Devices} {t("устр.", "devices")}
          </b>
        </div>
      )}
      {plans.map((p, i) => (
        <div key={i}>
          <span>
            {p.Name || "#" + (i + 1)} · {p.Days} {t("дн.", "days")}
          </span>
          <b>{cash(p.Kopecks || 0)}</b>
        </div>
      ))}
      {!trial && !plans.length && (
        <p>{t("Тарифов пока нет.", "No plans yet.")}</p>
      )}
    </div>
  );
  return (
    <section className={s.panel}>
      <div className={s.line}>
        <h2 className={s.heading}>
          <Layers size={19} aria-hidden />
          {t("Шаблон тарифов", "Plan template")}
        </h2>
        <small>
          {t("Тарифы", "Plans")} · {next.Plans.length} · {t("Пакеты", "Packs")}{" "}
          · {next.Cabinet.Packs?.length || 0}
        </small>
      </div>
      <Button
        type="button"
        variant="outline"
        aria-expanded={show}
        onClick={() => set(!show)}
      >
        {show
          ? t("Скрыть сравнение", "Hide comparison")
          : t("Сравнить с шаблоном", "Compare with template")}
      </Button>
      {show && (
        <>
          <h3>{t("В черновике", "Current draft")}</h3>
          {table(config.Plans, config.Trial)}
          <h3>{t("После замены", "After replacement")}</h3>
          {table(next.Plans, next.Trial)}
          <div className={s.section}>
            <strong>{t("Пакеты трафика", "Traffic packs")}</strong>
            <small>
              {next.Cabinet.Packs?.map(
                (p) => p.GB + " " + t("ГБ", "GB") + " · " + cash(p.Kopecks),
              ).join(" / ") || "—"}
            </small>
            <small>
              {t("Место", "Device slot")} · {cash(next.Cabinet.SeatPrice)} ·{" "}
              {t("Максимум", "Maximum")} {next.Cabinet.MaxDevices}
            </small>
          </div>
          <div className={s.confirm}>
            <p>
              {t(
                "Заменятся все тарифы, включая пробный, пакеты и места. Сквады будут взяты из первого тарифа. Перед публикацией проверьте доступ и доли.",
                "This replaces all plans, including the trial, packs and device slots. The first plan supplies the squads. Check access and shares before publishing.",
              )}
            </p>
            <Button
              type="button"
              onClick={() => {
                update(next);
                set(false);
              }}
            >
              {t("Заменить в черновике", "Replace in draft")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
const methods = [
  ["cardlink", "Cardlink"],
  ["rollypay", "RollyPay"],
  ["cryptobot", "CryptoBot"],
];
export function CabinetSettings({
  config,
  update,
  defaults,
  catalog,
}: Props & { catalog: Catalog }) {
  const t = useText();
  const value = config.Cabinet || { ...defaults.Cabinet, Enabled: false };
  const [editingDisabled, expand] = useState(false);
  const edit = (v: Partial<Cabinet>) => {
    expand(!value.Enabled && v.Enabled === undefined);
    update({ Cabinet: { ...value, ...v } });
  };
  const picked = value.TrafficSquads ?? [];
  const packs = value.Packs || [];
  const minPrice = Math.max(1, config.Business.Floor) / 100;
  const main = new Set(
    [...config.Plans, ...(config.Trial ? [config.Trial] : [])].flatMap(
      (p) => p.Squads,
    ),
  );
  const minDevices =
    value.Enabled && value.MaxDevices
      ? Math.max(1, ...config.Plans.map((p) => p.Devices))
      : value.SeatPrice
        ? 1
        : 0;
  // Core checks saved pricing and traffic choices even when the dashboard is off.
  const duplicate = (i: number) =>
    packs.some((p, j) => i !== j && p.GB === packs[i].GB);
  const conflict = (id: string) => picked.includes(id) && main.has(id);
  const needsFix =
    !!config.Cabinet &&
    (value.SeatPrice < 0 ||
      value.SeatPrice > 1000000 ||
      (value.SeatPrice > 0 && value.SeatPrice < config.Business.Floor) ||
      value.MaxDevices < minDevices ||
      value.MaxDevices > 100 ||
      picked.some(conflict) ||
      packs.some(
        (p, i) =>
          p.GB < 1 ||
          p.GB > 100000 ||
          duplicate(i) ||
          p.Kopecks < Math.max(1, config.Business.Floor) ||
          p.Kopecks > 100000000,
      ));
  return (
    <section data-customer-cabinet="" className={s.panel}>
      <div className={s.line}>
        <h2 className={s.heading}>
          <UserRound size={19} aria-hidden />
          {t("Моя подписка", "My subscription")}
        </h2>
        {value.Enabled &&
          config.Domain &&
          /^[a-z0-9.-]+$/.test(config.Domain) && (
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={"https://" + config.Domain + "/"}
              className={s.link}
            >
              {config.Domain}
              <ArrowUpRight size={16} aria-hidden />
            </a>
          )}
      </div>
      <label className={s.check}>
        <input
          type="checkbox"
          checked={value.Enabled}
          onChange={(e) => edit({ Enabled: e.target.checked })}
        />
        {t("Единый кабинет на сайте", "Customer dashboard on the website")}
      </label>
      {!value.Enabled && needsFix && (
        <div role="alert" className={s.alert}>
          {t(
            "Кабинет выключен. Исправьте отмеченные настройки или удалите лишний пакет перед сохранением.",
            "The dashboard is off. Correct the marked settings or remove the extra pack before saving.",
          )}
        </div>
      )}
      {!value.Enabled && editingDisabled && !needsFix && (
        <Button type="button" variant="outline" onClick={() => expand(false)}>
          {t("Свернуть настройки", "Collapse settings")}
        </Button>
      )}
      {(value.Enabled || needsFix || editingDisabled) && (
        <>
          {value.Enabled && (
            <p>
              {t(
                "На сайте доступны оплата, история и устройства. Удалять устройства и менять ссылку можно в личном чате с ботом.",
                "Payments, history and devices are available on the website. Remove devices or change the link in a private bot chat.",
              )}
            </p>
          )}
          <div className={s.section}>
            <h3 className={s.heading}>
              <Smartphone size={17} aria-hidden />
              {t("Устройства", "Devices")}
            </h3>
            <div className={s.grid}>
              <Field
                label={t("Цена места, ₽", "Price per slot, ₽")}
                value={value.SeatPrice}
                scale={100}
                max={10000}
                min={value.SeatPrice ? minPrice : 0}
                issue={
                  value.SeatPrice && minPrice > 10000
                    ? t(
                        "Минимальная цена выше 10 000 ₽. Снизьте минимум или укажите 0, чтобы отключить продажу мест.",
                        "The minimum price exceeds ₽10,000. Lower the minimum or set the slot price to 0.",
                      )
                    : undefined
                }
                onChange={(SeatPrice) => edit({ SeatPrice })}
              />
              <Field
                label={t("Максимум на ключ", "Limit per key")}
                value={value.MaxDevices}
                min={minDevices}
                max={100}
                onChange={(MaxDevices) => edit({ MaxDevices })}
              />
            </div>
            <small>
              {t(
                "Место добавляется каждому активному ключу. Нулевая цена отключает продажу мест.",
                "A slot is added to each active key. Set the price to zero to disable purchases.",
              )}
            </small>
          </div>
          <div className={s.section}>
            <h3>{t("Второй ключ", "Second key")}</h3>
            <label>
              {t("Название", "Name")}
              <Input
                value={value.ExtraName || ""}
                maxLength={40}
                placeholder={t("Белые списки", "Allow lists")}
                onChange={(e) => edit({ ExtraName: e.target.value })}
              />
            </label>
            <small>
              {t(
                "При первой покупке пакета ключ создаётся на оставшийся срок основной подписки.",
                "The first pack purchase creates a key for the remaining subscription period.",
              )}
            </small>
            {picked.some(conflict) && (
              <p className={s.invalid}>
                {t(
                  "Уберите сквады основного ключа из сквадов первого пакета.",
                  "Remove main key squads from the first traffic pack.",
                )}
              </p>
            )}
            <details>
              <summary>
                {t("Сквады первого пакета", "First pack squads")} ·{" "}
                {picked.length || t("Авто", "Auto")}
              </summary>
              <div className={s.section}>
                <small>
                  {t(
                    "Автовыбор использует общие дополнительные сквады платных тарифов.",
                    "Automatic selection uses extra squads shared by the paid plans.",
                  )}
                </small>
                {[
                  ...new Set([
                    ...(catalog.Internal || []).map((g) => g.uuid),
                    ...picked,
                  ]),
                ].map((id) => (
                  <label key={id} className={s.check}>
                    <input
                      type="checkbox"
                      checked={picked.includes(id)}
                      aria-invalid={conflict(id) || undefined}
                      disabled={
                        !picked.includes(id) &&
                        (picked.length >= 48 || main.has(id))
                      }
                      onChange={(e) =>
                        edit({
                          TrafficSquads: e.target.checked
                            ? [...picked, id]
                            : picked.filter((x) => x !== id),
                        })
                      }
                    />
                    {catalog.Internal?.find((g) => g.uuid === id)?.name || id}
                  </label>
                ))}
              </div>
            </details>
          </div>
          <div className={s.section}>
            <h3>
              {t("Пакеты трафика", "Traffic packs")} · {packs.length} / 24
            </h3>
            {packs.map((pack, i) => {
              const change = (x: Partial<typeof pack>) =>
                edit({
                  Packs: packs.map((v, j) => (i === j ? { ...v, ...x } : v)),
                });
              return (
                <div key={i} className={s.subpanel}>
                  <div className={s.grid}>
                    <Field
                      label={t("ГБ", "GB")}
                      issue={
                        duplicate(i)
                          ? t(
                              "Такой объём уже есть.",
                              "A pack with this size already exists.",
                            )
                          : undefined
                      }
                      value={pack.GB}
                      min={1}
                      max={100000}
                      onChange={(GB) => change({ GB })}
                    />
                    <Field
                      label={t("Цена, ₽", "Price, ₽")}
                      scale={100}
                      value={pack.Kopecks}
                      min={minPrice}
                      max={1000000}
                      onChange={(Kopecks) => change({ Kopecks })}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    leftIcon={<Trash2 size={16} />}
                    onClick={() =>
                      edit({ Packs: packs.filter((_, j) => i !== j) })
                    }
                  >
                    {t("Удалить пакет", "Remove pack")}
                  </Button>
                </div>
              );
            })}
            <Button
              type="button"
              variant="outline"
              disabled={packs.length >= 24}
              onClick={() => edit({ Packs: [...packs, { GB: 0, Kopecks: 0 }] })}
            >
              {t("Добавить пакет", "Add pack")}
            </Button>
            <label className={s.check}>
              <input
                type="checkbox"
                checked={value.DiscountExtras}
                onChange={(e) => edit({ DiscountExtras: e.target.checked })}
              />
              {t(
                "Скидки на места и пакеты трафика",
                "Discounts on slots and traffic packs",
              )}
            </label>
          </div>
          <div className={s.section}>
            <h3>{t("Доступные кассы", "Payment providers")}</h3>
            <p>
              {t(
                "Показываются только подключённые кассы. Снимите все отметки, чтобы отключить вид покупки.",
                "Only connected providers are shown. Clear all providers to disable a purchase type.",
              )}
            </p>
            {[
              ["subscription", t("Тариф и продление", "Plans and renewals")],
              ["devices", t("Дополнительные места", "Extra slots")],
              ["traffic", t("Дополнительный трафик", "Extra traffic")],
            ].map(([key, title]) => {
              const selected = value.Methods?.[key] ?? methods.map((m) => m[0]);
              return (
                <div key={key} className={s.subpanel} data-method={key}>
                  <strong>{title}</strong>
                  <div className={s.actions}>
                    {methods.map(([id, label]) => (
                      <label key={id} className={s.check}>
                        <input
                          type="checkbox"
                          checked={selected.includes(id)}
                          onChange={(e) =>
                            edit({
                              Methods: {
                                ...value.Methods,
                                [key]: e.target.checked
                                  ? [...selected, id]
                                  : selected.filter((m) => m !== id),
                              },
                            })
                          }
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                  {!selected.length && (
                    <small>
                      {t("Покупка отключена", "Purchases disabled")}
                    </small>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

export function ArtTools({
  upload,
}: {
  upload?: (file: File) => Promise<void>;
}) {
  const t = useText();
  const [result, set] = useState<"busy" | "saved" | "bad" | "failed">();
  const running = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  if (!upload) return null;
  return (
    <div className={s.stack}>
      <Button
        type="button"
        variant="outline"
        leftIcon={<Upload size={16} aria-hidden />}
        disabled={result === "busy"}
        onClick={() => picker.current?.click()}
      >
        {t("Загрузить баннер", "Upload banner")}
      </Button>
      <input
        ref={picker}
        hidden
        aria-label={t(
          "Баннер экрана · JPEG до 2 МБ",
          "Screen banner · JPEG up to 2 MB",
        )}
        type="file"
        accept="image/jpeg"
        disabled={result === "busy"}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file || running.current) return;
          if (
            file.type !== "image/jpeg" ||
            !file.size ||
            file.size > 2 * 1024 * 1024
          ) {
            set("bad");
            return;
          }
          running.current = true;
          set("busy");
          try {
            await upload(file);
            set("saved");
          } catch {
            set("failed");
          } finally {
            running.current = false;
          }
        }}
      />
      {!result && (
        <small>
          {t("Баннер экрана · JPEG до 2 МБ", "Screen banner · JPEG up to 2 MB")}
        </small>
      )}
      {result && (
        <small
          role={result === "failed" || result === "bad" ? "alert" : "status"}
        >
          {result === "bad"
            ? t("Выберите JPEG до 2 МБ.", "Choose a JPEG up to 2 MB.")
            : result === "busy"
              ? t("Загружаем…", "Uploading…")
              : result === "saved"
                ? t(
                    "Баннер в черновике. Сохраните изменения.",
                    "Banner added to the draft. Save your changes.",
                  )
                : t(
                    "Проверьте размер JPEG, домен и версию франшизы.",
                    "Check the JPEG size, domain and franchise version.",
                  )}
        </small>
      )}
    </div>
  );
}
