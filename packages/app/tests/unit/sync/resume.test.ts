import { expect, test } from 'bun:test';
import { LinkKeeper, RETRY_CAP_MS, retryDelay, SYNC_PATH, WAKE_PROBE_MS } from '../../../src/sync/resume.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

function keeper(options: { probe?: () => boolean } = {}) {
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const wake = new ManualWake();
  const events: string[] = [];
  const frames: (string | Uint8Array)[] = [];
  const link = new LinkKeeper({
    transport,
    timers,
    wake,
    random: () => 1,
    onOpen: () => events.push('open'),
    onFrame: frame => {
      frames.push(frame);
      return !String(frame).startsWith('garbage');
    },
    onDown: (reason, refused) => events.push(`down:${reason}:${refused}`),
    probe: options.probe ?? (() => true),
  });
  return { transport, timers, wake, events, frames, link };
}

test('the retry delay doubles to a cap and is spread over its upper half', () => {
  expect([0, 1, 2, 3, 4, 5, 40].map(attempt => retryDelay(attempt, () => 1))).toEqual([
    1000,
    2000,
    4000,
    8000,
    RETRY_CAP_MS,
    RETRY_CAP_MS,
    RETRY_CAP_MS,
  ]);
  expect(retryDelay(0, () => 0)).toBe(500);
});

test('start dials the sync stream once; starting twice, and a connect while dialling, dial nothing more', () => {
  const { transport, link } = keeper();
  link.start();
  link.start();
  link.connect();
  expect(transport.paths).toEqual([SYNC_PATH]);
  expect(link.state).toBe('connecting');
  expect(link.send('x')).toBe(false);
  transport.last.open();
  expect(link.state).toBe('open');
  expect(link.send('hello')).toBe(true);
  expect(transport.last.sent).toEqual(['hello']);
});

test('a dropped link has ONE retry, spaced by backoff, and a frame arriving resets the spacing', () => {
  const { transport, timers, events, link } = keeper();
  link.start();
  transport.last.open();
  transport.last.drop('lost');
  expect(events).toEqual(['open', 'down:lost:false']);
  expect(timers.pending).toBe(1);
  timers.advance(999);
  expect(transport.links).toHaveLength(1);
  timers.advance(1);
  expect(transport.links).toHaveLength(2);
  transport.last.drop('again');
  timers.advance(1999);
  expect(transport.links).toHaveLength(2);
  timers.advance(1);
  expect(transport.links).toHaveLength(3);
  transport.last.open();
  transport.last.frame({ t: 'sync-gone', object: 'a:b' });
  transport.last.drop('after a frame');
  timers.advance(1000);
  expect(transport.links).toHaveLength(4);
});

test('a refusal is not retried by the clock; connect asks once more; a wake does too', () => {
  const { transport, timers, events, link, wake } = keeper();
  link.start();
  transport.last.drop('not allowed', 4403);
  expect(link.state).toBe('refused');
  expect(events).toContain('down:not allowed:true');
  expect(timers.pending).toBe(0);
  link.connect();
  expect(link.state).toBe('connecting');
  transport.last.drop('still not', 1008);
  wake.fire();
  expect(transport.links).toHaveLength(3);
});

test('a wake while a retry is waiting dials now and starts the spacing over', () => {
  const { transport, timers, link, wake } = keeper();
  link.start();
  transport.last.drop('lost');
  transport.last.drop('ignored: an old link has no say');
  wake.fire();
  expect(transport.links).toHaveLength(2);
  expect(timers.pending).toBe(0);
  transport.last.drop('lost');
  timers.advance(1000);
  expect(transport.links).toHaveLength(3);
});

test('a wake on an open link asks it something; no answer in time drops and dials, an answer keeps it', () => {
  const { transport, timers, link, wake, events } = keeper();
  link.start();
  transport.last.open();
  wake.fire();
  wake.fire();
  transport.last.frame({ t: 'sync-gone', object: 'a:b' });
  timers.advance(WAKE_PROBE_MS * 2);
  expect(transport.links).toHaveLength(1);
  wake.fire();
  timers.advance(WAKE_PROBE_MS);
  expect(events.at(-1)).toBe('down:the link did not answer after waking:false');
  expect(transport.links[0]!.closed).toEqual([{ code: 1000, reason: 'leaving' }]);
  timers.advance(1000);
  expect(transport.links).toHaveLength(2);
});

test('a wake with nothing to ask, while connecting, or after stop, does nothing', () => {
  const asking = keeper({ probe: () => false });
  asking.link.start();
  asking.wake.fire();
  asking.transport.last.open();
  asking.wake.fire();
  asking.timers.advance(WAKE_PROBE_MS * 2);
  expect(asking.transport.links).toHaveLength(1);
  asking.link.stop();
  asking.link.stop();
  asking.wake.fire();
  expect(asking.transport.links).toHaveLength(1);
  expect(asking.wake.listeners.size).toBe(0);
  expect(asking.link.state).toBe('stopped');
});

test('stop leaves on purpose: a normal close, no retry, and late callbacks from the old link are ignored', () => {
  const { transport, timers, events, link } = keeper();
  link.start();
  const old = transport.last;
  old.open();
  link.stop();
  expect(old.closed).toEqual([{ code: 1000, reason: 'leaving' }]);
  old.frame({ t: 'sync-gone', object: 'a:b' });
  old.drop('late');
  old.open();
  expect(events).toEqual(['open']);
  expect(timers.pending).toBe(0);
});

test('fail drops an open link as lost and dials on the backoff; it does nothing to a link that is not open', () => {
  const { transport, timers, events, link } = keeper();
  link.fail('early');
  link.start();
  link.fail('while connecting');
  expect(link.state).toBe('connecting');
  transport.last.open();
  link.fail('unreadable');
  expect(link.state).toBe('waiting');
  expect(events).toEqual(['open', 'down:unreadable:false']);
  expect(transport.links[0]?.closed).toHaveLength(1);
  timers.advance(1000);
  expect(link.state).toBe('connecting');
});

test('only a readable frame resets the backoff', () => {
  const { transport, timers, link } = keeper();
  link.start();
  transport.last.open();
  transport.last.frame('garbage');
  link.fail('unreadable');
  expect(link.state).toBe('waiting');
  timers.advance(1000);
  transport.last.open();
  transport.last.frame('garbage');
  link.fail('unreadable');
  timers.advance(1999);
  expect(link.state).toBe('waiting');
  timers.advance(1);
  expect(link.state).toBe('connecting');
});

test('a structured client refusal (the daemon has no such stream, or will not have this device) is waited on, not retried by the clock', () => {
  for (const status of [403, 404, 405]) {
    const { transport, timers, link } = keeper();
    link.start();
    transport.last.drop('refused', undefined, { status, body: {} });
    expect(link.state).toBe('refused');
    timers.advance(60_000);
    expect(transport.links).toHaveLength(1);
  }
});

test('any other refusal (a 401 that is no unlock, a "too soon", a "slow down", a server fault) is retried on the backoff like a dropped link', () => {
  for (const status of [400, 401, 408, 429, 500, 503]) {
    const { transport, timers, link } = keeper();
    link.start();
    transport.last.drop('refused', undefined, { status, body: {} });
    expect(link.state).toBe('waiting');
    timers.advance(1000);
    expect(transport.links).toHaveLength(2);
  }
});
