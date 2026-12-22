import { Globe, LockKeyhole } from "lucide-react";
import { useText } from "@/lib/state";
import type { Config } from "./model";
import d from "./delivery.module.css";

export function DeliveryPreview({
  config,
  domain,
  verified,
}: {
  config: Config;
  domain: string;
  verified: boolean;
}) {
  const t = useText();
  const Icon = verified ? LockKeyhole : Globe;
  const brand = config.Business;
  return (
    <div
      className={d.portrait}
      data-delivery-preview={brand.Theme || "default"}
    >
      <div className={d.address}>
        <Icon size={13} aria-hidden />
        <span>{domain || t("Домен не выбран", "No domain selected")}</span>
      </div>
      <div className={d.screen}>
        <div className={d.scenery}>
          <svg
            viewBox="0 0 300 135"
            preserveAspectRatio="xMaxYMax slice"
            aria-hidden
          >
            <circle cx="238" cy="51" r="23" fill="#c8f7df" />
            <path
              d="M0 128 97 60 136 89 203 44 260 85 300 55V135H0Z"
              fill="#64c8bc"
              opacity=".58"
            />
            <path d="m174 64 29-20 26 19-16-5-8 7-6-9Z" fill="#dafffa" />
            <path d="m0 90 76 18 58-19 63 18 77-41 26 8v61H0Z" fill="#126967" />
            <path
              d="m0 118 68-14 40 14 47-5 36 6 109-25v41H0Z"
              fill="#0b454a"
            />
          </svg>
          <strong>{config.Name || t("Новая франшиза", "New franchise")}</strong>
          <span>{brand.PageTitle || t("Моя подписка", "My subscription")}</span>
        </div>
        <div className={d.sample}>
          <div>
            <b>{t("Подписка", "Subscription")}</b>
            <span className={d.active}>{t("Активна", "Active")}</span>
          </div>
          <div>
            <span>{t("До продления", "Renews in")}</span>
            <b>{t("26 дней", "26 days")}</b>
          </div>
        </div>
      </div>
      <span>{t("Предпросмотр", "Preview")} · RW-Subpage</span>
    </div>
  );
}
