"use client";
import { SectionIntro } from "@/components/new/section-intro";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/new/button";
import { FleetPanel } from "./fleet";
import { usePresentation } from "@/lib/presentation";
import { useSession, useText } from "@/lib/state";

export default function Enrollment() {
  const { can, project } = useSession();
  const t = useText();
  const enabled =
    usePresentation().workspace_tools === "enabled" &&
    !!project &&
    can("nodes.view") &&
    can("nodes.operate");
  return (
    <div className="grid min-w-0 gap-4">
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
            : t(
                "Установка недоступна для этого проекта.",
                "Installation is unavailable for this project.",
              )
        }
        actions={
          project &&
          can("nodes.view") && (
            <Button
              type="button"
              variant="outline"
              leftIcon={<ArrowRight size={16} aria-hidden />}
              onClick={() => location.assign("/new/nodes")}
            >
              {t("Перейти к нодам", "Go to nodes")}
            </Button>
          )
        }
      />
      {enabled && <FleetPanel inline />}
    </div>
  );
}
