// Display only known error categories. Replies from upstream systems may contain secrets.
export function problem(t, status, action) {
  if (status === 401) return t('Сессия истекла. Войдите заново.', 'Session expired. Sign in again.');
  if (status === 403)
    return t(
      'Доступ закрыт. Проверьте права и данные подтверждения.',
      'Access denied. Check your permissions and confirmation details.',
    );
  if (status === 409 || status === 404)
    return t(
      'Данные изменились или операция недоступна. Обновите список перед повтором.',
      'The data changed or the operation is unavailable. Refresh before retrying.',
    );
  if (action === 'test')
    return t(
      'API не подтвердил доступ. Проверьте адрес, токен и права на сквады.',
      'API access failed. Check the URL, token and squad permissions.',
    );
  if (status === 400 || status === 422) return t('Проверьте введённые данные.', 'Check the supplied values.');
  if (status === 429)
    return t('Слишком много запросов. Повторите позже.', 'Too many requests. Try again later.');
  return action === 'read'
    ? t(
        'Не удалось получить свежие данные. Обновите список.',
        'Could not load current data. Refresh the list.',
      )
    : t(
        'Результат не подтверждён. Сначала обновите список и проверьте состояние.',
        'Result unconfirmed. Refresh and check the current state before retrying.',
      );
}
export function archiveIssue(t, code) {
  return (
    {
      permission: t('Недостаточно прав.', 'Insufficient permissions.'),
      createdb: t('Для отдельной базы требуется право CREATEDB.', 'A separate database requires CREATEDB.'),
      pg_dump: t('На сервере нужен pg_dump.', 'The server needs pg_dump.'),
      pg_restore: t('На сервере нужен pg_restore.', 'The server needs pg_restore.'),
      archive_storage: t(
        'Проверьте каталог данных и ключ установки.',
        'Check the data directory and installation key.',
      ),
      postgres_uri: t('Нужен адрес PostgreSQL в формате URI.', 'A PostgreSQL connection URI is required.'),
    }[code] || t('Проверьте права и настройки PostgreSQL.', 'Check permissions and PostgreSQL settings.')
  );
}
export function date(t, value) {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return new Date(value).toLocaleString(t('ru-RU', 'en-GB'), { dateStyle: 'medium', timeStyle: 'short' });
}
export function size(t, bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return '—';
  const unit = bytes >= 1048576 ? 1048576 : bytes >= 1024 ? 1024 : 1;
  return (
    (bytes / unit).toLocaleString(t('ru-RU', 'en-GB'), { maximumFractionDigits: 2 }) +
    ' ' +
    (unit === 1 ? t('Б', 'B') : unit === 1024 ? t('КиБ', 'KiB') : t('МиБ', 'MiB'))
  );
}
export function check(value) {
  if (!value) throw new Error('incomplete response');
}
export function decodeList(kind, body) {
  const rows = body?.[kind];
  check(Array.isArray(rows) && rows.every((r) => typeof r?.id === 'string' && r.id));
  if (kind === 'keys')
    return rows.map(({ id, label, created_at, expires_at, last_used_at }) => ({
      id,
      label,
      created_at,
      expires_at,
      last_used_at,
    }));
  return rows;
}
export async function connectionSnapshot(project, get) {
  const data = await get('remnawave/connections');
  check(Array.isArray(data?.connections) && data.ok !== false && (!data.project || data.project === project));
  const rows = data.connections.filter((c) => c?.project_id === project);
  check(rows.length <= 1 && (rows.length || !data.connections.length));
  const item = rows[0];
  if (!item) return { manage: data.can_manage === true };
  check(typeof item.id === 'string' && item.id && typeof item.revision === 'string' && item.revision);
  const details = await get('remnawave/connections/' + encodeURIComponent(item.id) + '/overview');
  if (
    details?.connection_id !== item.id ||
    details.project_id !== project ||
    details.revision !== item.revision ||
    details.ok === false ||
    !details.dependencies ||
    typeof details.dependencies !== 'object' ||
    Array.isArray(details.dependencies)
  )
    throw Object.assign(new Error('changed'), { status: 409 });
  for (const count of [details.snapshot_nodes, details.total_users, ...Object.values(details.dependencies)]) {
    check(count === undefined || validCount(count));
  }
  check((item.name === undefined || typeof item.name === 'string') && typeof item.api_url === 'string');
  if (details.can_remove === true) {
    check(typeof item.name === 'string' && item.name.length > 0);
    check(
      ['nodes', 'agents', 'pages', 'flows', 'services', 'backups'].every(
        (key) => details.dependencies[key] === 0,
      ),
    );
  } else check(details.can_remove === false || details.can_remove === undefined);
  return { item, details, manage: data.can_manage === true && details.can_manage !== false };
}
const validCount = (n) => Number.isSafeInteger(n) && n >= 0;
const resources = [
  ['/api/nodes', 'nodes_count', 'nodes'],
  ['/api/config-profiles', 'config_profiles_count', 'profiles'],
  ['/api/internal-squads', 'squads_count', 'squads'],
];

export function connectionResult(action, item, value, code = value?.code) {
  const { ok, status, connection_id } = value || {};
  check((ok === true && status === 'connected') || (ok === false && ['error', 'partial'].includes(status)));
  const result = { id: item.id, action, status };
  if (value.revision !== undefined) {
    check(typeof value.revision === 'string' && value.revision.length > 0);
    result.revision = value.revision;
  }
  if (!ok) result.code = code;
  if (action === 'test') {
    check(status !== 'partial' && (connection_id === undefined || connection_id === item.id));
    return result;
  }
  check(action === 'sync' && connection_id === item.id);
  const failed = value.failed_resources === undefined && ok ? [] : value.failed_resources;
  check(Array.isArray(failed) && failed.length <= resources.length);
  check(
    ok ? failed.length === 0 : status === 'partial' ? [1, 2].includes(failed.length) : failed.length === 3,
  );
  check(value.snapshot_saved === undefined || value.snapshot_saved === ok);
  result.saved = ok || value.snapshot_saved;
  result.counts = {};
  let missing = 0;
  for (const [path, field, key] of resources) {
    if (failed.includes(path)) {
      check(value[field] === undefined);
      missing++;
      result.counts[key] = null;
    } else {
      check(validCount(value[field]));
      result.counts[key] = value[field];
    }
  }
  check(missing === failed.length);
  return result;
}

export function connectionCause(t, code) {
  switch (code) {
    case 'remnawave.unauthorized':
      return t(
        'Remnawave отклонил запрос. Проверьте токен и его права.',
        'Remnawave denied access. Check the token and its permissions.',
      );
    case 'remnawave.invalid_response':
      return t(
        'Ответ API неполный или неверного формата. Проверьте адрес и версию панели.',
        'The API returned incomplete or invalid data. Check the URL and panel version.',
      );
    case 'remnawave.timeout':
      return t(
        'Remnawave не ответил вовремя. Проверьте доступность панели.',
        'Remnawave timed out. Check panel availability.',
      );
    case 'remnawave.unavailable':
      return t(
        'Нет ответа от API. Проверьте адрес и доступность панели.',
        'The API is unavailable. Check the URL and panel availability.',
      );
    case 'remnawave.partial':
      return t(
        'Сбой затронул несколько запросов. Проверьте доступ к отмеченным разделам API.',
        'Several requests failed. Check access to the affected parts of the API.',
      );
    default:
      return t(
        'Проверьте адрес панели, токен и права на запрошенные данные.',
        'Check the panel URL, token and permissions for the requested data.',
      );
  }
}

export function sampleAge(t, value, now) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return null;
  const elapsed = now - time;
  if (elapsed < -60000) return t('Проверьте время', 'Check the clock');
  if (elapsed < 60000) return t('Менее минуты назад', 'Less than a minute ago');
  const [unit, ms] =
    elapsed < 3600000 ? ['minute', 60000] : elapsed < 86400000 ? ['hour', 3600000] : ['day', 86400000];
  return new Intl.RelativeTimeFormat(t('ru', 'en')).format(-Math.floor(elapsed / ms), unit);
}
export function connectionDraft(form, item) {
  const name = form.get('name')?.trim();
  const api_url = form.get('api_url')?.trim().replace(/\/+$/, '');
  const api_token = form.get('token')?.trim();
  if (!name || !api_url || (!api_token && api_url !== item?.api_url?.replace(/\/+$/, ''))) return null;
  if (!/^https?:\/\//i.test(api_url) || /[?#\s\\]/.test(api_url)) return null;
  try {
    const url = new URL(api_url);
    if (!url.hostname || url.username || url.password) return null;
  } catch {
    return null;
  }
  return { name, api_url, api_token, ...(item ? { revision: item.revision } : {}) };
}
