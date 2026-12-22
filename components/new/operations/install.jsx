'use client';
import { NodeCountry } from '../workspace/node-country';
import React, { useEffect, useState, useMemo } from 'react';
import { Button } from '../button';
import { Input, FormField as Field } from '../input';
import { Select } from '../select';
import { WizardDialog } from '../wizard-dialog';
import { Wizard } from './wizard.cjs';
import s from './provision.module.css';
import { Server, Cloud, Network, Bot, PanelsTopLeft, CheckCircle2, Circle } from 'lucide-react';
import {
  domainOK, ipOK, portOK, userOK, nameOK, denied, canManageSubscription, subscriptionIP,
  subscriptionInstallDraft, subscriptionDomainOK,
} from './provision.cjs';
import { useResource, useText, useSession } from '@/lib/state';
import { useProjectAPI } from './host';
import { useI18n } from '@/lib/i18n';
const defaults = {
  name: '',
  ip: '',
  country: '',
  description: '',
  city: '',
  provider: '',
  ssh_port: '22',
  ssh_user: 'root',
  ssh_auth_mode: 'password',
  ssh_password: '',
  ssh_key: '',
  connection_id: '',
  remnawave_attach_mode: 'create_new',
  node_port: '3000',
  config_profile_uuid: '@primary',
  remnawave_node_id: '',
  use_domain: true,
  domain: '',
  cert_mode: 'auto_issue',
  dns_mode: 'manual',
  standby: false,
  setup_ufw: true,
  allow_ufw_inbounds: false,
  publish_inkdown: true,
  relay_port: '443',
  relay_backend: 'nginx',
  relay_limit: '1024',
  ssh_sources: '',
};

const field = ({ form, setForm }, k, title, options = {}) => (
  <Field label={title}>
    <Input
      type="text"
      autoComplete="off"
      value={form[k] || ''}
      name={k}
      {...options}
      onChange={(e) => setForm({ ...form, [k]: e.target.value })}
    />
  </Field>
);
const option = (value, label) => ({ value, label });
const pick = ({ form, setForm }, k, title, options) => (
  <Field label={title}>
    <Select
      ariaLabel={title}
      options={options}
      value={form[k] || ''}
      onChange={(v) => setForm({ ...form, [k]: v })}
    />
  </Field>
);
function Name(props) {
  const t = useText();
  const { form } = props;
  return (
    <div className={s.form}>
      {field(props, 'name', t('Название', 'Name'), { invalid: !!form.name && !nameOK(form.name) })}
      {field(props, 'description', t('Описание', 'Description'), { maxLength: 1024 })}
      <NodeCountry value={form.country} onChange={(country) => props.setForm({ ...form, country })} />
      <div className={s.fields}>
        {field(props, 'city', t('Город', 'City'))}
        {field(props, 'provider', t('Хостер', 'Hosting provider'))}
      </div>
      <strong>{t('Компоненты ноды', 'Node components')}</strong>
    </div>
  );
}
function Access(props) {
  const { form } = props;
  const t = useText();
  const sub = form.remnawave_attach_mode === 'subscription';
  const badIP = form.ip && !(sub ? subscriptionIP : ipOK)(form.ip.trim());
  const occupied = sub && [80, 443].includes(Number(form.ssh_port));
  const badPort = occupied || (form.ssh_port && !portOK(form.ssh_port));
  const badUser = form.ssh_user && !userOK(form.ssh_user.trim());
  return (
    <div className={s.form}>
      {field(props, 'ip', t('IP-адрес', 'IP address'), { invalid: !!badIP, spellCheck: false })}
      {badIP && (
        <p role="alert">
          {sub
            ? t('Укажите публичный IPv4 сервера выдачи.', 'Enter the public IPv4 address of the delivery server.')
            : t('Укажите IPv4 или IPv6 без порта.', 'Enter an IPv4 or IPv6 address without the port.')}
        </p>
      )}
      <div className={s.fields}>
        {field(props, 'ssh_user', t('Пользователь', 'User'), { invalid: !!badUser })}
        {field(props, 'ssh_port', t('Порт SSH', 'SSH port'), { inputMode: 'numeric', invalid: !!badPort })}
      </div>
      {(badPort || badUser) && (
        <p role="alert">
          {occupied
            ? t('Порты 80 и 443 нужны для выдачи.', 'Delivery requires ports 80 and 443.')
            : badPort
              ? t('Порт от 1 до 65535.', 'Use a port between 1 and 65535.')
              : t('Проверьте имя пользователя SSH.', 'Check the SSH user name.')}
        </p>
      )}
      {pick(props, 'ssh_auth_mode', t('Доступ', 'Authentication'), [
        option('password', t('Пароль', 'Password')),
        option('key', t('SSH-ключ', 'SSH key')),
      ])}
      {form.ssh_auth_mode === 'password' ? (
        field(props, 'ssh_password', t('Пароль', 'Password'), {
          type: 'password',
          autoComplete: 'new-password',
        })
      ) : (
        <Field label={t('Приватный SSH-ключ', 'Private SSH key')}>
          <textarea
            autoComplete="off"
            spellCheck={false}
            rows={6}
            value={form.ssh_key}
            onChange={(e) => props.setForm({ ...form, ssh_key: e.target.value })}
          />
        </Field>
      )}
    </div>
  );
}
function Panel(props) {
  const { form, connections, remnawaveNodes, configProfiles } = props;
  const t = useText();
  const port = field(props, 'node_port', t('Порт Remnanode', 'Remnanode port'), {
    inputMode: 'numeric',
    invalid: !!form.node_port && !portOK(form.node_port),
  });
  if (form.cdn)
    return (
      <div className={s.form}>
        {connections.length === 1 && <p>{connections[0].name} · Primary config</p>}
        {port}
        <p>
          {t(
            'Используйте отдельный сервер. После применения Flow Xray будет слушать локальный порт 9003, Nginx продолжит обслуживать HTTPS на 443.',
            'Use a dedicated server. After applying Flow, Xray listens locally on port 9003 and Nginx continues to serve HTTPS on 443.',
          )}
        </p>
      </div>
    );
  return (
    <div className={s.form}>
      {pick(
        props,
        'connection_id',
        'Remnawave',
        connections.map((n) => option(n.id, n.name)),
      )}
      {pick(props, 'remnawave_attach_mode', t('Регистрация', 'Registration'), [
        option('create_new', t('Новая нода', 'New node')),
        option('attach_existing', t('Связать существующую', 'Link existing')),
      ])}
      {form.remnawave_attach_mode === 'attach_existing' ? (
        pick(
          props,
          'remnawave_node_id',
          t('Нода', 'Node'),
          remnawaveNodes.map((n) => option(n.uuid, n.name)),
        )
      ) : (
        <>
          {port}
          {pick(
            props,
            'config_profile_uuid',
            t('Профиль', 'Profile'),
            configProfiles.map((n) => option(n.uuid, n.name)),
          )}
        </>
      )}
    </div>
  );
}
function Domain(props) {
  const { form, setForm } = props;
  const t = useText();
  const host = (key, title) =>
    field(props, key, title, { spellCheck: false, invalid: !!form[key] && !domainOK(form[key]) });
  if (form.remnawave_attach_mode === 'subscription') {
    const invalid = !subscriptionDomainOK(form.domain);
    return (
      <div className={s.form}>
        {field(props, 'domain', t('Домен выдачи (необязательно)', 'Delivery domain (optional)'), {
          spellCheck: false, invalid, placeholder: 'sub.example.com',
        })}
        <p role={invalid ? 'alert' : undefined}>
          {invalid
            ? t('Укажите полный домен без протокола и пути.', 'Enter a full domain without protocol or path.')
            : t(
                'Оставьте поле пустым, чтобы добавить сервер в пул. Основной домен или поддомен партнёра можно подключить позже.',
                'Leave blank to add this server to the pool. You can connect a main domain or partner subdomain later.',
              )}
        </p>
      </div>
    );
  }
  if (form.cdn)
    return (
      <div className={s.form}>
        {host('domain', t('Домен источника (A на IP ноды)', 'Origin domain (A record to the node IP)'))}
        {host('cdn_domain', t('Публичный домен CDN для клиентов', 'Public CDN domain'))}
        {props.sites === null ? (
          <p role="status">{t('Загружаем шаблоны сайта…', 'Loading templates…')}</p>
        ) : props.sites.length ? (
          pick(props, 'cdn_site', t('Шаблон сайта', 'Website template'), props.sites)
        ) : (
          <div role="alert">
            {t(
              'Нет доступных шаблонов. Проверьте права на управление сайтами.',
              'No templates available. Check website permissions.',
            )}{' '}
            <Button type="button" variant="outline" onClick={props.retrySites}>
              {t('Повторить', 'Retry')}
            </Button>
          </div>
        )}
        <p>
          {t(
            'Укажите разные домены без https://. Мастер выпустит сертификат источника. Сайт откроется на обоих доменах.',
            'Enter two different domains without https://. The wizard issues an origin certificate. Both domains show the same site.',
          )}
        </p>
        <p>
          {t(
            'В Yandex Cloud создайте ресурс HTTPS с именем источника в Host и SNI, отключите кеширование и добавьте CNAME для публичного домена. После установки подключите пул в Flow.',
            'In Yandex Cloud create an HTTPS resource using the origin name for Host and SNI. Disable caching and add a CNAME for the public domain. Connect the pool in Flow after installation.',
          )}
        </p>
      </div>
    );
  return (
    <div className={s.form}>
      <label data-install-check="">
        <input
          type="checkbox"
          checked={form.use_domain}
          onChange={(e) => setForm({ ...form, use_domain: e.target.checked })}
        />
        {t('Использовать домен', 'Use a domain')}
      </label>
      {form.use_domain && (
        <>
          {host('domain', t('Домен', 'Domain'))}
          {!!form.domain && !domainOK(form.domain) && (
            <p role="alert">
              {t('Укажите домен без протокола и пути.', 'Enter a domain without protocol or path.')}
            </p>
          )}
          {pick(props, 'cert_mode', t('Сертификат', 'Certificate'), [
            option('auto_issue', t('Выпустить автоматически', 'Issue automatically')),
            option('none', t('Без выпуска', 'Skip issuance')),
          ])}
        </>
      )}
    </div>
  );
}
function Choice({ mode, title, selected, hint, onSelect, disabled }) {
  const Icon = { standard: Server, bots: Bot, subscription: PanelsTopLeft, cdn: Cloud, relay: Network }[mode] || Server;
  const Mark = selected ? CheckCircle2 : Circle;
  return (
    <button
      type="button"
      className={s.choice}
      data-install-mode={mode}
      aria-pressed={!!selected}
      disabled={disabled}
      onClick={onSelect}
    >
      <Icon size={20} aria-hidden />
      <span>
        <strong>{title}</strong>
        <small>{hint}</small>
      </span>
      <Mark size={18} aria-hidden />
    </button>
  );
}
function Summary({ rows }) {
  return (
    <dl className={s.review}>
      {rows.map((r, i) => (
        <div key={i}>
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
const controls = {
  React,
  Frame: WizardDialog,
  Select,
  Choice,
  Button,
  Summary,
  Name,
  Access,
  Panel,
  Domain,
  styles: s,
  domainTools: { NV: (d) => d.trim().toLowerCase(), Es: domainOK },
  nameOK,
  ipOK,
  portOK,
  userOK,
};
export function useInstallation(project) {
  const { project: current, can, me } = useSession();
  const [draft, show] = useState(null),
    [lost, revoke] = useState(false);
  const allowed =
    current?.id === project && ['nodes.create', 'nodes.view', 'nodes.operate', 'remnawave.manage'].every(can);
  const { data } = useResource(allowed ? 'engine/capabilities' : null);
  const enabled = allowed && data?.node_wizard === true;
  const viewPanels = can('remnawave.view');
  return {
    project, draft, show, lost, revoke, enabled, viewPanels,
    security: can('security.manage'),
    sites: can('selfsteal.manage'),
    subscription: enabled && !lost && viewPanels && canManageSubscription(me, can),
  };
}
export function Installation({ project, draft, show, lost, revoke, enabled, security, sites, viewPanels, subscription }) {
  const t = useText();
  const { lang } = useI18n();
  const api = useProjectAPI(project);
  useEffect(() => {
    const url = new URL(location.href);
    const requested = subscriptionInstallDraft(url.searchParams, subscription);
    if (!requested) return;
    url.searchParams.delete('install');
    url.searchParams.delete('connection_id');
    history.replaceState(history.state, '', url);
    if (!draft) show(requested);
  }, [subscription, draft, show]);
  const guarded = useMemo(() => {
    const call = async (method, path, body) => {
      try {
        if (method === 'get') return await api.get(path, { timeout: path.includes('?view=setup&') ? 30000 : 16000 });
        return await api.post(path, body, { timeout: path.includes('start?') ? 90000 : 30000 });
      } catch (e) {
        if (denied(e)) {
          show(null);
          revoke(true);
        }
        throw e;
      }
    };
    return { get: (path) => call('get', path), post: (path, body) => call('post', path, body) };
  }, [api, show, revoke]);
  if (!enabled) return null;
  if (lost)
    return (
      <p role="alert" className={s.warning}>
        {t(
          'Установка недоступна. Проверьте права и обновите список.',
          'Installation unavailable. Check your permissions and refresh.',
        )}
      </p>
    );
  return (
    <>
      <Button type="button" onClick={() => show({})}>
        {t('Установить по SSH', 'Install via SSH')}
      </Button>
      {draft && (
        <Wizard
          key={project + ':' + security + ':' + sites + ':' + viewPanels + ':' + subscription}
          ui={{
            ...controls,
            project,
            defaults: {
              ...defaults,
              ...draft,
              setup_ufw: security,
              publish_inkdown: sites,
              ...(!viewPanels ? { remnawave_attach_mode: 'bot_runner', use_domain: false } : {}),
            },
            viewPanels,
            subscription,
            security,
            sites,
            translate: lang,
            api: guarded,
          }}
          onClose={() => show(null)}
          onCreated={(id) => {
            show(null);
            location.assign('/new/nodes/' + encodeURIComponent(id));
          }}
        />
      )}
    </>
  );
}
