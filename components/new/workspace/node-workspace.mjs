export function validNode(row, project, id) {
  return (
    typeof row?.id === 'string' &&
    !!row.id &&
    row.id !== '.' &&
    row.id !== '..' &&
    (!id || row.id === id) &&
    row.project_id === project &&
    typeof row.name === 'string' &&
    [
      'display_name',
      'ip',
      'domain',
      'notes',
      'city',
      'country_code',
      'country_name',
      'management_mode',
      'status',
    ].every((k) => row[k] == null || typeof row[k] === 'string') &&
    (row.memberships == null ||
      (Array.isArray(row.memberships) && row.memberships.every((m) => typeof m?.id === 'string')))
  );
}
export function readDirectory(data, project) {
  const rows = data?.items ?? data?.nodes;
  if (
    !Array.isArray(rows) ||
    !rows.every((r) => validNode(r, project)) ||
    new Set(rows.map((r) => r.id)).size !== rows.length
  )
    throw Error();
  return { items: rows };
}
export function isAddress(value) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(value))
    return value.split('.').every((p) => Number(p) <= 255 && String(+p) === p);
  if (!value.includes(':') || !/^[a-fA-F0-9:.]+$/.test(value)) return false;
  try {
    return new URL('http://[' + value + ']/').hostname.startsWith('[');
  } catch {
    return false;
  }
}
export function newNode(values, t) {
  const name = values.name.trim(),
    ip = values.ip.trim(),
    domain = values.domain.trim().toLowerCase();
  if (!name || name.length > 120) return { error: t('Укажите название ноды.', 'Enter a node name.') };
  if (!isAddress(ip))
    return { error: t('Проверьте адрес IPv4 или IPv6.', 'Enter a valid IPv4 or IPv6 address.') };
  if (
    domain &&
    (domain.length > 253 ||
      domain.split('.').some((p) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)))
  )
    return {
      error: t('Укажите домен без протокола и порта.', 'Enter the domain without a protocol or port.'),
    };
  return {
    body: { name, ip, domain, country_code: values.country, management_mode: 'axottle_managed' },
  };
}
export function removalPreview(value, id) {
  return (
    value?.id === id &&
    typeof value.name === 'string' &&
    value.name.trim() !== '' &&
    ['address', 'remote_id', 'remote_name', 'remote_address', 'remote_blocker'].every(
      (k) => typeof value[k] === 'string',
    ) &&
    Array.isArray(value.blockers) &&
    value.blockers.every((b) => typeof b === 'string') &&
    typeof value.agent === 'boolean'
  );
}
export function removalBody(preview, choice, input, can) {
  if (
    !preview ||
    preview.blockers.length ||
    !can('nodes.delete') ||
    !can('nodes.view') ||
    input !== preview.name
  )
    return;
  if (
    choice !== 'local' &&
    (choice !== 'both' || !preview.remote_id || preview.remote_blocker || !can('remnawave.manage'))
  )
    return;
  const { address, remote_id, remote_name, remote_address } = preview;
  return { confirm_name: input, address, remote_id, remote_name, remote_address };
}
export function nodeFields(row) {
  const country = row.country_code || row.location?.country_code;
  return {
    display_name: row.display_name || '',
    city: row.city || '',
    country_code: typeof country === 'string' ? country.toUpperCase() : '',
    notes: row.notes || '',
  };
}
export function nodeChanges(base, fields) {
  const changes = {};
  for (const [k, v] of Object.entries(nodeFields(base)))
    if (fields[k].trim() !== v.trim()) changes[k] = fields[k].trim();
  return changes;
}
export function unavailable(e, t) {
  if ([401, 403].includes(e?.status))
    return t(
      'Доступ к этому действию отозван. Проверьте права в проекте.',
      'Access denied. Check your project permissions.',
    );
  if (e?.status === 404)
    return t('Запись не найдена в этом проекте.', 'Record not found in this project.');
  if (e?.status === 409)
    return t(
      'Данные изменились. Обновите их и проверьте ещё раз.',
      'The data changed. Refresh and check it again.',
    );
  return t(
    'Нет подтверждения от панели. Обновите данные перед повтором.',
    'No confirmation from the panel. Refresh before retrying.',
  );
}
