'use client';
import { SectionIntro } from "@/components/new/section-intro";
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
// Match the node editor's order for the shared navigation and operation styles.
import { SectionNav, StatusLabel } from '../section-nav';
import { Defense } from './defense';
import { PanelTraffic } from './traffic';
import { Updates } from './updates';
import { Activity, Download, Bell, KeyRound, Radio, Settings2, ShieldCheck } from 'lucide-react';
import { Button } from '../button';
import { Card, CardHeader as Title } from '../card';
import { Input, FormField as Field } from '../input';
import { Select } from '../select';
import { Checkbox } from '../controls';
import { Dialog as Modal } from '../dialog';
import { PageHeader as Header } from '../feedback';
import { useSession, useText } from '@/lib/state';
import { useI18n } from '@/lib/i18n';
import { request } from '@/lib/api';
import { HealthForm } from './health.cjs';
import { AbuseForm } from './abuse.cjs';
import { TelegramForm } from './telegram.cjs';
import { ProbeSettings } from './probes.cjs';
import { SecurityCenter } from './security.cjs';
import { Availability } from './availability.cjs';
import { AvailabilityScope } from './availability-scope';
import { NotificationMutes } from './notification-mutes';
import { operationsAccess, settingsTab } from './access.cjs';

export function useProjectAPI(project) {
  const current = useSession().project?.id;
  // Each API instance owns its scope. A callback held by a previous
  // project must never borrow a later controller, even on a return to it.
  const life = useMemo(() => ({ ctrl: new AbortController() }), [project, current]);
  React.useLayoutEffect(() => {
    if (life.ctrl.signal.aborted) life.ctrl = new AbortController();
    const ctrl = life.ctrl;
    return () => ctrl.abort();
  }, [life]);
  return useMemo(() => {
    const send = async (path, body, method, timeout) => {
      const scope = life.ctrl.signal;
      scope.throwIfAborted();
      let saved;
      try {
        saved = sessionStorage.getItem('axo.workspace');
      } catch {
        // The session and explicit request header remain project-scoped.
      }
      if (!project || current !== project || (saved && saved !== project))
        throw Error('Проект изменился');
      const signal = timeout && AbortSignal.timeout && AbortSignal.any
        ? AbortSignal.any([scope, AbortSignal.timeout(timeout)].filter(Boolean))
        : scope;
      return request(path.replace(/^\/api\/v1\//, ''), { method, body, project, signal });
    };
    return {
      get: (p, options) => send(p, undefined, 'GET', options?.timeout),
      post: (p, b, options) => send(p, b, 'POST', options?.timeout),
      patch: (p, b, options) => send(p, b, 'PATCH', options?.timeout),
      put: (p, b, options) => send(p, b, 'PUT', options?.timeout),
      delete: (p, b, options) => send(p, b, 'DELETE', options?.timeout),
    };
  }, [project, current, life]);
}
function SettingRow({ label, hint, children }) {
  return (
    <div className="hp-setting">
      <div>
        <strong>{label}</strong>
        <div className="hp-note">{hint}</div>
      </div>
      {children}
    </div>
  );
}
function Toggle({ label, checked, hint, onChange, disabled, inline }) {
  if (inline)
    return (
      <SettingRow label={label} hint={hint}>
        <button
          type="button"
          className="hp-switch"
          role="switch"
          aria-label={label}
          aria-checked={checked}
          disabled={disabled}
          onClick={() => onChange(!checked)}
        />
      </SettingRow>
    );

  return (
    <div className="flex items-start gap-2">
      <Checkbox aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />
      <div>
        <div>{label}</div>
        <small className="text-[var(--axo-text-muted)]">{hint}</small>
      </div>
    </div>
  );
}
function Interval({ label, hint, value, onChange, options, disabled, inline }) {
  const control = (
    <Select
      minMenuWidth={inline ? 150 : undefined}
      align={inline ? 'end' : 'start'}
      ariaLabel={label}
      value={String(value)}
      options={options.map((o) => ({ ...o, value: String(o.value) }))}
      onChange={onChange}
      disabled={disabled}
    />
  );
  return inline ? (
    <SettingRow label={label} hint={hint}>
      <div className="hp-interval">{control}</div>
    </SettingRow>
  ) : (
    <Field label={label} hint={hint}>
      {control}
    </Field>
  );
}
export function Tabs({ items, value, onChange, label }) {
  const active = React.useRef(null);
  useEffect(() => {
    const tab = active.current;
    const strip = tab?.closest('.sc-tabs');
    if (!strip) return;
    function reveal() {
      const bounds = strip.getBoundingClientRect();
      const selected = tab.getBoundingClientRect();
      if (selected.left < bounds.left || selected.right > bounds.right)
        strip.scrollLeft += selected.left - bounds.left - (bounds.width - selected.width) / 2;
    }
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    reveal();
    return () => observer.disconnect();
  }, [value]);
  function move(e) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const tabs = Array.from(e.currentTarget.querySelectorAll('[role=tab]:enabled'));
    const current = tabs.indexOf(e.target);
    if (current < 0) return;
    e.preventDefault();
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : (current + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    tabs[next].click();
  }
  return (
    <SectionNav role="tablist" aria-label={label} onKeyDown={move}>
      {items.map(({ value: key, icon: Icon, disabled, label, badge }) => (
        <button
          type="button"
          role="tab"
          aria-selected={value === key}
          ref={value === key ? active : null}
          tabIndex={value === key ? 0 : -1}
          key={key}
          disabled={disabled}
          onClick={() => onChange(key)}
        >
          {Icon && <Icon aria-hidden size={16} />}
          {label}{badge}
        </button>
      ))}
    </SectionNav>
  );
}
const Badge = ({ children }) => (
  <span className="text-xs px-2 py-1 bg-[var(--axo-surface-2)] rounded-full">{children}</span>
);
const ui = {
  SectionIntro,
  React,
  Button,
  Card,
  Title,
  Field,
  Input,
  Toggle,
  Interval,
  Modal,
  Tabs,
  Header,
  Badge,
  StatusLabel,
};
const definitions = {
  health: ['Health', HealthForm, 'health/settings'],
  abuse: ['Anti Abuse', AbuseForm, 'abuse/policy'],
  probes: ['Probe-провайдеры', ProbeSettings],
  telegram: ['Telegram', TelegramForm],
  security: ['Безопасность', SecurityCenter],
  monitoring: ['Доступность', Availability],
};
const settingsIcons = {
  general: Settings2,
  updates: Download,
  health: Activity,
  abuse: ShieldCheck,
  probes: Radio,
  telegram: Bell,
  auth: KeyRound,
};
export function Operations({ section = '', id = '', title, general, auth }) {
  const { project, can } = useSession();
  const t = useText();
  const [actions, setActions] = useState(null);
  const [tab, go] = useState(section || null);
  const root = React.useRef(null);
  const [leave, setLeave] = useState(null);
  useEffect(() => setLeave(null), [project?.id, tab]);
  useEffect(() => {
    if (section) return;
    const read = () => {
      const params = new URLSearchParams(location.search);
      const alias = settingsTab(params.get('tab'), params.get('telegram'));
      go(Object.hasOwn(settingsIcons, alias) ? alias : 'general');
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [section]);
  // Delay mounting the default tab until the deep link is resolved.
  if (!section && !tab) return <Header title={title} />;
  if (section && !project) return <p>{t('Выберите проект', 'Select a project')}</p>;
  const allow = {
    general: !!general,
    updates: !!general,
    auth: !!auth,
    ...operationsAccess(can),
  };
  const labels = {
    updates: t('Обновления', 'Updates'),
    general: t('Общие', 'General'),
    auth: t('Вход', 'Sign-in'),
    probes: t('Probe-провайдеры', 'Probe providers'),
  };
  const descriptions = {
    health: ['pulse', t('Расписание проверок, сроки хранения истории и уведомления о сбоях.', 'Check schedules, history retention and incident notifications.')],
    probes: ['globe', t('Внешние проверки соединения из разных точек сети.', 'Check connectivity from external locations.')],
    telegram: ['mail', t('Выберите получателей и события, о которых сообщит бот.', 'Choose recipients and the events the bot will report.')],
    abuse: ['shield', t('Пороги скорости и соединений. Решение по инциденту принимает оператор.', 'Rate and connection thresholds. Operators review incidents.')],
  };
  const items = Object.entries(settingsIcons)
    .filter(([k]) => allow[k])
    .map(([value, icon]) => ({ value, icon, label: labels[value] || definitions[value][0] }));
  const v = section || (allow[tab] ? tab : items[0]?.value);
  if (!allow[v]) return <p>{t('Нет доступа к разделу', 'You cannot access this section')}</p>;
  const navigate = (key) => {
    const url = new URL(location.href);
    url.hash = '';
    url.searchParams.set('tab', key);
    url.searchParams.delete('telegram');
    if (key !== 'probes') url.searchParams.delete('provider');
    history.replaceState(history.state, '', url);
    go(key);
  };
  return (
    <>
      {!section && <Header title={title} />}
      <section ref={root} className="min-w-0 space-y-5">
        {!section && <div className="sc-tabs"><Tabs items={items} label={title} value={v} onChange={key => {
          if (key === v) return;
          // GeneralEditor belongs to SettingsPage and survives tab changes.
          if (v !== 'general' && root.current?.querySelector('[data-settings-dirty="true"]')) setLeave(key);
          else navigate(key);
        }} /></div>}
        {!section && !allow[tab] && <p role="alert">{t('Нет доступа к запрошенной вкладке.', 'You cannot access the requested tab.')}</p>}
        {leave && allow[leave] && <Modal open size="sm" onClose={() => setLeave(null)}
          title={t('Перейти без сохранения?', 'Leave without saving?')}>
          <div className="grid gap-4" data-settings-leave={leave}>
            <p>{t('Изменения на текущей вкладке будут потеряны.', 'Your changes on this tab will be lost.')}</p>
            <div className="flex flex-wrap gap-3">
              <Button type="button" onClick={() => setLeave(null)}>{t('Остаться', 'Stay')}</Button>
              <Button type="button" variant="outline" onClick={() => { setLeave(null); navigate(leave); }}>
                {t('Перейти без сохранения', 'Leave without saving')}
              </Button>
            </div>
          </div>
        </Modal>}
        {descriptions[v] && <SectionIntro compact nested art={descriptions[v][0]}
          title={labels[v] || definitions[v][0]} description={descriptions[v][1]}
          actions={v === 'health' || v === 'abuse' ? <div ref={setActions} /> : null} />}
        {v === 'general' ? (
          general
        ) : v === 'updates' ? (
          <Updates />
        ) : v === 'auth' ? (
          auth
        ) : !project ? (
          <p>{t('Выберите проект', 'Select a project')}</p>
        ) : (
          <Operation
            key={project.id + v + (id || '')}
            project={project.id}
            name={v}
            id={id}
            actions={actions}
            canViewNodes={can('nodes.view')}
            canViewTelegram={allow.telegram}
            canViewAbuse={allow.abuse}
          />
        )}
      </section>
    </>
  );
}
function Operation({ project, name, id, actions, canViewNodes, canViewTelegram, canViewAbuse }) {
  const api = useProjectAPI(project);
  const { me, can } = useSession();
  const { lang } = useI18n();
  const t = useText();
  const [initial, show] = useState(null),
    [error, fail] = useState(''),
    [version, retry] = useState(0);
  const [, View, endpoint] = definitions[name];
  useEffect(() => {
    let alive = true;
    fail('');
    if (endpoint)
      api
        .get(endpoint, { timeout: 15000 })
        .then((d) => {
          if (alive) show(d ?? {});
        })
        .catch((e) => {
          if (alive) fail([401, 403].includes(e?.status) ? 'denied' : 'load');
        });
    else show({});
    return () => {
      alive = false;
    };
  }, [version]);
  if (error)
    return (
      <Card>
        <p role="alert">
          {error === 'denied'
            ? t('Нет доступа к настройкам.', 'You do not have access to these settings.')
            : t('Не удалось загрузить настройки.', 'Could not load settings.')}
        </p>
        <Button variant="outline" onClick={() => retry((n) => n + 1)}>
          {t('Повторить', 'Retry')}
        </Button>
      </Card>
    );
  return initial ? (
    <View
      {...ui}
      lang={lang}
      sessionCanCheck={canViewNodes && can('security.manage') && can('nodes.operate')}
      AvailabilityScope={name === 'monitoring' && canViewNodes && can('health.view') ? AvailabilityScope : undefined}
      NotificationMutes={name === 'monitoring' && canViewNodes && can('health.view') ? NotificationMutes : undefined}
      canManageMutes={can('health.manage')}
      sessionViewEvents={can('abuse.view') || can('abuse.manage')}
      sessionManageEvents={can('abuse.manage')}
      sessionOwner={me?.is_bootstrap_superuser === true}
      Defense={name === 'security' && me?.is_bootstrap_superuser ? Defense : undefined}
      Traffic={name === 'security' && me?.is_bootstrap_superuser ? PanelTraffic : undefined}
      api={api}
      project={project}
      canViewTelegram={canViewTelegram}
      canViewAbuse={canViewAbuse}
      initial={initial}
      id={id}
      canViewNodes={canViewNodes}
      renderActions={(children) => (actions ? createPortal(children, actions) : children)}
    />
  ) : (
    <p role="status">{t('Загружаем…', 'Loading…')}</p>
  );
}
