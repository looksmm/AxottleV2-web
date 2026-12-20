"use client";

import { SectionIntro } from "@/components/new/section-intro";
import { PanelEditor } from "@/components/new/editor-host";
import Script from "next/script";
import { useSession, useText } from "@/lib/state";

export default function SubscriptionPage() {
  const { project, can } = useSession();
  const t = useText();
  if (!can("subscription_page.view")) return <p>{t("Нет доступа к странице подписок", "Subscription page access denied")}</p>;
  if (!project) return <p>{t("Выберите проект", "Choose a project")}</p>;
  return (
    <>
      <Script src="/axottle-assets/subscription-page.js" />
      <SectionIntro compact art="screen" title={t("Страница подписок", "Subscription page")}
        description={t("Выдача подписок, приложения и оформление клиентской страницы.", "Subscription delivery, apps and customer page design.")} />
      <PanelEditor tag="axottle-subpage" project={project.id} key={project.id} />
    </>
  );
}
