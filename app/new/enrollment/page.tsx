"use client";
import { SectionIntro } from "@/components/new/section-intro";
import { FleetPanel } from "@/components/new/workspace/embedded";
import { usePresentation } from "@/lib/presentation";
import { useSession, useText } from "@/lib/state";

export default function Enrollment() {
  const { can, project } = useSession();
  const t = useText();
  const enabled = usePresentation().workspace_tools === "enabled" && can("nodes.operate");
  return (
    <SectionIntro
      art="server"
      title={t("Подключение серверов", "Server enrollment")}
      context={project?.name}
      description={
        enabled
          ? t(
              "Подготовьте cloud-init для установки агентов на новые серверы.",
              "Prepare cloud-init to install agents on new servers.",
            )
          : t("Установка недоступна для этого проекта.", "Installation is unavailable for this project.")
      }
      actions={enabled && <FleetPanel />}
    />
  );
}
