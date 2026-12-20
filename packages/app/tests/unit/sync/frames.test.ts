import { expect, test } from 'bun:test';
import { parseDaemonFrame, subscribeText, unsubscribeText } from '../../../src/sync/frames.ts';
import { asOfLabel } from '../../../src/sync/label.ts';

const version = { epoch: 1, seq: 2 };

test('every frame the daemon sends parses; anything else is undefined', () => {
  const good = [
    { t: 'sync-change', object: 'a:b', version, change: { op: 'append', items: [1] } },
    { t: 'sync-change', object: 'a:b', version, change: { op: 'gap', reason: 'reconnect', filledBy: 'r1' } },
    { t: 'sync-reset', object: 'a:b', version, snapshot: { x: 1 }, more: false },
    { t: 'sync-idle', object: 'a:b', version },
    { t: 'sync-gone', object: 'a:b' },
  ];
  for (const frame of good) expect(parseDaemonFrame(JSON.stringify(frame))).toEqual(frame as never);
  for (const bad of [
    'nope',
    '{"t":"sync-idle"}',
    '{"t":"sync-change","object":"a","version":{"epoch":1,"seq":1},"change":{"op":"delete"}}',
  ]) {
    expect(parseDaemonFrame(bad)).toBeUndefined();
  }
  expect(parseDaemonFrame(new Uint8Array([1]))).toBeUndefined();
});

test('the two things a device says are plain JSON text', () => {
  expect(subscribeText([{ id: 'a:b', from: 'none' }])).toBe(
    '{"t":"sync-subscribe","objects":[{"id":"a:b","from":"none"}]}',
  );
  expect(unsubscribeText(['a:b'])).toBe('{"t":"sync-unsubscribe","objects":["a:b"]}');
});

test('the as-of label says the time today and the day before that, in the zone it is given', () => {
  const noon = Date.parse('2026-12-19T20:42:00Z'); // 12:42 PM in Los Angeles
  const evening = Date.parse('2026-12-20T03:00:00Z'); // still 19 Dec in Los Angeles
  const nextDay = Date.parse('2026-12-21T03:00:00Z');
  expect(asOfLabel(noon, evening, 'America/Los_Angeles')).toBe('As of 12:42 PM');
  expect(asOfLabel(noon, nextDay, 'America/Los_Angeles')).toBe('As of Dec 19, 12:42 PM');
  expect(asOfLabel(noon, evening)).toContain('As of');
});
