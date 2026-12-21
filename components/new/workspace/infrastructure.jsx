'use client';
import { useEffect, useRef, useState } from 'react';
import { request } from '@/lib/api';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { RefreshCw } from 'lucide-react';
import { problem, check } from './infra-model.mjs';
import s from './infrastructure.module.css';

// One controller per operation. A confirmed change and its subsequent read
// have separate outcomes, so a failed refresh never prompts a duplicate write.
export function useOperation(project, load, clear, auto = true) {
  const t = useText(),
    pending = useRef(null);
  const [data, set] = useState(null),
    [error, fail] = useState(''),
    [busy, lock] = useState(''),
    [notice, report] = useState('');
  function reset() {
    fail('');
    report('');
  }
  async function run(action = 'read', write) {
    if (pending.current) return;
    const task = new AbortController();
    pending.current = task;
    lock(action);
    reset();
    let phase = action;
    const send = async (path, body, method = body ? 'POST' : 'GET') => {
      const signal = AbortSignal.any([task.signal, AbortSignal.timeout(method === 'GET' ? 20000 : 660000)]);
      const value = await request(path, { method, body, project, signal });
      signal.throwIfAborted();
      check(value && value.ok !== false);
      return value;
    };
    try {
      if (write) {
        const message = await write(send);
        if (task.signal.aborted || message === false) return;
        report(message);
        phase = 'read';
      }
      const next = await load(send);
      if (!task.signal.aborted) set(next);
    } catch (e) {
      if (task.signal.aborted) return;
      if (phase === 'read' || [401, 403, 404, 409].includes(e.status) || ['test', 'sync'].includes(action)) {
        set(null);
        clear?.(e.status);
      }
      if (e.status === 401 || e.status === 403) report('');
      fail(problem(t, e.status, phase));
    } finally {
      if (!task.signal.aborted) {
        pending.current = null;
        lock('');
      }
    }
  }
  useEffect(() => {
    if (auto) run();
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [project, auto]);
  return { data, busy, error, notice, reset, fail, run };
}
export function Refresh({ op, label }) {
  const t = useText();
  return (
    <Button
      type="button"
      leftIcon={<RefreshCw size={16} />}
      variant="outline"
      loading={op.busy === 'read'}
      disabled={!!op.busy}
      onClick={() => op.run()}
    >
      {label || t('Обновить', 'Refresh')}
    </Button>
  );
}
export function Feedback({ op }) {
  return (
    <>
      {op.error && (
        <p role="alert" className={s.issue}>
          {op.error}
        </p>
      )}
      {op.notice && (
        <p role="status" className={s.notice}>
          {op.notice}
        </p>
      )}
    </>
  );
}
export function Heading({ icon: Icon, children, action }) {
  return (
    <div className={s.head}>
      <h2 className={s.title}>
        <Icon aria-hidden size={19} />
        {children}
      </h2>
      {action}
    </div>
  );
}
export function Stats({ items }) {
  return (
    <dl className={s.facts}>
      {items.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
