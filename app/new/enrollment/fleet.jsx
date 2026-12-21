'use client';
import { useState } from 'react';
import { Layers, Download, FileKey, History, Server } from 'lucide-react';
import { useSession, useText } from '@/lib/state';
import { usePresentation } from '@/lib/presentation';
import { Button } from '@/components/new/button';
import { Input } from '@/components/new/input';
import { StatusLabel } from '@/components/new/section-nav';
import { Dialog } from '@/components/new/dialog';
import { invitation, selected } from '@/components/new/operations/provision.cjs';
import { useProvision, local, projectActive } from '@/components/new/operations/provision';
import s from '@/components/new/operations/provision.module.css';
function download(file) {
  const url = URL.createObjectURL(new Blob([file.cloud_init], { type: 'text/yaml' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.node_id + '.yaml';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
export function FleetPanel({ inline = false }) {
  const { project, can } = useSession();
  const t = useText();
  const [open, set] = useState('');
  const enabled =
    usePresentation().workspace_tools === 'enabled' && project && can('nodes.view') && can('nodes.operate');
  if (!enabled) return null;
  if (inline) return <Fleet key={project.id} project={project.id} />;
  return (
    <>
      <Button
        variant="outline"
        type="button"
        leftIcon={<Layers size={16} aria-hidden />}
        onClick={() => set(project.id)}
      >
        {t('Массовая установка', 'Bulk enrollment')}
      </Button>
      {open === project.id && <Fleet key={open} project={open} close={() => set('')} />}
    </>
  );
}
function Fleet({ project, close }) {
  const t = useText();
  const { data, busy, ids, toggle, review, ask, submit, now, files, hide, feedback, controls } = useProvision(
    project,
    'fleet',
  );

  const [downloaded, setDownloaded] = useState([]);
  const chosen = selected(data, ids);
  const labels = {
    used: t('Подключена', 'Enrolled'),
    revoked: t('Отозван', 'Revoked'),
    expired: t('Истёк', 'Expired'),
    pending: t('Ожидает', 'Pending'),
  };
  const batches = new Map();
  for (const h of data?.history || []) {
    if (!batches.has(h.batch_id)) batches.set(h.batch_id, []);
    batches.get(h.batch_id).push(h);
  }
  function leave() {
    if (busy && review) return;
    if (review) return ask(null);
    if (
      files &&
      !confirm(
        t(
          'Закрыть окно? Скачать эти файлы повторно будет нельзя.',
          'Close this window? You cannot download these files again.',
        ),
      )
    )
      return;
    close?.();
  }
  function confirmBatch(e) {
    e.preventDefault();
    const input = new FormData(e.currentTarget);
    const payload = { password: input.get('password'), code: String(input.get('code') || '').trim() };
    if (!payload.password || busy) return;
    e.currentTarget.reset();
    setDownloaded([]);
    void submit(payload);
  }
  const content = (
    <div className={s.root} data-cloud-init="">
      <header className={s.line}>
        <h2 className={s.heading}>
          <FileKey size={18} aria-hidden />
          {t('Файлы cloud-init', 'Cloud-init files')}
        </h2>
        {controls}
      </header>
      {feedback}
      {files && (
        <section className={s.card} data-fleet-files="">
          <h3>
            {t('Скачать до ', 'Download by ')}
            {local(files.expires_at, t)}
          </h3>
          <p>
            {t(
              'Передайте файл только указанному серверу в поле User data. Каждый ключ одноразовый. Повторно файлы не выдаются.',
              'Use each file only in the matching server’s User data field. Keys are single use. Files cannot be retrieved later.',
            )}
          </p>
          {files.files.map((f) => (
            <div key={f.node_id} className={s.row}>
              <div>
                <strong>{f.name}</strong>
                <small>{f.node_id}.yaml</small>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                leftIcon={<Download size={16} aria-hidden />}
                onClick={() => {
                  if (Date.parse(files.expires_at) <= Date.now() || !projectActive(project)) {
                    hide();
                    return;
                  }
                  download(f);
                  setDownloaded((old) => [...new Set([...old, f.node_id])]);
                }}
              >
                {downloaded.includes(f.node_id)
                  ? t('Скачать ещё раз', 'Download again')
                  : t('Скачать', 'Download')}
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  t(
                    'Убрать файлы? Повторное скачивание будет недоступно.',
                    'Hide files? They cannot be downloaded again.',
                  ),
                )
              )
                hide();
            }}
          >
            {t('Скрыть файлы', 'Hide files')}
          </Button>
        </section>
      )}
      {data && (
        <>
          {!files && (
            <section className={s.card}>
              <header className={s.line}>
                <h3 className={s.heading}>
                  <Server size={18} aria-hidden />
                  {t('Доступные ноды', 'Available nodes')}
                </h3>
                <StatusLabel tone="muted">
                  {t('Выбрано', 'Selected')} · {ids.length} / 50
                </StatusLabel>
              </header>
              {!data.ready ? (
                <div role="alert" className={s.warning}>
                  {t(
                    'Выдача ключей недоступна. Проверьте публичный HTTPS-адрес панели в AXOTTLE_PUBLIC_URL и доступ к хранилищу.',
                    'Enrollment is unavailable. Check the public HTTPS address in AXOTTLE_PUBLIC_URL and access to credential storage.',
                  )}
                </div>
              ) : !data.nodes.length ? (
                <div className={s.note}>
                  {t(
                    'Нет свободных нод. Добавьте карточку или отзовите неиспользованный ключ. Ноды в режиме «Без агента» исключены.',
                    'No eligible nodes. Create a node or revoke an unused key. Agentless nodes are excluded.',
                  )}
                </div>
              ) : (
                <>
                  <p>
                    {t(
                      'Для каждой выбранной ноды панель выпустит отдельный ключ на один час.',
                      'The panel issues a separate one-hour key for each selected node.',
                    )}
                  </p>
                  {!review && (
                    <>
                      <div className={s.options}>
                        {data.nodes.map((n) => (
                          <label key={n.id} data-fleet-id={n.id} className={s.select}>
                            <input
                              type="checkbox"
                              checked={ids.includes(n.id)}
                              disabled={busy || (ids.length >= 50 && !ids.includes(n.id))}
                              onChange={(e) => toggle(n.id, e.target.checked)}
                            />
                            <span>
                              <strong>{n.name}</strong>
                              <small>{n.id}</small>
                            </span>
                          </label>
                        ))}
                      </div>
                      <Button type="button" disabled={busy || !chosen.length} onClick={() => ask('issue')}>
                        {t('Подготовить cloud-init', 'Prepare cloud-init')}
                      </Button>
                    </>
                  )}
                  {review === 'issue' && (
                    <form data-fleet-confirm="" className={s.confirm} onSubmit={confirmBatch}>
                      <strong>
                        {t('Выпустить ключи', 'Issue keys')} · {chosen.length}
                      </strong>
                      <p>{chosen.map((n) => n.name).join(' · ')}</p>
                      <label>
                        {t('Пароль панели', 'Panel password')}
                        <Input
                          name="password"
                          autoComplete="current-password"
                          type="password"
                          required
                          disabled={busy}
                        />
                      </label>
                      <label>
                        {t('Код 2FA, если включена', '2FA code, if enabled')}
                        <Input name="code" autoComplete="one-time-code" inputMode="numeric" disabled={busy} />
                      </label>
                      <div className={s.buttons}>
                        <Button type="button" variant="outline" disabled={busy} onClick={() => ask(null)}>
                          {t('Назад', 'Back')}
                        </Button>
                        <Button type="submit" loading={busy}>
                          {t('Подтвердить', 'Confirm')}
                        </Button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </section>
          )}
          <section className={s.card}>
            <h3 className={s.heading}>
              <History size={18} aria-hidden />
              {t('История ключей', 'Enrollment history')}
            </h3>
            {!batches.size && <p>{t('Ключей пока нет.', 'No keys issued yet.')}</p>}
            {[...batches].map(([id, rows]) => (
              <article key={id} className={s.group} data-fleet-batch={id}>
                <div className={s.line}>
                  <strong>
                    {t('До ', 'Expires ')}
                    {local(rows[0].expires_at, t)}
                  </strong>
                  <small>№ {id.slice(0, 8)}</small>
                </div>
                {rows.map((h, i) => {
                  const state = invitation(h, now);
                  return (
                    <div key={i} className={s.line}>
                      <span>{h.name}</span>
                      <StatusLabel tone={state === 'used' ? 'ok' : state === 'pending' ? 'warn' : 'muted'}>
                        {labels[state]}
                      </StatusLabel>
                    </div>
                  );
                })}
                {review?.batch_id === id ? (
                  <div className={s.confirm} data-fleet-confirm="">
                    <strong>
                      {t(
                        'Отозвать все неиспользованные ключи группы?',
                        'Revoke all unused keys in this batch?',
                      )}
                    </strong>
                    <div className={s.buttons}>
                      <Button type="button" variant="outline" disabled={busy} onClick={() => ask(null)}>
                        {t('Назад', 'Back')}
                      </Button>
                      <Button type="button" variant="danger" loading={busy} onClick={() => void submit()}>
                        {t('Отозвать', 'Revoke')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  rows.some((h) => invitation(h, now) === 'pending') && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy || !!review}
                      onClick={() => ask({ batch_id: id })}
                    >
                      {t('Отозвать неиспользованные', 'Revoke unused keys')}
                    </Button>
                  )
                )}
              </article>
            ))}
          </section>
        </>
      )}
    </div>
  );
  return close ? (
    <Dialog
      open
      title={t('Массовая установка · cloud-init', 'Bulk enrollment · cloud-init')}
      size="lg"
      onClose={leave}
    >
      {content}
    </Dialog>
  ) : (
    content
  );
}
