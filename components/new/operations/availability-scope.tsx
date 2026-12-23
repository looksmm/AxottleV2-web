'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Earth, RotateCcw } from 'lucide-react';
import { Button } from '../button';
import { Select } from '../select';
import s from './availability-scope.module.css';

type Mode = 'required' | 'statistics';
type Policy = { mode: 'all' | 'selected'; countries: string[]; overrides: Record<string, Mode> };
type Peer = { id: string; name: string; country: string };
type Report = {
  project: string; node_id: string; revision: number; policy: Policy; peers: Peer[]; can_manage: boolean;
};
type API = {
  get(path: string, options: { timeout: number }): Promise<Report>;
  post(path: string, body: object, options: { timeout: number }): Promise<Report>;
};
type Props = {
  project: string; id: string; api: API; manage: boolean; ru: boolean; refresh: () => void;
};

const endpoint = '/api/v1/health/availability-scope';
const timeout = { timeout: 15000 };
const code = (v: string) => typeof v === 'string' && /^[A-Z]{2}$/.test(v);
const isPeer = (id: string) => typeof id === 'string' && !!id && id !== 'core' && id !== 'xray';
const required = (p: Policy, peer: Peer) => !peer.country || p.mode === 'all' || p.countries.includes(peer.country);
const override = (p: Policy, id: string) => Object.hasOwn(p.overrides, id) ? p.overrides[id] : undefined;
const effective = (p: Policy, peer: Peer) => override(p, peer.id) ?? (required(p, peer) ? 'required' : 'statistics');

function valid(r: Report, project: string, id: string) {
  const p = r?.policy;
  return r?.project === project && r.node_id === id && Number.isSafeInteger(r.revision) && r.revision >= 0 &&
    typeof r.can_manage === 'boolean' && Array.isArray(r.peers) &&
    r.peers.every(v => isPeer(v?.id) && v.id !== id && typeof v.name === 'string' && (v.country === '' || code(v.country))) &&
    new Set(r.peers.map(v => v.id)).size === r.peers.length &&
    p && Array.isArray(p.countries) && p.countries.every(code) &&
    (p.mode === 'all' ? p.countries.length === 0 : p.mode === 'selected' && p.countries.length > 0) &&
    p.overrides && typeof p.overrides === 'object' && !Array.isArray(p.overrides) &&
    Object.entries(p.overrides).every(([key, mode]) => isPeer(key) && (mode === 'required' || mode === 'statistics'));
}

function same(a: Policy, b: Policy) {
  return a.mode === b.mode && a.countries.length === b.countries.length && a.countries.every(c => b.countries.includes(c)) &&
    Object.keys(a.overrides).length === Object.keys(b.overrides).length &&
    Object.entries(a.overrides).every(([k, v]) => override(b, k) === v);
}

export function AvailabilityScope({ project, id, api, manage, ru, refresh }: Props) {
  const t = (a: string, b: string) => ru ? a : b;
  const [report, setReport] = useState<Report>();
  const [draft, setDraft] = useState<Policy>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const serial = useRef(0);
  const pending = useRef(false);
  useEffect(() => () => { serial.current++; }, []);
  const editing = !!(draft || error || busy);
  const writable = !!(manage && report?.can_manage && !busy && !error);

  // The host keys this editor by project, node and permissions. Never replay a
  // write after a timeout, or replace a local draft during a monitoring poll.
  async function request(policy?: Policy) {
    if (pending.current || (policy && (!report || !writable))) return;
    pending.current = true;
    const token = ++serial.current;
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const result = policy
        ? await api.post(endpoint, { project, node_id: id, revision: report!.revision, policy }, timeout)
        : await api.get(endpoint + '?node_id=' + encodeURIComponent(id), timeout);
      if (token !== serial.current) return;
      if (!valid(result, project, id) || (policy && (result.revision !== report!.revision + 1 || !same(result.policy, policy))))
        throw Error();
      setReport(result);
      setDraft(policy ? undefined : result.policy);
      setQuery('');
      setLimit(20);
      if (policy) { setSaved(true); refresh(); }
    } catch (e) {
      if (token !== serial.current) return;
      const status = (e as {status?: number})?.status;
      if (status === 403 || status === 401) {
        setReport(undefined);
        setDraft(undefined);
        setError(t('Нет доступа к настройке.', 'Access denied.'));
      } else setError(status === 409
        ? t('Правила уже изменились. Загрузите текущую версию.', 'The rules changed. Reload the current version.')
        : policy ? t('Сохранение не подтверждено. Проверьте текущие правила.', 'Save not confirmed. Reload the current rules.')
          : t('Не удалось загрузить правила.', 'Could not load the rules.'));
    } finally {
      if (token === serial.current) { pending.current = false; setBusy(false); }
    }
  }

  const peers = report?.peers ?? [];
  const regions = new Intl.DisplayNames([ru ? 'ru' : 'en'], { type: 'region' });
  const country = (v: string) => v ? (regions.of(v) || v) : t('Страна не указана', 'Unknown country');
  const codes = [...new Set([...peers.map(v => v.country).filter(Boolean), ...(draft?.countries ?? [])])]
    .sort((a, b) => country(a).localeCompare(country(b), ru ? 'ru' : 'en'));
  const mandatory = draft ? peers.filter(peer => effective(draft, peer) === 'required').length : 0;
  const shown = peers.filter(v => [v.name, v.country, country(v.country), v.id].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const label = (v: Mode) => v === 'required' ? t('Обязательно', 'Required') : t('Только статистика', 'Statistics only');
  const close = () => { setDraft(undefined); setError(''); };
  const invalid = draft?.mode === 'selected' && !draft.countries.length;
  return (
    <section className={'av-card ' + s.card} data-availability-scope="">
      <div className="av-line">
        <div className={s.title}>
          <span className={s.icon}><Earth size={21} /></span>
          <div>
            <h2>{t('География проверок', 'Check locations')}</h2>
            <p className="av-note">{t('Какие ноды влияют на статус и уведомления', 'Which peers affect status and alerts')}</p>
          </div>
        </div>
        <Button type="button" variant="outline" aria-expanded={editing} disabled={busy}
          onClick={() => editing ? close() : request()} rightIcon={<ChevronDown size={16} className={editing ? s.open : ''} />}>
          {editing ? t('Свернуть', 'Collapse') : manage ? t('Настроить', 'Configure') : t('Посмотреть', 'View')}
        </Button>
      </div>
      {busy && !draft && <p role="status">{t('Загружаем правила…', 'Loading rules…')}</p>}
      {saved && <p className={s.saved} role="status"><Check size={16} />{t('Сохранено. Watch применит правила при следующей проверке.', 'Saved. Watch will use these rules on its next check.')}</p>}
      {error && <div className="av-line" role="alert">{error}
        <Button type="button" variant="outline" disabled={busy} onClick={() => request()}>{t('Загрузить заново', 'Reload')}</Button></div>}
      {draft && report && !error && <div className={s.editor}>
        <div className={s.modes} role="group" aria-label={t('Обязательные проверки', 'Required checks')}>
          {(['all', 'selected'] as const).map(mode =>
            <Button key={mode} type="button" variant="outline" disabled={!writable || (mode === 'selected' && !codes.length)}
              aria-pressed={draft.mode === mode} onClick={() => {
                if (mode !== draft.mode) setDraft({ ...draft, mode, countries: mode === 'all' ? [] : [...codes] });
              }}>
              {mode === 'all' ? t('Все страны', 'All countries') : t('Выбранные страны', 'Selected countries')}
            </Button>)}
        </div>
        {draft.mode === 'selected' && <>
          <div className={s.countries} role="group" aria-label={t('Обязательные страны', 'Required countries')}>
            {codes.map(c => {
              const on = draft.countries.includes(c);
              return <button type="button" key={c} disabled={!writable} aria-pressed={on}
                onClick={() => setDraft({ ...draft, countries: on ? draft.countries.filter(x => x !== c) : [...draft.countries, c] })}>
                {on && <Check size={14} />} {country(c)}
              </button>;
            })}
          </div>
          {invalid && <p role="alert">{t('Выберите хотя бы одну страну.', 'Select at least one country.')}</p>}
          <p className="av-note">{t('Отмеченные страны и ноды без страны обязательны. Для остальных стран сохраняется статистика.',
            'Selected countries and peers with no country are required. Other countries contribute statistics only.')}</p>
        </>}
        <div className={s.summary} aria-live="polite">
          <span>{t('Обязательные', 'Required')} <strong>{mandatory}</strong></span>
          <span>{t('Только статистика', 'Statistics only')} <strong>{peers.length - mandatory}</strong></span>
        </div>
        <p className="av-note">{t('Правило ноды важнее страны. Замеры и история сохраняются. Проверки с панели и через Xray работают независимо.',
          'A peer rule overrides its country. All measurements are retained. Panel and Xray checks stay independent.')}</p>
        {peers.length > 6 && <label className="av-search">{t('Поиск ноды', 'Find a peer')}
          <input type="search" value={query} placeholder={t('Название или страна', 'Name or country')}
            onChange={e => { setQuery(e.target.value); setLimit(20); }} /></label>}
        <div className={s.rows}>
          {shown.slice(0, limit).map(v =>
            <div className={s.row} key={v.id}>
              <div><strong>{v.name}</strong><div className="av-note">{country(v.country)}</div></div>
              <Select size="sm" disabled={!writable} ariaLabel={t('Правило для ', 'Rule for ') + v.name}
                value={override(draft, v.id) ?? 'inherit'}
                options={[
                  { value: 'inherit', label: required(draft, v) ? t('Страна · Обязательно', 'Country · Required') : t('Страна · Статистика', 'Country · Statistics') },
                  { value: 'required', label: label('required') },
                  { value: 'statistics', label: label('statistics') },
                ]}
                onChange={value => {
                  const overrides = { ...draft.overrides };
                  if (value === 'inherit') delete overrides[v.id];
                  else if (value === 'statistics' || value === 'required') overrides[v.id] = value;
                  setDraft({ ...draft, overrides });
                }} />
            </div>)}
          {!shown.length && <span className="av-note">{t('Подходящих нод нет.', 'No matching peers.')}</span>}
        </div>
        {shown.length > limit && <Button type="button" variant="outline" onClick={() => setLimit(limit + 20)}>{t('Показать ещё', 'Show more')}</Button>}
        {manage && report.can_manage && <div className="av-line">
          <Button type="button" variant="ghost" leftIcon={<RotateCcw size={15} />} disabled={!writable}
            onClick={() => setDraft({ mode: 'all', countries: [], overrides: {} })}>{t('Сбросить правила', 'Reset rules')}</Button>
          <div className="av-group">
            <Button type="button" variant="outline" disabled={busy} onClick={close}>{t('Отмена', 'Cancel')}</Button>
            <Button type="button" disabled={!writable || invalid || same(report.policy, draft)} loading={busy}
              onClick={() => request(draft)}>{t('Сохранить', 'Save')}</Button>
          </div>
        </div>}
      </div>}
    </section>
  );
}