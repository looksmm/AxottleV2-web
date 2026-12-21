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
  check(Array.isArray(data?.connections));
  const rows = data.connections.filter((c) => c?.project_id === project);
  check(rows.length <= 1 && (rows.length || !data.connections.length));
  const item = rows[0];
  if (!item) return { manage: data.can_manage === true };
  check(item.id && item.revision);
  const details = await get('remnawave/connections/' + encodeURIComponent(item.id) + '/overview');
  if (
    details?.connection_id !== item.id ||
    details.project_id !== project ||
    details.revision !== item.revision ||
    !details.dependencies
  )
    throw Object.assign(new Error('changed'), { status: 409 });
  return { item, details, manage: data.can_manage === true };
}
export function connectionDraft(form, item) {
  const name = form.get('name')?.trim();
  const api_url = form.get('api_url')?.trim().replace(/\/+$/, '');
  const api_token = form.get('token')?.trim();
  if (!name || !api_url || (!api_token && api_url !== item?.api_url)) return null;
  return { name, api_url, api_token, ...(item ? { revision: item.revision } : {}) };
}
