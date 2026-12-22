'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Bell, BellOff, Clock3, Plus, RefreshCw } from 'lucide-react';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Select } from '../select';
import { clockSample, recordTime, reportTime } from '../workspace/node-clock.mjs';
import { pollVisible } from './poll.cjs';
import s from './notification-mutes.module.css';

type Text = ReturnType<typeof useText>;
type Scope = { source: string; port?: number; site_id?: string; region?: string; label?: string };
type Rule = Scope & { id: string; created_at: string; expires_at: string | null; author?: string; reason?: string };
type Report = {
  project: string; node_id: string; now: string; ready: boolean; can_manage: boolean;
  options: Scope[]; rules: Rule[];
};
type API = {
  get(path: string, options: {timeout: number}): Promise<Report>;
  post(path: string, body: object, options: {timeout: number}): Promise<Report>;
};
type Props = { project: string; id: string; name: string; manage: boolean; api: API; ru: boolean };
type Action = { action: 'create'; scope: Scope; seconds: number; reason: string } | { action: 'revoke'; id: string };
type State = {
  data?: Report;
  busy?: 'read' | 'create' | 'revoke';
  error?: 'access' | 'missing' | 'load' | 'changed' | 'uncertain' | 'invalid';
  saved?: Action['action'];
};

const endpoint = '/api/v1/health/notification-mutes';
const timeout = { timeout: 15000 };
const durations = [3600, 86400, 604800, 0];
const group = (v: Scope) => JSON.stringify([v.source, v.port || 0]);
const key = (v: Scope) => JSON.stringify([v.source, v.port || 0, v.site_id || '', v.region || '']);
const stamp = (value: string) => typeof value === 'string' && Date.parse(value) > 0;
const active = (r: Rule, now: number) => r.expires_at === null || Date.parse(r.expires_at) > now;

function validScope(v: Scope) {
  if (!v || typeof v.source !== 'string' ||
      [v.label, v.site_id, v.region].some(x => x !== undefined && typeof x !== 'string')) return false;
  if (v.source === 'iwtsy' || v.source === 'latencylab')
    return Number.isInteger(v.port) && v.port! > 0 && v.port! <= 65535 && !(v.site_id && v.region);
  return /^(core|xray|peer:.+)$/.test(v.source) && !v.site_id && !v.region && !v.port;
}

function validReport(d: Report, project: string, id: string) {
  return d?.project === project && d.node_id === id && stamp(d.now) &&
    typeof d.ready === 'boolean' && typeof d.can_manage === 'boolean' &&
    Array.isArray(d.options) && d.options.every(validScope) &&
    new Set(d.options.map(key)).size === d.options.length &&
    Array.isArray(d.rules) && d.rules.every(r =>
      validScope(r) && typeof r.id === 'string' && r.id && stamp(r.created_at) &&
      (r.expires_at === null || stamp(r.expires_at)) &&
      [r.author, r.reason].every(x => x === undefined || typeof x === 'string')) &&
    new Set(d.rules.map(r => r.id)).size === d.rules.length;
}

// One instance per project, node and permission set. Serialize reads and
// mutations so a stale GET can never overwrite a newly confirmed pause.
export class MuteStore {
  private state: State = {};
  private listener?: () => void;
  private clock?: ReturnType<typeof recordTime>;
  private timer?: ReturnType<typeof setTimeout>;
  private request = 0;

  constructor(private props: Pick<Props, 'project' | 'id' | 'manage' | 'api'>) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listener = listener;
    document.addEventListener('visibilitychange', this.expire);
    const stop = pollVisible(async () => {
      if (this.state.error !== 'access' && this.state.error !== 'missing') await this.refresh();
    }, 30000);
    return () => {
      this.request++;
      this.listener = undefined;
      this.state = {};
      clearTimeout(this.timer);
      document.removeEventListener('visibilitychange', this.expire);
      stop();
    };
  };

  private update(next: State) {
    this.state = next;
    this.listener?.();
  }

  // Expiry follows database time, even while the next poll is outstanding.
  private expire = () => {
    clearTimeout(this.timer);
    const d = this.state.data;
    if (!d || !this.clock || document.hidden) return;
    const now = reportTime(this.clock);
    if (now - this.clock.at >= 90000) {
      this.update({ busy: this.state.busy, error: 'load' });
      return;
    }
    const rules = d.rules.filter(r => active(r, now));
    if (rules.length !== d.rules.length) this.update({ ...this.state, data: { ...d, rules } });
    const deadline = rules.reduce((at, r) =>
      r.expires_at ? Math.min(at, Date.parse(r.expires_at)) : at, this.clock.at + 90000);
    this.timer = setTimeout(this.expire, Math.ceil(deadline - now));
  };

  refresh = () => this.run();

  async run(change?: Action) {
    if (!this.listener || this.state.busy) return;
    const { api, manage, project, id } = this.props;
    const { data } = this.state;
    const body = { project, node_id: id };
    if (change) {
      if (!data?.can_manage || !manage || this.state.error || !this.clock) return;
      const now = reportTime(this.clock);
      if (now - this.clock.at >= 90000) return this.expire();
      if (change.action === 'create') {
        const match = data.options.find(v => key(v) === key(change.scope));
        const reason = change.reason.trim();
        if (!data.ready || !match || !reason || /\p{Cc}/u.test(reason) || [...reason].length > 300 || !durations.includes(change.seconds) ||
            data.rules.some(r => active(r, now) && key(r) === key(match))) return;
        const { source, port = 0, site_id = '', region = '' } = match;
        Object.assign(body, { action: change.action, source, port, site_id, region, seconds: change.seconds, reason });
      } else {
        if (!data.rules.some(r => r.id === change.id && active(r, now))) return;
        Object.assign(body, { action: change.action, id: change.id });
      }
    }
    const serial = ++this.request;
    this.update({ ...this.state, busy: change?.action || 'read', saved: undefined });
    const start = clockSample();
    try {
      const result = change
        ? await api.post(endpoint, body, timeout)
        : await api.get(endpoint + '?node_id=' + encodeURIComponent(id), timeout);
      if (serial !== this.request) return;
      if (!validReport(result, project, id)) throw Error();
      if (change && (change.action === 'create'
        ? !result.rules.some(r => key(r) === key(change.scope))
        : result.rules.some(r => r.id === change.id))) throw Error();
      this.clock = recordTime(this.clock, result.now, start);
      this.update({ data: result, saved: change?.action });
      this.expire();
    } catch (e) {
      if (serial !== this.request) return;
      const status = (e as {status?: number})?.status;
      if (status === 401 || status === 403 || status === 404) {
        this.update({ error: status === 404 ? 'missing' : 'access' });
      } else if (change) {
        // A timeout may mean the server applied this exact request. Never
        // replay it. Require a fresh read before enabling another write.
        this.update({ data: this.state.data, error: status === 409 ? 'changed' : status === 400 ? 'invalid' : 'uncertain' });
      } else this.update({ error: 'load' });
    }
  }
}

function sourceName(o: Scope, t: Text) {
  if (o.source === 'core') return t('Проверка с панели', 'Panel check');
  if (o.source === 'xray') return t('Туннель Xray', 'Xray tunnel');
  if (o.source.startsWith('peer:')) return t('HTTPS с ноды ', 'HTTPS from node ') + (o.label || o.source.slice(5));
  return (o.source === 'iwtsy' ? 'IWTSY' : 'LatencyLab') + ' · TCP ' + o.port;
}

function area(o: Scope, t: Text) {
  if (o.site_id)
    return t('Точка · ', 'Site · ') + (o.label && o.label !== o.site_id ? o.label + ' · ' : '') + o.site_id;
  if (o.region) return t('Регион · ', 'Region · ') + (o.label || o.region);
  return t('Все точки на этом порту', 'All sites on this port');
}

function description(o: Scope, t: Text) {
  const peer = o.source.startsWith('peer:') ? o.source.slice(5) : '';
  const detail = o.port ? area(o, t) : o.label && o.label !== peer ? peer : '';
  return [sourceName(o, t), detail].filter(Boolean).join(' · ');
}

export function NotificationMutes(props: Props) {
  const { name, manage, ru } = props;
  const t = useText();
  const [store] = useState(() => new MuteStore(props));
  const { data, busy, error, saved } = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const target = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState('');
  const [areaKey, setArea] = useState('');
  const [seconds, setSeconds] = useState(3600);
  const [reason, setReason] = useState('');
  const clear = () => {
    setEditing(false);
    setSource('');
    setArea('');
    setSeconds(3600);
    setReason('');
  };
  useEffect(() => {
    if (location.hash === '#telegram-pauses') target.current?.scrollIntoView({ block: 'start' });
  }, []);
  useEffect(() => {
    if (data?.can_manage === false || error === 'access' || error === 'missing' || saved === 'create') clear();
  }, [data?.can_manage, error, saved]);

  const editor = manage && data?.can_manage;
  const writable = editor && data.ready && !error;
  const posting = !!busy && busy !== 'read';
  const options = data?.options || [];
  const sources = [...new Map(options.map(o => [group(o), o])).values()];
  const areas = options.filter(o => group(o) === source);
  const external = !!areas[0]?.port;
  const chosen = external ? areas.find(o => key(o) === areaKey) : areas[0];
  const duplicate = chosen && data?.rules.some(r => key(r) === key(chosen));
  const choices = [t('1 час', '1 hour'), t('24 часа', '24 hours'), t('7 дней', '7 days'), t('До отмены', 'Until revoked')];
  const size = [...reason.trim()].length;
  const errors = {
    access: t('Нет доступа к уведомлениям этой ноды.', 'Access to these alerts was denied.'),
    missing: t('Паузы недоступны для этой ноды или версии панели.', 'Pauses are unavailable for this node or panel version.'),
    changed: t('Список пауз или источников изменился. Обновите данные.', 'Pauses or sources changed. Refresh the list.'),
    invalid: t('Проверьте источник, срок и причину. Обновите данные.', 'Check the source, duration and reason. Refresh the list.'),
    load: t('Нет свежих данных о паузах. Обновите список.', 'No recent pause data. Refresh the list.'),
    uncertain: t('Результат не подтверждён. Перед повтором обновите список.', 'The change was not confirmed. Refresh the list before trying again.'),
  };
  return (
    <section id="telegram-pauses" data-notification-mutes="" ref={target} className={'av-card ' + s.card}>
      <div className="av-line">
        <div className={s.title}>
          <span className={s.icon}><Bell aria-hidden size={19} /></span>
          <div>
            <h2>{t('Уведомления Telegram', 'Telegram alerts')}</h2>
            <p className="av-note">{t('Паузы для ноды · ', 'Pauses for node · ')}{name}</p>
          </div>
        </div>
        <div className="av-group">
          <Button type="button" variant="outline" disabled={!!busy} onClick={store.refresh}
            aria-label={t('Обновить паузы', 'Refresh pauses')} size="icon">
            <RefreshCw aria-hidden size={16} />
          </Button>
          {writable && !editing && options.length > 0 && (
            <Button type="button" disabled={posting} onClick={() => setEditing(true)} leftIcon={<Plus size={16} />}>
              {t('Добавить паузу', 'Add pause')}
            </Button>
          )}
        </div>
      </div>
      {error && <p className={s.warning} role="alert">{errors[error]}</p>}
      {!data && !error && <p role="status">{t('Загружаем паузы…', 'Loading pauses…')}</p>}
      {data && !data.ready && (
        <p className={s.warning} role="status">
          {t('Watch не подтвердил фильтрацию. Уведомления могут приходить даже при сохранённых паузах.',
            'Watch has not confirmed filtering. Alerts may still arrive for saved pauses.')}
        </p>
      )}
      {data && data.ready && !error && !editing && !data.rules.length && (
        <p className="av-note">
          {options.length
            ? t('Пауз нет. При паузе проверки и история сохраняются.', 'No pauses. Checks and history continue during a pause.')
            : t('Нет доступных источников для паузы.', 'No sources are available to pause.')}
        </p>
      )}
      {saved && !editing && (
        <p role="status">{saved === 'create' ? t('Пауза сохранена.', 'Pause saved.') : t('Пауза отменена.', 'Pause removed.')}</p>
      )}
      {editing && editor && (
        <div className={s.editor}>
          <div className={s.fields}>
            <div className={s.field}>
              <strong>{t('Источник проверки', 'Check source')}</strong>
              <Select ariaLabel={t('Источник проверки', 'Check source')} value={source}
                disabled={!writable || posting} placeholder={t('Выберите источник', 'Choose a source')}
                options={sources.map(o => ({
                  value: group(o), label: sourceName(o, t), hint: o.source.startsWith('peer:') ? o.source.slice(5) : undefined,
                }))}
                searchable={sources.length > 8} onChange={value => { setSource(value); setArea(''); }} />
            </div>
            {external && (
              <div className={s.field}>
                <strong>{t('Область паузы', 'Pause scope')}</strong>
                <Select ariaLabel={t('Область паузы', 'Pause scope')} value={areaKey}
                  disabled={!writable || posting} placeholder={t('Выберите область', 'Choose a scope')}
                  options={areas.map(o => ({ value: key(o), label: area(o, t) }))}
                  searchable={areas.length > 8} onChange={setArea} />
              </div>
            )}
          </div>
          {source && (!areas.length || (areaKey && !chosen)) && (
            <p role="alert" className={s.warning}>{t('Выбранный источник больше недоступен.', 'The selected source is no longer available.')}</p>
          )}
          <div className={s.field} role="group" aria-label={t('Срок паузы', 'Pause duration')}>
            <strong>{t('Срок паузы', 'Pause duration')}</strong>
            <div className={s.durations}>
              {durations.map((value, i) => <Button key={value} type="button" variant="outline"
                disabled={posting} aria-pressed={seconds === value} onClick={() => setSeconds(value)}>{choices[i]}</Button>)}
            </div>
          </div>
          <label className={s.field}>
            <span className="av-line">
              <strong>{t('Причина паузы', 'Reason for pause')}</strong>
              <span className={'av-note ' + (size > 300 ? s.tooLong : '')}>{size} / 300</span>
            </span>
            <textarea required rows={2} value={reason} disabled={posting} aria-invalid={size > 300}
              onChange={e => setReason(e.target.value.replace(/\p{Cc}+/gu, ' '))}
              placeholder={t('Например, ведутся работы у оператора', 'For example, provider maintenance')} />
          </label>
          {chosen && (
            <div className={s.preview} data-mute-preview="">
              <strong>{name} · {description(chosen, t)} · {choices[durations.indexOf(seconds)]}</strong>
              <p>{t('Пауза касается только этих сообщений. Проверки, история и остальные уведомления сохраняются.',
                'Only these alerts will pause. Checks, history and all other alerts continue.')}</p>
            </div>
          )}
          {duplicate && <p role="alert">{t('Для этой проверки уже есть пауза.', 'This check is already paused.')}</p>}
          <div className="av-group">
            <Button type="button" disabled={!writable || !chosen || duplicate || !size || size > 300 || !!busy}
              loading={busy === 'create'} onClick={() => chosen && store.run({ action: 'create', scope: chosen, seconds, reason })}>
              {t('Приостановить', 'Pause alerts')}
            </Button>
            <Button type="button" variant="outline" disabled={posting} onClick={clear}>{t('Отмена', 'Cancel')}</Button>
          </div>
        </div>
      )}
      {data?.rules.map(r => {
        const present = options.some(o => key(o) === key(r));
        return (
          <article className={s.rule} key={r.id} data-mute-id={r.id}>
            <div className={s.body}>
              <strong>{description(r, t)}</strong>
              <div className={s.until}>
                <Clock3 size={15} aria-hidden />
                {r.expires_at ? (
                  <time dateTime={r.expires_at}>
                    {t('До ', 'Until ')}{new Date(r.expires_at).toLocaleString(ru ? 'ru-RU' : 'en-GB', {
                      dateStyle: 'medium', timeStyle: 'long',
                    })}
                  </time>
                ) : choices[3]}
              </div>
              {editor && r.reason && <p>{r.reason}</p>}
              {editor && r.author && <p className="av-note">{t('Автор · ', 'By · ')}{r.author}</p>}
              {data.ready && !present && (
                <p className="av-note">
                  {t('Источник недоступен или нет точных данных. При неполных замерах уведомления сохраняются.',
                    'Source unavailable or not identified. Incomplete samples still trigger alerts.')}
                </p>
              )}
            </div>
            <div className={s.actions}>
              <span className="av-chip" data-state="pending">
                <BellOff size={14} aria-hidden />
                {data.ready && present && !error ? t('На паузе', 'Paused') : t('Сохранено', 'Saved')}
              </span>
              {editor && <Button variant="outline" type="button" disabled={!!busy || !!error}
                onClick={() => store.run({ action: 'revoke', id: r.id })}>
                {t('Снять паузу', 'Resume alerts')}
              </Button>}
            </div>
          </article>
        );
      })}
    </section>
  );
}
