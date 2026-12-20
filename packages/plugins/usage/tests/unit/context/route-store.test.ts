import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { RouteHandler, StatePort } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { StateFoldStore } from '../../../daemon/adapters/context/fold-store.ts';
import { buildContext, contextHandler } from '../../../daemon/routes/context.ts';

import { emptyFold, type FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { CONTEXT_FOLD_MAX_BYTES, CONTEXT_FOLD_VERSION } from '../../../contract/index.ts';
import { CATALOG, T0 } from '../../support/context-fixtures.ts';
import { ContextRetention } from '../../../daemon/lib/context/retention.ts';

const id = (name: string): FerretId => name as FerretId;

const stateOf = (files = new Map<string, unknown>()) => {
  const writes: { name: string | undefined; value: unknown }[] = [];
  const state = {
    read: async (_def: unknown, name?: string) => ({ ok: true as const, value: files.get(name ?? '') }),
    remove: async (_def: unknown, name?: string) => {
      files.delete(name ?? '');
    },
    write: async (_def: unknown, value: unknown, name?: string) => {
      writes.push({ name, value });
      files.set(name ?? '', value);
    },
  } as unknown as StatePort;
  return { state, files, writes };
};

describe('the cached fold of one ferret', () => {
  test('is read back as it was written', async () => {
    const { state } = stateOf();
    const store = new StateFoldStore(state);
    const fold = { ...emptyFold(), offset: 4_096, checkpoint: 'prefix-1', file: 'f', size: 9_000 };
    await store.write('lead', fold);
    expect(await store.read('lead')).toMatchObject({ offset: 4_096, file: 'f', size: 9_000 });
  });

  test('is no fold when the file is absent, damaged, of another shape or cannot be read', async () => {
    const { state, files } = stateOf();
    const store = new StateFoldStore(state);
    expect(await store.read('none')).toBeUndefined();
    files.set('odd', { v: CONTEXT_FOLD_VERSION, fold: { offset: 'not a number' } });
    expect(await store.read('odd')).toBeUndefined();
    files.set('old', { v: CONTEXT_FOLD_VERSION, fold: { ...emptyFold(), offset: 100 } });
    expect(await store.read('old')).toBeUndefined();
    expect(files.has('old')).toBe(false);
    for (const [key, fields] of [
      ['overflow', { accountingOverflow: true }],
      ['doubt', { accountingDoubt: 'unknown' }],
    ] as const) {
      files.set(key, { v: CONTEXT_FOLD_VERSION, fold: { ...emptyFold(), ...fields } });
      expect(await store.read(key)).toBeUndefined();
      expect(files.has(key)).toBe(false);
    }
    files.set('null', { v: CONTEXT_FOLD_VERSION, fold: null });
    expect(await store.read('null')).toBeUndefined();
    const damaged = { read: async () => ({ ok: false as const }) } as unknown as StatePort;
    expect(await new StateFoldStore(damaged).read('x')).toBeUndefined();
    const throwing = {
      read: async () => {
        throw new Error('io');
      },
    } as unknown as StatePort;
    expect(await new StateFoldStore(throwing).read('x')).toBeUndefined();
  });

  test('drops a write the kernel refuses, since a cache that cannot be kept costs only a re-read', async () => {
    const refusing = {
      write: async () => {
        throw new Error('store_damaged');
      },
    } as unknown as StatePort;
    await expect(new StateFoldStore(refusing).write('x', emptyFold())).resolves.toBeUndefined();
  });

  test('cuts its oldest turn rows until the document fits what the state file may hold, keeping the totals', async () => {
    const { state, files } = stateOf();
    const fold: FerretFold = emptyFold();
    fold.totals.turns = 400;
    for (let n = 1; n <= 400; n += 1)
      fold.turns.push({
        ...(emptyFold() as unknown as Record<string, never>),
        n,
        startAt: 0,
        endAt: 0,
        calls: 1,
        inCache: 0,
        inNew: 0,
        out: 0,
        costMicros: 0,
        unpricedCalls: 0,
        costWhy: 'x'.repeat(3_000),
        priceReasons: {},
        models: [],
        lastModel: undefined,
        ctxBefore: null,
        ctxAfter: null,
        window: null,
        items: [],
        messageBytes: 0,
        miss: null,
        compacted: false,
        toolCalls: 0,
      });
    await new StateFoldStore(state).write('big', fold);
    const kept = (files.get('big') as { fold: FerretFold }).fold;
    expect(JSON.stringify(files.get('big')).length).toBeLessThan(CONTEXT_FOLD_MAX_BYTES);
    expect(kept.turns.length).toBeLessThan(400);
    expect(kept.turns.at(-1)?.n).toBe(400);
    expect(kept.totals.turns).toBe(400);
  });
});

for (const beforeWrite of [true, false]) {
  test(`a purge ${beforeWrite ? 'before' : 'after'} an in-flight fold write cannot leave a cached fold`, async () => {
    // Arrange: one gate chooses which side of the write the committed tombstone lands on.
    const { state, files } = stateOf();
    let gone = false;
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const write = state.write.bind(state);
    state.write = async (...args) => {
      if (beforeWrite) await gate;
      await write(...args);
    };
    const discarded: string[] = [];
    const retention = new ContextRetention({
      standing: async () => (gone ? 'gone' : 'present'),
      list: async () => [...files.keys()],
      remove: async id => {
        files.delete(id);
      },
      discard: id => discarded.push(id),
      yieldToLoop: async () => undefined,
    });
    const subject = new StateFoldStore(state, async id => {
      if (!beforeWrite) await gate;
      await retention.check(id);
    });
    // Act: even if a writer was already running, its post-write check sees the tombstone.
    const pending = subject.write('fixture', emptyFold());
    await Promise.resolve();
    gone = true;
    await retention.check('fixture');
    release?.();
    await pending;
    // Assert: memory and disk are both discarded, and a sweep is idempotent afterwards.
    expect(files.has('fixture')).toBe(false);
    expect(discarded).toContain('fixture');
    await retention.sweep();
    expect(files.size).toBe(0);
  });
}

const handlerOf = (
  analyze: (...args: unknown[]) => unknown,
  mayTouch = (_caller: FerretId, _ferret: FerretId) => true,
) => contextHandler({ analyze: analyze as never }, { mayTouch });

const callOf = (query: Record<string, string>, params: Record<string, string>, ferret?: string) =>
  ({
    request: {
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
      headers: { get: () => undefined },
    },
    params: new Map(Object.entries(params)),
    ...(ferret === undefined ? {} : { credential: { tokenClass: 'ferret', ferret } }),
  }) as never;

describe('GET /v1/ferrets/:ferretId/context', () => {
  test('asks for the whole pack unless told "self", and reads the cache unless told "fresh"', async () => {
    const asked: unknown[][] = [];
    const handler = handlerOf((...args) => (asked.push(args), { v: 1 }));
    const pack = await handler(callOf({}, { ferretId: 'lead' }));
    expect(JSON.parse(pack.body)).toEqual({ v: 1 });
    await handler(callOf({ scope: 'self', fresh: '1' }, { ferretId: 'lead' }));
    expect(asked.map(args => [args[0], args[1], (args[2] as { fresh: boolean }).fresh])).toEqual([
      ['lead', 'pack', false],
      ['lead', 'self', true],
    ]);
  });

  test('refuses a scope it does not know and an id it cannot use', async () => {
    const handler = handlerOf(() => ({}));
    await expect(handler(callOf({ scope: 'all' }, { ferretId: 'lead' }))).rejects.toMatchObject({
      status: 400,
      code: 'invalid_query',
    });
    await expect(handler(callOf({}, { ferretId: '' }))).rejects.toMatchObject({
      status: 400,
      code: 'invalid_ferret_id',
    });
    await expect(handler(callOf({}, {}))).rejects.toMatchObject({ status: 400 });
  });

  test('a ferret reads its own lineage only: the others’ numbers are not its to see', async () => {
    const asked: ((ferret: string) => boolean)[] = [];
    const handler = handlerOf(
      (...args) => (asked.push((args[2] as { mayRead: (ferret: string) => boolean }).mayRead), { v: 1 }),
      (caller, ferret) => caller === ferret || ferret === 'helper',
    );
    await handler(callOf({}, { ferretId: 'lead' }, 'lead'));
    expect(asked[0]?.('helper')).toBe(true);
    expect(asked[0]?.('stranger')).toBe(false);
    await expect(handler(callOf({}, { ferretId: 'stranger' }, 'lead'))).rejects.toMatchObject({ status: 403 });
    // The owner (no ferret credential) reads any.
    await handler(callOf({}, { ferretId: 'stranger' }));
    expect(asked[1]?.('anyone')).toBe(true);
  });
});

describe('wiring the context read', () => {
  const summary = {
    id: id('lead'),
    name: 'lead',
    harness: 'claude-code',
    createdAt: new Date(T0).toISOString(),
  } as unknown as FerretSummary;
  const wire = (conversation: { events?: unknown }) => {
    const { state } = stateOf();
    return buildContext({
      kernel: { state, clock: { nowMs: () => T0, sleep: async () => undefined } } as never,
      ferrets: {
        get: async () => summary,
        list: async () => [summary],
        mayTouch: () => true,
        retentionStanding: async () => 'present',
      },
      conversation: conversation as never,
      rates: async () => CATALOG,
    }).handler as RouteHandler;
  };

  test('serves the analysis of the transcript Conversation reads', async () => {
    const handler = wire({ events: async () => ok({ v: 1, file: 'f', from: 0, end: 10, size: 10, events: [] }) });
    const body = JSON.parse((await handler(callOf({ scope: 'self' }, { ferretId: 'lead' }))).body) as {
      members: { id: string; status: string }[];
    };
    expect(body.members).toEqual([expect.objectContaining({ id: 'lead', status: 'read' })]);
  });

  test('says so when Conversation offers no such read, rather than showing an empty ferret', async () => {
    const handler = wire({});
    await expect(handler(callOf({ scope: 'self' }, { ferretId: 'lead' }))).rejects.toMatchObject({
      status: 503,
      code: 'plugin_unavailable',
    });
  });
});
