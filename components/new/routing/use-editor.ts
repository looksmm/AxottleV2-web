import { useEffect, useRef, useState } from 'react';
import { request } from '@/lib/api';
import { useText } from '@/lib/state';
import { canEdit, changed, draftFrom, fields, hasConnection, missing, payload, problem, validRelease,
  validSnapshot, type Draft, type Release, type Snapshot } from './model';
import { validProbe, validQuery, type Probe, type Query } from './probe';
import type { Operation } from './subscriptions';

type Review = { snapshot: Snapshot; body: ReturnType<typeof payload> };
type Job = 'load' | 'check' | 'preview' | 'save' | 'clients' | 'verify';
type Question = Exclude<Operation, 'publish'> | 'discard' | 'clear' | 'recommended';
type Get = <T>(path?: string, body?: unknown, method?: string) => Promise<T>;

export function useEditor(project: string) {
  const t = useText();
  const [data, setData] = useState<Snapshot>();
  const [draft, setDraft] = useState<Draft>();
  const [newer, setNewer] = useState<Snapshot>();
  const [blocked, setBlocked] = useState(false);
  const [denied, setDenied] = useState(false);
  const [probe, setProbe] = useState<Probe>();
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [review, setReview] = useState<Review>();
  const [question, ask] = useState<Question>();
  const task = useRef<AbortController | null>(null);
  const dirty = !!(data && draft && changed(data, draft));
  const writing = job === 'save' || job === 'clients';
  const editable = !!data && canEdit(data);
  const invalid = data && draft && editable ? problem(data, draft, t) : undefined;
  const disabled = !editable || !!job || blocked || !!review || !!question;

  function close() {
    setReview(undefined);
    ask(undefined);
  }
  function accept(v: Snapshot, keepDraft = false) {
    setData(v);
    if (!keepDraft) setDraft(draftFrom(v));
    setNewer(undefined);
    setBlocked(false);
    setDenied(false);
  }
  function edit(value: Partial<Draft>) {
    if (disabled || task.current) return;
    setProbe(undefined);
    setDraft((prev) => prev && { ...prev, ...value });
    setNotice('');
    setError('');
  }

  async function run(kind: Job, work: (get: Get) => Promise<void>) {
    if (task.current) return;
    const c = new AbortController();
    task.current = c;
    setProbe(undefined);
    setJob(kind);
    setError('');
    setNotice('');
    let saved = false;
    const get: Get = async <T>(path = '', body?: unknown, method = body ? 'POST' : 'GET') => {
      // Core may spend 90s verifying a release, 110s syncing clients or 3min planning templates.
      const ms = !body ? 15000 : path === '/check' ? 100000 : path === '/clients' ? 120000 : 190000;
      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(ms)]);
      signal.throwIfAborted();
      const v = await request<T>('geo-assets/direct' + path, { project, body, method, signal });
      signal.throwIfAborted();
      if (method === 'PUT') saved = true;
      return v;
    };
    try {
      await work(get);
    } catch (e) {
      if (c.signal.aborted) return;
      close();
      const status = (e as {status?: number})?.status;
      if (status === 401 || status === 403) {
        setData(undefined);
        setDraft(undefined);
        setNewer(undefined);
        setDenied(true);
        setBlocked(false);
      } else if (kind === 'verify') {
        setError(t('Проверка выдачи не завершена. Сверьте логин тестового пользователя, права и состояние публикации.',
          'Could not verify delivery. Check the test username, permissions and publication status.'));
      } else if (status === 409 || kind === 'clients' ||
          (kind === 'save' && (saved || !status || status < 400 || status === 408 || status >= 500))) {
        setBlocked(true);
        setError(saved && kind === 'save' && review?.body.save_only
          ? t('Сохранение или подключение выдачи не подтверждено. Проверьте текущие настройки.', 'Save or publication unconfirmed. Verify the current settings.')
          : status === 409
            ? t('Сервер отклонил изменение. Проверьте версию проекта и состояние выдачи.', 'Change rejected. Check the project version and delivery status.')
            : t('Результат не подтверждён. Сверьте настройки перед повтором.', 'Result unconfirmed. Check settings before retrying.'));
      } else {
        setError(kind === 'load'
          ? t('Не удалось проверить настройки. Проверьте соединение и версию панели.', 'Could not verify settings. Check the connection and panel version.')
          : kind === 'check'
            ? t('Файлы не проверены. Уточните версию и повторите запрос.', 'Files not verified. Check the release and retry.')
            : status === 400 || status === 422
              ? t('Проверьте домены, адреса подсетей, версию геобаз и группы. Для доменов используйте Punycode.', 'Check domains, networks, release and groups. Use Punycode for domains.')
              : t('Не удалось подтвердить настройки. Повторите запрос.', 'Could not confirm settings. Try again.'));
      }
      window.scrollTo(0, 0);
    } finally {
      if (task.current === c) {
        task.current = null;
        setJob(undefined);
      }
    }
  }

  function load() {
    return run('load', async (get) => {
      const v = await get<Snapshot>();
      if (!validSnapshot(v, project) || (data && v.version < data.version)) throw Error();
      if (dirty && canEdit(v) && (v.version !== data?.version || v.clients?.link !== data.clients?.link)) {
        setNewer(v);
        setBlocked(true);
        return;
      }
      accept(v, dirty && canEdit(v));
      if (data) setNotice(t('Состояние на сервере проверено.', 'Server state checked.'));
    });
  }
  useEffect(() => {
    void load();
    return () => {
      task.current?.abort();
      task.current = null;
    };
  }, [project]);

  function verify(query: Query) {
    if (disabled || dirty || !data?.clients || data.project_id !== project || !validQuery(data, query)) return;
    const { username, app, os } = query;
    const { version, clients: { link } } = data;
    return run('verify', async (get) => {
      const reply = await get<{ project_id: string; version: number; probe: Probe }>('/clients', {
        action: 'verify', version, link, username, app, os,
      });
      if (reply?.project_id !== project || reply.version !== version || !validProbe(reply.probe)) throw Error();
      setProbe(reply.probe);
    });
  }
  function check(tag: string) {
    if (disabled || !draft || (tag && !/^\d{12}$/.test(tag))) return;
    return run('check', async (get) => {
      const release = await get<Release>('/check', { tag });
      if (!validRelease(release, tag)) throw Error();
      const absent = missing(draft.groups, release);
      if (absent.length) {
        setError(t('Версия не изменена. В ней нет групп ', 'Release unchanged. Missing groups ') +
          absent.map((g) => g.selector).join(', '));
        return;
      }
      setDraft({ ...draft, release });
      setNotice(t('Оба файла проверены. Версия ', 'Both files verified. Release ') + release.tag);
    });
  }
  function preview(publish = false) {
    if (disabled || !data || !draft || invalid || (publish && (data.clients || !hasConnection(data, draft)))) return;
    const body = payload(data, draft, publish);
    return run('preview', async (get) => {
      const v = await get<Snapshot>('/preview', body);
      if (!validSnapshot(v, project) || !v.templates || typeof v.policy?.torrent !== 'boolean') throw Error();
      if (v.version !== data.version) throw { status: 409 };
      setReview({ snapshot: v, body });
    });
  }
  function act(op: Operation) {
    if (op === 'publish') return preview(true);
    if (!disabled && !dirty) ask(op);
  }
  function confirm() {
    if (task.current || !data || !draft || !editable) return;
    if (question === 'discard') {
      if (blocked && !newer) return;
      accept(newer || data);
      setError('');
      setNotice('');
      return close();
    }
    if (blocked) return;
    if (question === 'recommended' || question === 'clear') {
      setDraft(question === 'clear'
        ? { ...draft, fields: fields(), torrent: false }
        : { ...draft, fields: fields(data.recommended), torrent: data.recommended.torrent,
            profile: { ...draft.profile, domain_strategy: 'IPIfNonMatch' },
            dns: { direct_dns: 'yandex', proxy_dns: 'cloudflare', fallback_dns: 'google' } });
      setError('');
      setNotice('');
      return close();
    }
    if (!review && (!question || dirty)) return;
    return run(review ? 'save' : 'clients', async (get) => {
      let version = data.version;
      if (review) {
        const v = await get<Snapshot>('', review.body, 'PUT');
        if (!validSnapshot(v, project) || v.version !== version + 1 || !v.templates || !v.routing) throw Error();
        accept(v);
        version = v.version;
        if (!review.body.save_only || !canEdit(v) || v.routing.failed || !v.templates.current || v.clients) {
          close();
          setNotice(t('Настройки сохранены. Версия ', 'Settings saved. Version ') + version);
          window.scrollTo(0, 0);
          return;
        }
      }
      if (question === 'legacy') {
        const info = { version, connection: data.routing?.connection };
        const prev = await get<{ project_id: string; routing?: {link?: string}; revision: string }>('/routing', { ...info, action: 'inspect' });
        if (prev?.project_id !== project || !prev.revision || !prev.routing?.link || prev.routing.link !== data.routing?.link) throw Error();
        const response = await get<{ project_id: string }>('/routing', { ...info, action: 'rollback', link: prev.routing.link, revision: prev.revision });
        if (response?.project_id !== project) throw Error();
      } else {
        const response = await get<{project_id: string}>('/clients', {
          action: review ? 'publish' : question, version, link: review ? undefined : data.clients?.link,
        });
        if (response?.project_id !== project) throw Error();
      }
      const current = await get<Snapshot>();
      if (!validSnapshot(current, project) || current.version < version) throw Error();
      accept(current);
      close();
      setNotice(t('Состояние выдачи проверено.', 'Delivery status checked.'));
      window.scrollTo(0, 0);
    });
  }
  return { probe, verify, clearProbe: () => setProbe(undefined), data, draft, dirty, writing, disabled, editable, job, error, denied, notice, review, question, invalid,
    blocked, newer, close, ask, edit, load, check, preview, confirm, act };
}
