import React, { useState } from 'react';
import { Button } from '@/components/new/button';
import { Dialog } from '@/components/new/dialog';
import { Input, FormField as Field } from '@/components/new/input';
import { Select } from '@/components/new/select';
import { Checkbox } from '@/components/new/controls';
import { useText } from '@/lib/state';
import {
  resourceTitle,
  validPort,
  nextPort,
  needsCredentials,
  paths,
  listenersOf,
  portOf,
  connections,
} from './resources.mjs';

const listener = (port) => ({ id: crypto.randomUUID(), bind_address: '0.0.0.0', port });
const fresh = (kind) =>
  kind === 'pool'
    ? { pool: { members: [], balance: 'leastconn' } }
    : kind === 'instance'
      ? { instance: { node_id: '', address: '', listeners: [listener(443)] } }
      : null;
export function ResourceForm({ data, api, item, close, saved, onGroupCreated }) {
  const { id, kind, version } = item;
  const t = useText(),
    pending = React.useRef(false);
  const proxy = kind === 'proxy';
  const [form, set] = useState(() => ({
    name: item.name || '',
    address: item.address || '',
    port: item.port || 1080,
    proxy_type: item.proxy_type || 'socks',
    group_id: item.group_id || '',
    enabled: item.enabled ?? true,
    spec: item.spec ? structuredClone(item.spec) : fresh(kind),
  }));
  const [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [groupName, setGroup] = useState(null);
  const patch = (partial) => set((old) => ({ ...old, ...partial }));
  const ins = form.spec?.instance,
    pool = form.spec?.pool;
  const changeInstance = (p) => patch({ spec: { ...form.spec, instance: { ...ins, ...p } } });
  const changePool = (p) => patch({ spec: { ...form.spec, pool: { ...pool, ...p } } });
  const choices = data.groups.map((g) => ({ label: g.name, value: g.id }));
  if (form.group_id && !data.groups.some((g) => g.id === form.group_id))
    choices.push({ value: form.group_id, label: t('Группа недоступна', 'Group unavailable') });
  async function perform(task) {
    if (pending.current) return;
    pending.current = true;
    fail('');
    lock(true);
    try {
      await task();
    } catch (e) {
      if (e.name !== 'AbortError')
        fail(
          e.name === 'TimeoutError'
            ? t(
                'Нет подтверждения. Обновите список перед повтором.',
                'Operation not confirmed. Refresh before retrying.',
              )
            : e.message,
        );
    } finally {
      pending.current = false;
      lock(false);
    }
  }
  async function createGroup() {
    const g = await api.post(paths.groups, { name: groupName.trim() }, { timeout: 20000 });
    if (!g?.id || !g.name)
      throw Error(t('Создание группы не подтверждено.', 'Group creation not confirmed.'));
    onGroupCreated(g);
    patch({ group_id: g.id });
    setGroup(null);
  }
  async function save() {
    const { name, spec, ...values } = form;
    const body = {
      name: name.trim(),
      version,
      ...(proxy ? { ...values, address: values.address.trim() } : { spec, kind }),
    };
    const url = proxy ? paths.proxies : paths.resources;
    const timeout = { timeout: 20000 };
    const result = id
      ? await api.put(url + '/' + encodeURIComponent(id), body, timeout)
      : await api.post(url, body, timeout);
    if (!result?.id || (id && result.id !== id))
      throw Error(
        t('Панель не подтвердила сохранение. Обновите список.', 'Save not confirmed. Refresh the list.'),
      );
    await saved({ id: result.id, kind });
  }
  const missing = pool ? connections(form, data.resources).filter((x) => !x.port) : [];
  const extraPort = ins && nextPort(ins.listeners || []);
  const reason = proxy
    ? !form.address.trim() || !validPort(form.port)
      ? t('Введите адрес и порт от 1 до 65535.', 'Enter an address and port between 1 and 65535.')
      : !!form.username !== !!form.password || (!form.username && needsCredentials(item, form))
        ? t(
            'Укажите логин и пароль вместе. При смене сервера введите их заново.',
            'Provide both credentials. Enter them again after changing the server.',
          )
        : ''
    : ins
      ? !ins.node_id || !ins.address?.trim()
        ? t('Выберите ноду и проверьте адрес.', 'Choose a node and verify the address.')
        : !ins.listeners?.length || ins.listeners.some((l) => !validPort(portOf(l)))
          ? t('Проверьте порты. Допустимы значения от 1 до 65535.', 'Ports must be between 1 and 65535.')
          : ''
      : !pool?.members.length || missing.length
        ? t('Выберите доступных участников пула.', 'Choose available pool members.')
        : '';
  const canSave = form.name.trim() && groupName === null && !reason;

  return (
    <Dialog
      open
      title={resourceTitle(kind, t)}
      onClose={() => !busy && close()}
      footer={
        <div className="flex flex-wrap gap-3">
          <Button disabled={busy || !canSave} onClick={() => perform(save)}>
            {t('Сохранить', 'Save')}
          </Button>
          <Button disabled={busy} variant="outline" onClick={close}>
            {t('Закрыть', 'Close')}
          </Button>
        </div>
      }
    >
      <fieldset disabled={busy} className="grid gap-4 min-w-0 [overflow-wrap:anywhere]">
        <Field label={t('Название', 'Name')}>
          <Input value={form.name} onChange={(e) => patch({ name: e.target.value })} />
        </Field>
        {proxy ? (
          <>
            <Field label={t('Группа', 'Group')}>
              <Select
                ariaLabel={t('Группа', 'Group')}
                disabled={!!data.errors.groups}
                value={form.group_id}
                options={[{ value: '', label: t('Без группы', 'Ungrouped') }, ...choices]}
                onChange={(group_id) => patch({ group_id })}
              />
            </Field>
            {data.errors.groups ? (
              <p>
                {t(
                  'Группы не загрузились. Текущая привязка сохранится.',
                  'Groups could not be loaded. The current group is retained.',
                )}
              </p>
            ) : groupName === null ? (
              <Button size="sm" variant="outline" onClick={() => setGroup('')}>
                {t('Новая группа', 'New group')}
              </Button>
            ) : (
              <div className="space-y-2">
                <Field label={t('Название группы', 'Group name')}>
                  <Input value={groupName} onChange={(e) => setGroup(e.target.value)} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!groupName.trim() || busy}
                    onClick={() => perform(createGroup)}
                  >
                    {t('Создать группу', 'Create group')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setGroup(null)}>
                    {t('Отмена', 'Cancel')}
                  </Button>
                </div>
              </div>
            )}
            <Field label={t('Протокол', 'Protocol')}>
              <Select
                ariaLabel={t('Протокол', 'Protocol')}
                value={form.proxy_type}
                options={[
                  { value: 'socks', label: 'SOCKS5' },
                  { value: 'http', label: 'HTTP' },
                ]}
                onChange={(proxy_type) => patch({ proxy_type })}
              />
            </Field>
            {['address', 'port', 'username', 'password'].map((k, i) => (
              <Field
                key={k}
                label={
                  [t('Адрес', 'Address'), t('Порт', 'Port'), t('Логин', 'Username'), t('Пароль', 'Password')][
                    i
                  ]
                }
              >
                <Input
                  value={form[k] ?? ''}
                  autoComplete="off"
                  type={['text', 'number', 'text', 'password'][i]}
                  onChange={(e) => patch({ [k]: i === 1 ? Number(e.target.value) : e.target.value })}
                />
              </Field>
            ))}
            {item.has_credentials && (
              <p>
                {t(
                  'Для того же адреса и протокола оставьте логин и пароль пустыми, чтобы сохранить данные.',
                  'Keep both credentials blank to retain them for the same address, port and protocol.',
                )}
              </p>
            )}
            <Checkbox
              label={t('Включён', 'Enabled')}
              checked={form.enabled}
              onChange={(enabled) => patch({ enabled })}
            />
          </>
        ) : ins ? (
          <>
            <Field label={t('Нода', 'Node')}>
              <Select
                ariaLabel={t('Нода', 'Node')}
                value={ins.node_id}
                disabled={!!id}
                options={data.nodes.map((n) => ({ value: n.id, label: n.name }))}
                onChange={(node_id) =>
                  changeInstance({ node_id, address: data.nodes.find((n) => n.id === node_id)?.ip || '' })
                }
              />
            </Field>
            <Field label={t('Адрес сервера', 'Server address')}>
              <Input value={ins.address} onChange={(e) => changeInstance({ address: e.target.value })} />
            </Field>
            {(ins.listeners || []).map((l, i) => (
              <div key={l.id} className="grid gap-2 sm:grid-cols-2">
                {['bind_address', 'port', 'max_connections'].map((k, n) => (
                  <Field
                    key={k}
                    label={
                      [
                        t('Слушать на', 'Bind address'),
                        t('Порт', 'Port'),
                        t('Лимит соединений', 'Connection limit'),
                      ][n]
                    }
                  >
                    <Input
                      type={n ? 'number' : 'text'}
                      min={n === 1 ? 1 : 0}
                      max={n === 1 ? 65535 : undefined}
                      value={l[k] ?? (n === 1 ? l.listen_port : n === 0 ? '0.0.0.0' : 0)}
                      onChange={(e) =>
                        changeInstance({
                          listeners: ins.listeners.map((v, j) =>
                            j === i
                              ? {
                                  ...v,
                                  ...(n === 1 ? { listen_port: undefined } : {}),
                                  [k]: n ? Number(e.target.value) : e.target.value,
                                }
                              : v,
                          ),
                        })
                      }
                    />
                  </Field>
                ))}
                {ins.listeners.length > 1 && (
                  <Button
                    variant="ghost"
                    onClick={() => changeInstance({ listeners: ins.listeners.filter((v) => v !== l) })}
                  >
                    {t('Убрать порт', 'Remove port')}
                  </Button>
                )}
              </div>
            ))}
            <Button
              variant="outline"
              disabled={!extraPort}
              onClick={() => changeInstance({ listeners: [...(ins.listeners || []), listener(extraPort)] })}
            >
              {t('Добавить порт', 'Add port')}
            </Button>
          </>
        ) : (
          <>
            <Field label={t('Балансировка', 'Balancing')}>
              <Select
                ariaLabel={t('Балансировка', 'Balancing')}
                value={pool.balance || 'leastconn'}
                options={['roundrobin', 'leastconn', 'source', 'first', 'random', 'static-rr'].map(
                  (value) => ({ value, label: value }),
                )}
                onChange={(balance) => changePool({ balance })}
              />
            </Field>
            <p>
              {t('Выберите один порт на каждой участвующей ноде.', 'Select one port per participating node.')}
            </p>
            {missing.map(({ member, item: target }, i) => (
              <div key={i} role="alert">
                {target?.name || t('Сервер', 'Server')} · {t('порт недоступен', 'port unavailable')}
                <Button
                  variant="ghost"
                  onClick={() => changePool({ members: pool.members.filter((m) => m !== member) })}
                >
                  {t('Убрать связь', 'Unlink')}
                </Button>
              </div>
            ))}
            {!data.resources.some((r) => listenersOf(r).length) && (
              <p>
                {t('Сначала добавьте сервер HAProxy с портом.', 'Add an HAProxy server with a port first.')}
              </p>
            )}
            {data.resources.flatMap((r) =>
              listenersOf(r).map((l) => {
                const chosen = pool.members.find((m) => m.instance_id === r.id && m.listener_id === l.id);
                return (
                  <div key={r.id + '/' + l.id} className="flex flex-wrap items-center justify-between gap-2">
                    <Checkbox
                      label={r.name + ' · TCP ' + portOf(l)}
                      checked={!!chosen}
                      onChange={() =>
                        changePool({
                          members: chosen
                            ? pool.members.filter((m) => m !== chosen)
                            : [...pool.members, { instance_id: r.id, listener_id: l.id, weight: 1 }],
                        })
                      }
                    />
                    {chosen && (
                      <Checkbox
                        label={t('Резерв', 'Backup')}
                        ariaLabel={t('Резерв · ', 'Backup · ') + r.name}
                        checked={!!chosen.backup}
                        onChange={(backup) =>
                          changePool({
                            members: pool.members.map((m) => (m === chosen ? { ...m, backup } : m)),
                          })
                        }
                      />
                    )}
                  </div>
                );
              }),
            )}
          </>
        )}
        <p className="text-sm text-[var(--axo-text-muted)]">
          {t(
            'Изменения попадут в опубликованные конфигурации при следующем применении Flow.',
            'Changes take effect on the next deployment of this flow.',
          )}
        </p>
        {reason && (
          <p role="status" className="text-sm text-[var(--axo-status-warn)]">
            {reason}
          </p>
        )}
        {error && (
          <p className="text-sm text-[var(--axo-status-crit)]" role="alert">
            {error}
          </p>
        )}
      </fieldset>
    </Dialog>
  );
}
