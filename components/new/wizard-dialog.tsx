"use client";

import { uiAsset } from "@/lib/ui-assets";
import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n";
import { Dialog } from "./dialog";
import s from "./operations/provision.module.css";

export type WizardStep<ID extends string = string> = {
  id: ID;
  label: string;
  heading: string;
  hint: string;
};

/** Canonical creation/settings wizard. Domain validation and submission stay
 * with the caller; the shell only permits navigation to completed steps. */
export function WizardDialog<ID extends string>({
  open = true,
  title,
  steps,
  step,
  onStep,
  onClose,
  children,
  footer,
  mascot = uiAsset("/mascots/axolotl-components.png"),
  busy = false,
  size = "xl",
  firstEditableStep = 0,
  workspace = false,
}: {
  open?: boolean;
  title: string;
  steps: readonly WizardStep<ID>[];
  step: ID;
  onStep: (step: ID) => void;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  mascot?: string;
  busy?: boolean;
  size?: "xl" | "dashboard" | "canvas";
  /** A wide review canvas uses the full row below the mascot and step heading. */
  workspace?: boolean;
  firstEditableStep?: number;
}) {
  const { lang } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const index = steps.findIndex((s) => s.id === step);
  const current = steps[index];
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      if (root.current?.parentElement) root.current.parentElement.scrollTop = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [open, step]);

  return (
    <Dialog
      open={open}
      size={size}
      title={title}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={footer}
    >
      <div
        data-axo-wizard=""
        ref={root}
        className={s.step}
        aria-busy={busy}
        data-step={step}
        data-workspace={workspace}
      >
        <div className={s.steps}>
          <div>
            <nav aria-label={lang === "ru" ? "Шаги настройки" : "Setup steps"}>
              {steps.map((v, n) => (
                <button
                  type="button"
                  key={v.id}
                  disabled={busy || n >= index || n < firstEditableStep}
                  aria-current={v.id === step ? "step" : undefined}
                  aria-label={String(n + 1) + ". " + v.label}
                  title={v.label}
                  data-complete={n <= index}
                  onClick={() => onStep(v.id)}
                >
                  <span />
                </button>
              ))}
            </nav>
            <small>
              {lang === "ru"
                ? "Шаг " + (index + 1) + " из " + steps.length
                : "Step " + (index + 1) + " of " + steps.length}
            </small>
            <h2 tabIndex={-1} ref={heading}>
              {current?.heading}
            </h2>
            <p>{current?.hint}</p>
          </div>
          <img
            alt=""
            aria-hidden
            src={mascot}
            width={90}
            height={90}
            draggable={false}
          />
        </div>
        {children}
      </div>
    </Dialog>
  );
}

export type WizardSummaryRow = {
  id: string;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
};

/** Shared read-only rows for known data and the final review. */
export function WizardSummary({ rows }: { rows: readonly WizardSummaryRow[] }) {
  return (
    <dl className="grid min-w-0 grid-cols-1 gap-x-5 gap-y-1 rounded-2xl bg-[var(--axo-surface-2)] p-4 text-[13px] sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-y-4 sm:p-5">
      {rows.map((row) => (
        <Fragment key={row.id}>
          <dt className="min-w-0 break-words text-[var(--axo-text-muted)]">
            {row.label}
          </dt>
          <dd className="mb-3 min-w-0 break-words font-medium sm:mb-0">
            <span className="block">{row.value}</span>
            {row.hint && (
              <span className="mt-1 block text-xs font-normal text-[var(--axo-text-muted)]">
                {row.hint}
              </span>
            )}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
