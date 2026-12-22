import { useEffect, useRef, useState } from 'react';
import { useText } from '@/lib/state';
import { Button } from '../button';
import s from './host-comparison.module.css';

type Flow = {
  id: string;
  project_id: string;
  active_version_id: string;
  members: { node_id: string; node_name: string }[];
};
type Text = ReturnType<typeof useText>;
type Status = 'match' | 'different' | 'unknown';
const labels = {
  address: ['Адрес', 'Address'],
  port: ['Порт', 'Port'],
  sni: ['SNI (TLS)', 'SNI (TLS)'],
  host: ['Заголовок Host транспорта', 'Transport Host header'],
  profile_uuid: ['UUID профиля', 'Profile UUID'],
  inbound_uuid: ['UUID входа', 'Inbound UUID'],
  hidden: ['Скрыт', 'Hidden'],
  disabled: ['Отключён', 'Disabled'],
} as const;
type Field = { name: keyof typeof labels; status: Status; expected?: string; actual?: string };
function fieldName({ name }: Field, t: Text) {
  const [ru, en] = labels[name];
  return t(ru, en);
}
type Host = { uuid: string; node_id: string; role: 'standard'; status: Status | 'missing'; fields: Field[] };
type Report = {
  project_id: string;
  flow_id: string;
  version_id: string;
  version_number: number;
  checked_at: string;
  status: Status;
  hosts: Host[];
};

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const identifier = /^[a-zA-Z0-9_-]{1,80}$/;
function validField({ name, expected, actual, status }: Field) {
  if (typeof name !== 'string' || !Object.hasOwn(labels, name)) return false;
  for (const value of [expected, actual]) {
    if (value === undefined) continue;
    if (typeof value !== 'string') return false;
    if (value === '' && (name === 'sni' || name === 'host')) continue;
    if (name === 'hidden' || name === 'disabled') {
      if (value !== 'true' && value !== 'false') return false;
    } else if (name === 'profile_uuid' || name === 'inbound_uuid') {
      if (!uuid.test(value)) return false;
    } else if (name === 'port') {
      if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > 65535) return false;
    } else if (!/^[a-zA-Z0-9.:\[\]-]{1,259}$/.test(value)) return false;
  }
  return (
    status ===
    (expected === undefined || actual === undefined ? 'unknown' : expected === actual ? 'match' : 'different')
  );
}

function summary(items: { status: Host['status'] }[]): Status {
  if (items.some((x) => x.status === 'different' || x.status === 'missing')) return 'different';
  return !items.length || items.some((x) => x.status === 'unknown') ? 'unknown' : 'match';
}

// A partial response must never produce an all-clear, even if its status says "match".
function validReport(data: Report, row: Flow) {
  if (
    data?.project_id !== row.project_id ||
    data.flow_id !== row.id ||
    data.version_id !== row.active_version_id ||
    !Number.isSafeInteger(data.version_number) ||
    data.version_number <= 0 ||
    typeof data.checked_at !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(data.checked_at) ||
    !Number.isFinite(Date.parse(data.checked_at)) ||
    !Array.isArray(data.hosts) ||
    data.hosts.length > 64
  )
    return false;
  const seen = new Set<string>();
  for (const h of data.hosts) {
    if (
      h?.role !== 'standard' ||
      typeof h.uuid !== 'string' ||
      !uuid.test(h.uuid) ||
      seen.has(h.uuid) ||
      typeof h.node_id !== 'string' ||
      (h.node_id && !identifier.test(h.node_id)) ||
      !Array.isArray(h.fields) ||
      h.fields.length !== Object.keys(labels).length ||
      !h.fields.every((f) => f && validField(f)) ||
      new Set(h.fields.map((f) => f.name)).size !== h.fields.length
    )
      return false;
    seen.add(h.uuid);
    if (h.status === 'missing' ? h.fields.some((f) => f.actual !== undefined) : h.status !== summary(h.fields))
      return false;
  }
  return data.status === summary(data.hosts);
}

function failure(code: number, t: Text) {
  switch (code) {
    case 401:
    case 403:
      return t('Нет доступа к Flow или Remnawave.', 'No access to the Flow or Remnawave.');
    case 404:
      return t('Flow не найден. Обновите список.', 'Flow not found. Refresh the list.');
    case 409:
      return t(
        'Версия или привязки изменились либо не подтверждены. Обновите список Flow.',
        'The version or bindings changed or could not be verified. Refresh the Flow list.',
      );
    case 413:
      return t('Слишком много Host для одной проверки.', 'Too many Hosts for one check.');
    case 429:
      return t('Проверка уже выполняется. Повторите позже.', 'A check is already running. Try again later.');
    case 502:
    case 503:
      return t('Свежие данные недоступны. Повторите позже.', 'Current data is unavailable. Try again later.');
    case 408:
      return t(
        'Проверка не завершилась за 15 секунд. Повторите позже.',
        'The check timed out after 15 seconds. Try again later.',
      );
    default:
      return t('Не удалось проверить Host. Повторите попытку.', 'Could not verify Hosts. Try again.');
  }
}

function value(field: Field, side: 'expected' | 'actual', t: Text) {
  const { name } = field;
  const text = field[side];
  if (text === undefined)
    return side === 'actual'
      ? t('Нет данных Remnawave', 'No data from Remnawave')
      : t('Нет данных версии', 'No version data');
  if (text === '') return t('Без переопределения', 'No override');
  if (name === 'hidden' || name === 'disabled') return text === 'true' ? t('Да', 'Yes') : t('Нет', 'No');
  return <bdi>{text}</bdi>;
}

const tone = { different: 'warn', missing: 'crit', match: 'ok', unknown: 'muted' };
const rank = { missing: 0, different: 1, unknown: 2, match: 3 };

function ComparisonResult({ report, row }: { report: Report; row: Flow }) {
  const t = useText();
  const status = {
    different: t('Есть отличия', 'Differences found'),
    missing: t('Host не найден в Remnawave', 'Host missing in Remnawave'),
    match: t('Совпадает', 'Match'),
    unknown: t('Недостаточно данных', 'Insufficient data'),
  };
  return (
    <>
      <div className={s.line} role="status">
        <strong data-tone={tone[report.status]}>{status[report.status]}</strong>
        <span>
          Flow v{report.version_number} · Host × {report.hosts.length}
        </span>
        <time dateTime={report.checked_at}>
          {new Date(report.checked_at).toLocaleString(t('ru-RU', 'en-GB'))}
        </time>
      </div>
      {!report.hosts.length && (
        <p>
          {t(
            'У версии нет подтверждённых привязок к UUID Host. Сравнение не выполнено.',
            'This version has no confirmed Host UUID bindings. No comparison was made.',
          )}
        </p>
      )}
      {report.hosts
        .slice()
        .sort((a, b) => rank[a.status] - rank[b.status])
        .map((host) => {
          const node = row.members.find((m) => m.node_id === host.node_id)?.node_name;
          const matches = host.fields.filter((f) => f.status === 'match').length;
          const total = host.fields.length;
          const unknownHost = host.fields.some((f) => f.name === 'host' && f.expected === undefined);
          const changes = host.fields.filter((f) => f.status === 'different').map((f) => fieldName(f, t));
          return (
            <details className={s.host} key={host.uuid}>
              <summary>
                <strong>{node || host.uuid}</strong>
                <span data-tone={tone[host.status]}>{status[host.status]}</span>
                <span>{t(`Совпало ${matches} из ${total} полей`, `${matches} of ${total} fields match`)}</span>
                {!!changes.length && <span>{changes.join(' · ')}</span>}
                {unknownHost && (
                  <small>
                    {t(
                      'В этой версии Flow нельзя подтвердить ожидаемое значение транспортного Host.',
                      'The expected transport Host header cannot be verified for this Flow version.',
                    )}
                  </small>
                )}
              </summary>
              {node && <div className={s.uuid}>UUID Host · {host.uuid}</div>}
              <dl>
                {host.fields.map((f) => (
                  <div key={f.name} className={s.field} data-state={f.status}>
                    <dt>
                      {fieldName(f, t)}
                      {f.status === 'different' && (
                        <small data-tone="warn">{t('Отличается', 'Different')}</small>
                      )}
                    </dt>
                    <dd>
                      <small>Flow v{report.version_number}</small>
                      {value(f, 'expected', t)}
                    </dd>
                    <dd>
                      <small>Remnawave</small>
                      {value(f, 'actual', t)}
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          );
        })}
    </>
  );
}

// FlowDetails keys this component by session, tab, project, Flow and active version.
export function HostComparison({ row }: { row: Flow }) {
  const t = useText();
  const current = useRef<AbortController | null>(null);
  const [result, setResult] = useState<Report | number | 'pending' | null>(null);
  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    [],
  );

  async function check() {
    if (current.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;
    setResult('pending');
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const project = row.project_id;
      if (
        !project ||
        !identifier.test(row.id) ||
        !row.active_version_id ||
        sessionStorage.getItem('axo.workspace') !== project
      )
        return setResult(409);
      const response = await fetch(
        '/api/v1/flow-tools/local-reality/' + encodeURIComponent(row.id) + '/hosts',
        {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'X-Axottle-Action': 'flow-tools',
            'X-Axottle-Project': project,
          },
          body: '{}',
        },
      );
      signal.throwIfAborted();
      if (response.status !== 200) return setResult(response.status);
      const report: Report = await response.json();
      signal.throwIfAborted();
      if (sessionStorage.getItem('axo.workspace') !== project || report?.version_id !== row.active_version_id) {
        return setResult(409);
      }
      setResult(validReport(report, row) ? report : 0);
    } catch {
      if (current.current === controller) setResult(signal.aborted ? 408 : 0);
    } finally {
      clearTimeout(timer);
      if (current.current === controller) current.current = null;
    }
  }

  return (
    <div className={s.wrap} data-host-comparison>
      <div className={s.line}>
        <Button
          type="button"
          className={s.trigger}
          variant="outline"
          size="sm"
          loading={result === 'pending'}
          onClick={check}
        >
          {result === 'pending'
            ? t('Проверяем Host…', 'Checking Hosts…')
            : t('Проверить опубликованные Host', 'Check published Hosts')}
        </Button>
        <p>
          {t(
            'Сверка Remnawave с опубликованной версией Flow. Клиентская подписка не проверяется.',
            'Compares Remnawave with the published Flow version. The client subscription is not checked.',
          )}
        </p>
      </div>
      {typeof result === 'number' && <p role="alert">{failure(result, t)}</p>}
      {result !== null && typeof result === 'object' && <ComparisonResult report={result} row={row} />}
    </div>
  );
}
