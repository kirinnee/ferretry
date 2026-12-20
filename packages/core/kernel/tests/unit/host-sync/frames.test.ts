import { expect, test } from 'bun:test';
import { encodeFrame, frameBytes, parseClientFrame } from '../../../host/sync/lib/frames.ts';
import { SYNC_FRAME_MAX_BYTES, SYNC_MAX_ID_BYTES, SYNC_MAX_OBJECTS } from '../../../host/sync/lib/limits.ts';
import { kindOf, SyncRegistry } from '../../../host/sync/lib/registry.ts';
import { FakeSource } from './support.ts';

test('a subscribe names objects and the version held, or none', () => {
  const frame = {
    t: 'sync-subscribe',
    objects: [
      { id: 'ferret:a', from: { epoch: 1, seq: 4 } },
      { id: 'ferret:b', from: 'none' },
    ],
  };
  expect(parseClientFrame(JSON.stringify(frame))).toEqual(frame as never);
  const off = { t: 'sync-unsubscribe', objects: ['ferret:a'] };
  expect(parseClientFrame(JSON.stringify(off))).toEqual(off as never);
});

test('anything else a device sends is not understood', () => {
  const bad: unknown[] = [
    'not json',
    '{',
    { t: 'sync-change', object: 'a' },
    { t: 'sync-subscribe', objects: [] },
    { t: 'sync-subscribe', objects: [{ id: 'a', from: 10 }] },
    { t: 'sync-subscribe', objects: [{ id: 'a', from: { epoch: -1, seq: 0 } }] },
    { t: 'sync-subscribe', objects: [{ id: 'a', from: 'none', extra: 1 }] },
    { t: 'sync-subscribe', objects: [{ id: '', from: 'none' }] },
    { t: 'sync-subscribe', objects: [{ id: 'x'.repeat(SYNC_MAX_ID_BYTES + 1), from: 'none' }] },
    {
      t: 'sync-subscribe',
      objects: Array.from({ length: SYNC_MAX_OBJECTS + 1 }, (_, n) => ({ id: `a:${n}`, from: 'none' })),
    },
    { t: 'sync-unsubscribe', objects: [] },
  ];
  for (const value of bad)
    expect(parseClientFrame(typeof value === 'string' ? value : JSON.stringify(value))).toBeUndefined();
  expect(parseClientFrame(' '.repeat(SYNC_FRAME_MAX_BYTES + 1))).toBeUndefined();
});

test('a frame is plain JSON text that fits one record, and is never compressed', () => {
  const frame = { t: 'sync-idle', object: 'a:b', version: { epoch: 1, seq: 2 } } as const;
  expect(encodeFrame(frame)).toBe(JSON.stringify(frame));
  expect(frameBytes('é')).toBe(2);
  expect(
    encodeFrame({
      t: 'sync-reset',
      object: 'a:b',
      version: frame.version,
      snapshot: 'x'.repeat(SYNC_FRAME_MAX_BYTES),
      more: false,
    }),
  ).toBeUndefined();
});

test('the kind of an id is the well-formed text before the first colon', () => {
  expect(kindOf('ferret:abc:d')).toBe('ferret');
  for (const id of ['nocolon', ':x', 'Bad:x', 'a b:x']) expect(kindOf(id)).toBeUndefined();
});

test('the registry serves a kind from its first contributor and ignores a malformed or repeated kind', () => {
  const first = Object.assign(new FakeSource(), { kind: 'ferret' });
  const second = Object.assign(new FakeSource(), { kind: 'ferret' });
  const bad = Object.assign(new FakeSource(), { kind: 'Not Ok' });
  const registry = new SyncRegistry([first, second, bad]);
  expect(registry.sourceOf('ferret:1')).toBe(first);
  expect(registry.sourceOf('other:1')).toBeUndefined();
  expect(registry.sourceOf('nocolon')).toBeUndefined();
});
