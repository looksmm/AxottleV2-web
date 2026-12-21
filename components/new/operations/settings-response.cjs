'use strict';

// A write supersedes the current poll, except that an access change from
// that poll must still take effect until the write has been confirmed.
function settingsRequests() {
  let read,
    write,
    access = {};
  return {
    get writing() {
      return !!write;
    },
    poll() {
      return (read = { access });
    },
    save() {
      return (write = {});
    },
    accepts(id) {
      return id === (write || read);
    },
    access(id) {
      return id.access === access;
    },
    // Only a confirmed write or explicit access denial retires pending
    // permission checks. Failed writes discard data, never revocations.
    retire() {
      access = {};
    },
    stopWrite() {
      write = undefined;
    },
    cancel() {
      read = write = undefined;
    },
  };
}

function uncertainWrite(error) {
  const status = error?.status ?? error?.statusCode;
  return (
    !status ||
    [408, 502, 504].includes(status) ||
    (status >= 200 && status < 300) ||
    error?.name === 'TimeoutError' ||
    error?.code === 'api.invalid_response'
  );
}

// Both Core settings endpoints use UTC RFC3339Nano. Preserve sub-millisecond
// ordering as multiple writes may share a millisecond. Legacy tokens remain opaque.
const utc = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/;
function older(previous, next) {
  if (previous === next) return false;
  if (next === 'none' || next === 'initial') return true;
  const a = utc.exec(previous),
    b = utc.exec(next);
  return !!a && !!b && b[1] + (b[2] || '').padEnd(9, '0') <= a[1] + (a[2] || '').padEnd(9, '0');
}

// The age of a worker or cycle is measured from the first request which
// observed that timestamp. A later Core clock alone cannot renew it. Track
// each source separately so a fresh worker never renews a stalled peer.
function observationTimes(anchor, now, started, samples) {
  const prior = anchor.current;
  if (prior && prior.now > now) return { backwards: true, origins: {} };
  const start = prior?.now === now ? prior.start : started;
  const seen = prior?.seen || {};
  const origins = {};
  for (const [name, at] of Object.entries(samples)) {
    if (!at || at - now >= 60000) continue;
    const previous = seen[name];
    const origin = start - Math.max(0, now - at);
    if (!previous || at > previous.at) seen[name] = { at, origin };
    else if (at === previous.at) previous.origin = Math.min(previous.origin, origin);
    origins[name] = at < seen[name].at ? -Infinity : seen[name].origin;
  }
  anchor.current = { now, start, seen };
  return { backwards: false, origins };
}

module.exports = { settingsRequests, uncertainWrite, older, observationTimes };
