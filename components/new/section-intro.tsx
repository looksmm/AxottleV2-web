"use client";
import type { ReactNode } from "react";
import { SectionArt, type Motif } from "./section-art";
import s from "./section-intro.module.css";

type Intro = {
  art: Motif;
  title: ReactNode;
  description?: ReactNode;
  context?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  compact?: boolean;
  nested?: boolean;
  className?: string;
};

export function SectionIntro({
  art,
  title,
  description,
  context,
  actions,
  footer,
  compact,
  nested,
  className,
}: Intro) {
  const Heading = nested ? "h2" : "h1";
  return (
    <section
      className={[s.root, className].filter(Boolean).join(" ")}
      data-section-art={art}
      data-compact={compact || undefined}
    >
      <div className={s.top}>
        <div className={s.copy}>
          {context && <div className={s.context}>{context}</div>}
          <Heading className={s.title}>{title}</Heading>
          {description && <div className={s.description}>{description}</div>}
        </div>
        {actions && <div className={s.actions}>{actions}</div>}
        <div className={s.art} aria-hidden="true">
          <SectionArt type={art} />
        </div>
      </div>
      {footer && <div className={s.footer}>{footer}</div>}
    </section>
  );
}

export function Facts({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className={s.facts}>
      {items.map(([label, value], i) => (
        <div key={i}>
          <dt>{label}</dt>
          <dd>{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
