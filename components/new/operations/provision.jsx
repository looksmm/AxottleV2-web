'use client';
import { useEffect, useRef, useState } from 'react';
import { request } from '@/lib/api';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { RefreshCw } from 'lucide-react';
import {
  paired,
  sameProject,
  remaining,
  denied,
  uncertain,
  unchanged,
  releases,
  fleet,
  batch,
  invitation,
  selected,
  accepted,
} from './provision.cjs';
import s from './provision.module.css';
export function projectActive(project) {
  if (!project) return false;
  try {
    const saved = sessionStorage.getItem('axo.workspace');
    return !saved || saved === project;
  } catch {
    // Both entry points pass the active session project explicitly in the request header.
    return true;
  }
}
export function useProvision(project, type, edit = true) {
  const t = useText();
  const [data, set] = useState(null),
    [ids, choose] = useState([]),
    [review, ask] = useState(null);
  const [files, expose] = useState(null),
    [notice, note] = useState(''),
    [error, fail] = useState(''),
    [busy, lock] = useState(true);
  const [now, tick] = useState(Date.now);
  const access = useRef(null),
    active = useRef(false);
  const receipt = useRef(null);
  const enrollment = type === 'fleet';
  const path = enrollment ? 'workspace/fleet' : 'agent/update-rollouts';
  const current = (c) => !c.signal.aborted && projectActive(project);
  async function call(c, url, method = 'GET', body) {
    if (!current(c)) throw Object.assign(Error(), { status: 403 });
    const result = await request(url, {
      project,
      method,
      body,
      signal: AbortSignal.any([c.signal, AbortSignal.timeout(20000)]),
    });
    if (!result || typeof result !== 'object') throw Error('invalid_response');
    if (!current(c) || !sameProject(result, project)) throw Object.assign(Error(), { status: 403 });
    return result;
  }
  async function read(c) {
    const [details, nodes] = await paired(
      call(c, path + (!enrollment && edit ? '?candidates=1' : '')),
      call(c, 'nodes'),
    );
    if (!enrollment) return releases(details, nodes, project, edit);
    const snapshot = fleet(details, nodes, project);
    // Both confirmation reads and polling can observe a key used or revoked elsewhere.
    if (!c.signal.aborted) {
      const received = Date.now();
      expose((currentFiles) => remaining(currentFiles, snapshot.history, received));
    }
    return snapshot;
  }
  function drop(problem) {
    set(null);
    choose([]);
    ask(null);
    expose(null);
    note('');
    fail(problem);
  }
  function apply(next) {
    const previous = receipt.current;
    if (
      previous &&
      ((previous.rollout && !next.history.some((r) => r.id === previous.rollout)) ||
        (previous.issued &&
          Date.parse(previous.until) > Date.now() &&
          next.nodes.some((n) => previous.issued.includes(n.id)) &&
          !next.history.some(
            (h) => h.batch_id === previous.batch && invitation(h, Date.now()) !== 'pending',
          )) ||
        (previous.revoked &&
          next.history.some(
            (h) => h.batch_id === previous.revoked && invitation(h, Date.now()) === 'pending',
          )))
    )
      throw Error('stale');
    receipt.current = null;
    set(next);
    tick(Date.now());
    choose((old) => (data?.version !== next.version ? [] : old.filter((id) => selected(next, [id]).length)));
    ask(null);
  }
  async function refresh() {
    const c = access.current;
    if (!c || active.current) return;
    active.current = true;
    lock(true);
    try {
      const fresh = await read(c);
      if (c.signal.aborted) return;
      apply(fresh);
      fail('');
    } catch (e) {
      if (!c.signal.aborted) {
        if (!denied(e) && files) {
          set(null);
          fail('saved');
        } else drop(denied(e) ? 'denied' : 'read');
      }
    } finally {
      if (!c.signal.aborted) {
        active.current = false;
        lock(false);
      }
    }
  }
  useEffect(() => {
    const c = new AbortController();
    access.current = c;
    active.current = false;
    void refresh();
    return () => {
      c.abort();
      access.current = null;
    };
  }, [project, type, edit]);
  useEffect(() => {
    if (!enrollment) return;
    const update = () => {
      const now = Date.now();
      tick(now);
      if (files && Date.parse(files.expires_at) <= now) {
        expose(null);
        note('');
      }
    };
    const timer = setInterval(update, 10000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [files, enrollment]);
  useEffect(() => {
    if (!data || busy || review) return;
    const update = () => {
      if (!document.hidden) void refresh();
    };
    const timer = setInterval(update, data.live ? 5000 : 30000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [busy, review, data, files]);
  async function submit(credentials) {
    const c = access.current;
    if (!c || active.current || !edit || !data || !review || (files && review === 'issue')) return;
    const revoke = review.batch_id;
    const scope = selected(data, ids);
    if (!revoke && (!scope.length || (enrollment && ids.length > 50))) return;
    active.current = true;
    lock(true);
    fail('');
    note('');
    let sent = false,
      done = '';
    try {
      const next = await read(c);
      if (c.signal.aborted) return;
      if (
        revoke
          ? !next.history.some((h) => h.batch_id === revoke && invitation(h, Date.now()) === 'pending')
          : !unchanged(data, next, ids)
      ) {
        apply(next);
        choose([]);
        fail('changed');
        return;
      }
      sent = true;
      if (revoke) {
        const result = await call(c, path + '/' + encodeURIComponent(revoke), 'DELETE');
        if (!Number.isSafeInteger(result.revoked) || result.revoked < 0) throw Error();
        if (files?.batch_id === revoke) expose(null);
        receipt.current = { revoked: revoke };
        done = 'revoked';
      } else if (enrollment) {
        const result = await call(c, path, 'POST', {
          node_ids: ids,
          password: credentials.password,
          totp_code: credentials.code,
        });
        const group = batch(result, scope);
        if (Date.parse(group.expires_at) <= Date.now()) throw Error();
        expose(group);
        receipt.current = { issued: ids, batch: group.batch_id, until: group.expires_at };
        done = 'issued';
      } else {
        const result = await call(c, path, 'POST', {
          node_ids: ids,
          target_version: data.version,
          max_parallel: 1,
          canary_size: 1,
          stop_on_failure: true,
        });
        receipt.current = { rollout: accepted(result, data.version, ids) };
        done = 'started';
      }
      if (c.signal.aborted) return;
      choose([]);
      ask(null);
      note(done);
      const updated = await read(c);
      if (c.signal.aborted) return;
      apply(updated);
    } catch (e) {
      if (c.signal.aborted) return;
      if (denied(e))
        drop(e.status === 403 && sent && enrollment && !revoke && !done ? 'credentials' : 'denied');
      else if (done) {
        // A stale summary is not a reason to submit again or to delete the only issued copy.
        set(null);
        fail('saved');
      } else drop(!sent ? 'read' : e?.status === 409 ? 'changed' : uncertain(e) ? 'unknown' : 'rejected');
    } finally {
      if (!c.signal.aborted) {
        active.current = false;
        lock(false);
      }
    }
  }
  const messages = {
    read: t('Не удалось получить данные. Обновите список.', 'Could not load data. Refresh the list.'),
    denied: t(
      'Нет доступа к операциям проекта. Проверьте права.',
      'Access denied. Check your project permissions.',
    ),
    credentials: t(
      'Подтверждение отклонено. Проверьте права, пароль и новый код двухфакторной защиты.',
      'Confirmation declined. Check your permissions, password and a fresh two-factor code.',
    ),
    changed: t(
      'Список изменился. Обновите данные и проверьте выбор.',
      'The list has changed. Refresh and check your selection.',
    ),
    unknown: t(
      'Ответ не получен. Перед повтором обновите историю и сверьте статус.',
      'No confirmation received. Refresh and check the history before retrying.',
    ),
    rejected: t(
      'Панель отклонила запрос. Обновите список и проверьте выбор.',
      'The panel rejected the request. Refresh and review your selection.',
    ),
    saved: t(
      'Операция выполнена, но список не обновился. Обновите только список.',
      'Action completed. Refresh the list to see the latest status.',
    ),
    started: t(
      'Обновление запланировано. Ход выполнения виден в истории.',
      'Update scheduled. Track progress in the history.',
    ),
    issued: t(
      'Ключи выпущены. Скачайте файлы до закрытия страницы.',
      'Keys issued. Download your files before leaving.',
    ),
    revoked: t('Неиспользованные ключи группы отозваны.', 'Unused keys in this batch have been revoked.'),
  };
  const message = error || (notice === 'issued' && !files ? '' : notice);
  return {
    data,
    ids,
    choose,
    review,
    ask,
    files,
    hide() {
      expose(null);
      note('');
    },
    busy,
    refresh,
    now,
    submit,
    toggle(id, checked) {
      choose((old) => (checked ? [...new Set([...old, id])] : old.filter((x) => x !== id)));
    },
    controls: (
      <Button
        type="button"
        disabled={busy || !!review}
        leftIcon={<RefreshCw size={16} aria-hidden />}
        variant="outline"
        onClick={() => void refresh()}
      >
        {t('Обновить', 'Refresh')}
      </Button>
    ),
    feedback: message ? (
      <div className={error ? s.warning : s.note} role={error ? 'alert' : 'status'}>
        {messages[message]}
      </div>
    ) : busy && !data ? (
      <p role="status">{t('Загружаем ноды…', 'Loading nodes…')}</p>
    ) : null,
  };
}
export function local(iso, t) {
  return new Date(iso).toLocaleString(t('ru-RU', 'en-GB'), { dateStyle: 'short', timeStyle: 'short' });
}
