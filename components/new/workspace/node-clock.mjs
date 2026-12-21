import { useCallback, useEffect, useRef, useState } from 'react';

// Only the server can date a report. Use both local clocks for elapsed time:
// a laptop can pause its monotonic clock during sleep or correct its system time.
export const clockSample = () => ({ wall: Date.now(), tick: performance.now() });

export function reportTime(anchor, sample = clockSample()) {
  return anchor.at + Math.max(0, sample.tick - anchor.tick, sample.wall - anchor.wall);
}

export function recordTime(previous, stamp, request, sample = clockSample()) {
  const at = Date.parse(stamp);
  if (!Number.isFinite(at) || at <= 0 || (previous && at < previous.at)) throw Error();
  // On first load there is no earlier server timestamp. Include the initial
  // round trip until a second server response can correct that estimate.
  if (!previous) return { at, wall: request.wall, tick: sample.tick };
  if (previous.at === at) return previous;

  // A response prepared before a tab was suspended can arrive hours late.
  // Never rewind elapsed monotonic time. Limit wall-clock corrections to
  // this request so the next prompt read repairs a changed device clock.
  const advance = at - previous.at;
  return {
    at,
    tick: Math.min(sample.tick, previous.tick + advance),
    wall: Math.min(sample.wall, Math.max(request.wall, previous.wall + advance)),
  };
}

export function useNodeClock() {
  const anchor = useRef(null);
  const [now, set] = useState(0);
  const observe = useCallback((stamp, start) => {
    if (!stamp) return; // Older directory responses have no clock.
    const end = clockSample();
    anchor.current = recordTime(anchor.current, stamp, start, end);
    const time = reportTime(anchor.current, end);
    set(time);
    return time;
  }, []);
  const ready = !!now;
  useEffect(() => {
    if (!ready) return;
    let timer;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      set(reportTime(anchor.current));
      timer = setTimeout(tick, 15000);
    }
    // Decouple freshness from polling. An outstanding GET can suppress
    // another network read on return, but must not suppress expiration.
    document.addEventListener('visibilitychange', tick);
    if (!document.hidden) timer = setTimeout(tick, 15000);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [ready]);
  return [now, observe];
}
