/**
 * THE KEPT ANSWERS OF ONE MACHINE: what may rest where, that nothing outlives a wipe or a press that changed it, and the two faces a reader is
 * run over. The device's layer is the real sealed store over the memory backing.
 */
import { describe, expect, test } from 'bun:test';
import {
  KeptAnswers,
  type KeptAsk,
  MAX_KEPT_ANSWER_CHARS,
  MAX_KEPT_ANSWERS,
  noteClientKept,
} from '../../../src/kept/kept-answers.ts';
import { andKeep, dropAfterWrites, fromKept, isNotKept, keptFirst } from '../../../src/kept/kept-client.ts';
import { keptPlaceOf } from '../../../src/kept/kept-rule.ts';
import { sameAnswer } from '../../../src/kept/same-answer.ts';
import { DeviceHeldStore } from '../../../src/storage/held-store.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';

const LIST = 'GET /v1/lessons';
const ONE = 'GET /v1/ferrets/:ferretId/work-mode';
const params = { ferretId: 'f1' };

const world = () => {
  const backing = new MemoryHeldBacking();
  const held = () => new DeviceHeldStore('daemon-a', backing, { now: () => 1_000 });
  const store = held();
  const open = (on = store) => new KeptAnswers(route => keptPlaceOf(route, false), on);
  return { store, kept: open(), again: () => open(held()) };
};

/** A client that answers from `answers` in turn and counts what it was asked. */
const machine = (kept: KeptAnswers, answers: unknown[]) => {
  const asked: string[] = [];
  const client = dropAfterWrites(
    {
      call: async (route: string, _ask?: KeptAsk): Promise<unknown> => {
        asked.push(route);
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    },
    kept,
  );
  noteClientKept(client, kept);
  return { asked, client };
};

const refusal = (status: number, code: string): Error => Object.assign(new Error('no'), { status, code });

describe('where a kept answer may rest', () => {
  test.each([
    ['GET /v1/lessons', false, 'device'],
    ['GET /v1/ferrets/:ferretId/work-mode', false, 'device'],
    ['GET /v1/runtimes', true, 'page'],
    ['GET /v1/logins', false, 'page'],
    ['GET /v1/ferrets/:ferretId/mcp/servers', false, 'page'],
    ['GET /v1/mcp/auth', false, 'page'],
    ['POST /v1/mcp/auth', false, 'never'],
    ['GET /v1/mcp/trust', false, 'never'],
    ['GET /v1/ferrets/:ferretId/terminals', false, 'never'],
    ['GET /v1/secrets', false, 'never'],
    ['GET /v1/grants', false, 'never'],
    ['GET /v1/input-requests', false, 'never'],
    ['GET /v1/security', false, 'never'],
    ['PATCH /v1/lessons', false, 'never'],
    ['GET /elsewhere', false, 'never'],
    ['nonsense', false, 'never'],
  ] as const)('%s (noStore %p): %s', (route, noStore, place) => {
    expect(keptPlaceOf(route, noStore)).toBe(place);
  });
});

describe('KeptAnswers', () => {
  test('an answer is there again, by its own route, parameters and query, and after the app was closed', async () => {
    const { kept, again } = world();
    await kept.keep(ONE, { params }, { enabled: true }, kept.stamp(ONE, { params }));
    expect(await kept.read(ONE, { params })).toEqual({ body: { enabled: true } });
    expect(await kept.read(ONE, { params: { ferretId: 'f2' } })).toBeUndefined();
    expect(await kept.read(ONE, { params, query: { a: 'b' } })).toBeUndefined();
    expect(await again().read(ONE, { params })).toEqual({ body: { enabled: true } });
  });

  test('a reader that changes what it was handed changes it for nobody else', async () => {
    const { kept } = world();
    await kept.keep(LIST, {}, { rows: ['one'] }, kept.stamp(LIST, {}));
    const drawn = (await kept.read(LIST, {})) as { body: { rows: string[] } };
    drawn.body.rows.push('two');
    expect(await kept.read(LIST, {})).toEqual({ body: { rows: ['one'] } });
  });

  test('an answer of the page is not there after the app was closed, and one that is never kept is not there at all', async () => {
    const { kept, again } = world();
    await kept.keep('GET /v1/logins', {}, ['a'], kept.stamp('GET /v1/logins', {}));
    await kept.keep('GET /v1/secrets', {}, ['a'], kept.stamp('GET /v1/secrets', {}));
    expect(await kept.read('GET /v1/logins', {})).toEqual({ body: ['a'] });
    expect(await again().read('GET /v1/logins', {})).toBeUndefined();
    expect(await kept.read('GET /v1/secrets', {})).toBeUndefined();
  });

  test('a wipe of the held store empties this too, and an answer asked for before it is not kept after it', async () => {
    const { store, kept, again } = world();
    const stamp = kept.stamp(LIST, {});
    await kept.keep(LIST, {}, 'old', stamp);
    await store.wipe();
    expect(await kept.read(LIST, {})).toBeUndefined();
    await kept.keep(LIST, {}, 'late', stamp);
    expect(await kept.read(LIST, {})).toBeUndefined();
    expect(await again().read(LIST, {})).toBeUndefined();
  });

  test('it holds no more than its bounds: the longest unread goes, and a very long answer is not kept nor its older copy', async () => {
    const kept = new KeptAnswers(() => 'page', undefined);
    const stamp = kept.stamp(LIST, {});
    for (let at = 0; at < MAX_KEPT_ANSWERS; at += 1) await kept.keep(LIST, { query: { at: String(at) } }, at, stamp);
    await kept.read(LIST, { query: { at: '0' } });
    await kept.keep(LIST, {}, 'one more', stamp);
    expect(kept.has(LIST, { query: { at: '0' } })).toBe(true);
    expect(kept.has(LIST, { query: { at: '1' } })).toBe(false);
    await kept.keep(LIST, {}, 'x'.repeat(MAX_KEPT_ANSWER_CHARS), stamp);
    expect(kept.has(LIST, {})).toBe(false);
  });
});

describe('the kept answer first', () => {
  const read = async (from: { call: (route: string, init?: object) => Promise<unknown> }) => await from.call(LIST);

  test('it is shown, the machine is asked, and its answer is what comes back and is kept', async () => {
    const { kept } = world();
    const { asked, client } = machine(kept, ['one', 'two']);
    const shown: unknown[] = [];
    expect(await keptFirst(client, read, value => shown.push(value))).toBe('one');
    expect(shown).toEqual([]);
    expect(await keptFirst(client, read, value => shown.push(value))).toBe('two');
    expect(shown).toEqual(['one']);
    expect(asked).toEqual([LIST, LIST]);
    expect(await fromKept(client)?.call(LIST)).toBe('two');
  });

  test('a reader of two answers shows nothing while one of them is not kept', async () => {
    const { kept } = world();
    const { client } = machine(kept, ['one', 'one', 'mode']);
    await andKeep(client).call(LIST);
    const shown: unknown[] = [];
    const both = async (from: typeof client) => [await from.call(LIST), await from.call(ONE, { params })];
    expect(await keptFirst(client, both, value => shown.push(value))).toEqual(['one', 'mode']);
    expect(shown).toEqual([]);
  });

  test('read ahead, a kept answer is the answer and the machine is asked nothing; what is not kept is asked for', async () => {
    const { kept } = world();
    const { asked, client } = machine(kept, ['one']);
    expect(await keptFirst(client, read, () => undefined, { ahead: true })).toBe('one');
    expect(await keptFirst(client, read, () => undefined, { ahead: true })).toBe('one');
    expect(asked).toEqual([LIST]);
  });

  test('a press that changed it takes the kept answer away, also when its own answer was lost, and a read beside it is not kept', async () => {
    const { kept } = world();
    const { client } = machine(kept, ['on', refusal(0, 'gone')]);
    await andKeep(client).call(ONE, { params });
    const stamp = kept.stamp(ONE, { params });
    await client.call('PATCH /v1/ferrets/:ferretId/work-mode', { params }).catch(() => undefined);
    expect(kept.has(ONE, { params })).toBe(false);
    await kept.keep(ONE, { params }, 'read before the press', stamp);
    expect(kept.has(ONE, { params })).toBe(false);
  });

  test('a press at another address leaves a read that is under way alone: its answer is kept', async () => {
    const { kept } = world();
    const answer = Promise.withResolvers<unknown>();
    const { client } = machine(kept, [answer.promise, 'pressed']);
    const reading = andKeep(client).call(LIST);
    await client.call('POST /v1/usage/time-zone');
    answer.resolve(['one']);
    await reading;
    expect(kept.has(LIST, {})).toBe(true);
  });

  test('what this device may not see any more, or what is gone, is dropped; a lost line keeps it', async () => {
    const { kept } = world();
    const { client } = machine(kept, [
      'a',
      refusal(0, 'carrier_outage'),
      refusal(403, 'grant_not_granted'),
      'b',
      refusal(404, 'gone'),
    ]);
    const ask = () =>
      andKeep(client)
        .call(LIST)
        .catch(() => undefined);
    await ask();
    await ask();
    expect(kept.has(LIST, {})).toBe(true);
    await ask();
    expect(kept.has(LIST, {})).toBe(false);
    await ask();
    await ask();
    expect(kept.has(LIST, {})).toBe(false);
  });

  test('a miss is known as one, and a client the shell did not make keeps nothing and works as before', async () => {
    const { kept } = world();
    const miss = await fromKept(machine(kept, []).client)
      ?.call(LIST)
      .catch((error: unknown) => error);
    expect(isNotKept(miss)).toBe(true);
    const plain = { call: async () => 'answer' };
    expect(fromKept(plain)).toBeUndefined();
    expect(andKeep(plain)).toBe(plain);
    expect(
      await keptFirst(
        plain,
        from => from.call(),
        () => undefined,
        { ahead: true },
      ),
    ).toBe('answer');
  });
});

describe('sameAnswer', () => {
  test('plain data, maps and sets by what they hold; an instance only by being the same', () => {
    expect(sameAnswer({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
    expect(sameAnswer({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameAnswer([1], { 0: 1 })).toBe(false);
    expect(sameAnswer(new Map([['a', [1]]]), new Map([['a', [1]]]))).toBe(true);
    expect(sameAnswer(new Map([['a', [1]]]), new Map([['a', [2]]]))).toBe(false);
    expect(sameAnswer(new Set(['a']), new Set(['b']))).toBe(false);
    expect(sameAnswer(new Date(1), new Date(1))).toBe(true);
    class Held {
      readonly a = 1;
    }
    expect(sameAnswer(new Held(), new Held())).toBe(false);
  });
});
