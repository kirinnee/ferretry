import { expect, test } from 'bun:test';
import { MAX_PLAINTEXT_BYTES } from '../../../host/session/index.ts';
import { encodeFrame, parseClientFrame, smallFrame } from '../../../host/sync/lib/frames.ts';
import {
  SYNC_CARRIED_MAX_BYTES,
  SYNC_ENVELOPE_RESERVE_BYTES,
  SYNC_FRAME_MAX_BYTES,
  SYNC_MAX_ID_BYTES,
  SYNC_MAX_OBJECTS,
  SYNC_RESET_PAGE_MAX_BYTES,
} from '../../../host/sync/lib/limits.ts';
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
  const text = JSON.stringify(frame);
  expect(encodeFrame(frame)).toEqual({ text, bytes: JSON.stringify({ t: 'data', text }).length });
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

const reset = (object: string, snapshot: string) =>
  ({ t: 'sync-reset', object, version: { epoch: 1, seq: 2 }, snapshot, more: false }) as const;

test('a frame is sized by the record that CARRIES it, which escapes its JSON a second time', () => {
  // 20,000 quotes are 40,000 bytes of JSON (each is \"), well under the 64 KiB frame cap, and 80,000 once carried.
  const quotes = reset('a:b', '"'.repeat(20_000));
  expect(JSON.stringify(quotes).length).toBeLessThan(SYNC_FRAME_MAX_BYTES);
  expect(encodeFrame(quotes)).toBeUndefined();
});

test('multi-byte text costs the same carried as it does framed', () => {
  const room = SYNC_CARRIED_MAX_BYTES - JSON.stringify({ t: 'data', text: JSON.stringify(reset('a:b', '')) }).length;
  const fits = reset('a:b', '日'.repeat(Math.floor(room / 3)));
  const encoded = encodeFrame(fits);
  expect(encoded?.bytes).toBeLessThanOrEqual(MAX_PLAINTEXT_BYTES);
  expect(encodeFrame(reset('a:b', '日'.repeat(Math.floor(room / 3) + 1)))).toBeUndefined();
});

test('the fit is exact: one byte more than a record can hold is refused, the limit itself is not', () => {
  const room = SYNC_CARRIED_MAX_BYTES - (encodeFrame(reset('a:b', ''))?.bytes ?? 0);
  expect(encodeFrame(reset('a:b', 'x'.repeat(room)))?.bytes).toBe(SYNC_CARRIED_MAX_BYTES);
  expect(encodeFrame(reset('a:b', 'x'.repeat(room + 1)))).toBeUndefined();
});

test('a reset page of the allowed size fits in the widest envelope whatever it is made of', () => {
  const widest = `thing:${'"'.repeat(SYNC_MAX_ID_BYTES - 'thing:'.length)}`;
  const envelope = {
    t: 'sync-reset',
    object: widest,
    version: { epoch: Number.MAX_SAFE_INTEGER, seq: Number.MAX_SAFE_INTEGER },
    snapshot: null,
    more: false,
  } as const;
  expect(encodeFrame(envelope)?.bytes).toBeLessThanOrEqual(SYNC_ENVELOPE_RESERVE_BYTES);
  for (const fill of ['"', '\\', '\u0001', '\n', '日', '😀', 'x']) {
    const unit = new TextEncoder().encode(JSON.stringify(fill).slice(1, -1)).length;
    const page = fill.repeat(Math.floor((SYNC_RESET_PAGE_MAX_BYTES - 2) / unit));
    expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThanOrEqual(SYNC_RESET_PAGE_MAX_BYTES);
    expect(encodeFrame({ ...envelope, snapshot: page })).toBeDefined();
  }
});

test('an idle or gone frame is small by construction, even for the widest id', () => {
  const id = `thing:${'"'.repeat(SYNC_MAX_ID_BYTES - 'thing:'.length)}`;
  const gone = smallFrame({ t: 'sync-gone', object: id });
  const idle = smallFrame({ t: 'sync-idle', object: id, version: { epoch: Number.MAX_SAFE_INTEGER, seq: 0 } });
  expect(gone.bytes).toBeLessThan(SYNC_ENVELOPE_RESERVE_BYTES);
  expect(idle.bytes).toBeLessThan(SYNC_ENVELOPE_RESERVE_BYTES);
  expect(gone.text).toBe(JSON.stringify({ t: 'sync-gone', object: id }));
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
