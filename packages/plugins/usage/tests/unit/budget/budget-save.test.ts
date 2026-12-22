import { describe, expect, test } from 'bun:test';
import {
  type ApiRequest,
  type ConfigFileStatus,
  type ConfigWriteOutcome,
  headersFrom,
  queryFrom,
} from '@ferretry/kernel/contract';
import { type BudgetSaveConfig, budgetSave } from '../../../daemon/lib/budget-save.ts';

interface Sent {
  readonly change: unknown;
  readonly options: unknown;
}

/** A stand-in for the one config port, to say what the route SENDS and ANSWERS (the real writer is in Gate's integration test). */
const port = (input: {
  readonly before: ConfigFileStatus;
  readonly after: ConfigFileStatus;
  readonly outcome: ConfigWriteOutcome;
  readonly value?: unknown;
  readonly sent?: Sent[];
}): BudgetSaveConfig => {
  let written = false;
  return {
    etag: async () => 'e',
    file: (() => input.value) as never,
    fileState: () => (written ? input.after : input.before),
    writeAsOwner: (async (_def: unknown, _name: unknown, change: unknown, options: unknown) => {
      written = true;
      input.sent?.push({ change, options });
      return input.outcome;
    }) as never,
  };
};
/** The etag is REQUIRED on the route: a body that names none gets this one, unless the case is about leaving it out. */
const request = (body: unknown, ownEtag = false): ApiRequest =>
  ({
    method: 'PATCH',
    path: '/v1/usage/budget',
    query: queryFrom([]),
    headers: headersFrom({}),
    text: async () =>
      JSON.stringify(
        ownEtag || typeof body !== 'object' || body === null || 'etag' in body ? body : { ...body, etag: 'e1' },
      ),
  }) as never;
const said = async (config: BudgetSaveConfig, body: unknown) =>
  JSON.parse(String((await budgetSave(config)(request(body))).body)) as Record<string, any>;

const OK: ConfigFileStatus = { state: 'valid', inEffect: true, sentences: [] };
const HELD = (sentences: string[]): ConfigFileStatus => ({ state: 'held', inEffect: true, sentences });
const WRITTEN: ConfigWriteOutcome = { kind: 'written', etag: 'e2', loosened: [] };
const LOWER = { daily: { trigger: 2, hard: 4 } };

describe('what the budget save sends to the writer', () => {
  test('a login is ONE entry merged one level into `budgets`; `null` removes it (sent as undefined); an etag is the guard', async () => {
    const sent: Sent[] = [];
    const config = port({ before: OK, after: OK, outcome: WRITTEN, sent });
    await said(config, { login: 'beta', budget: LOWER, etag: 'e1' });
    await said(config, { login: 'beta', budget: null, etag: 'e7' });
    expect(sent[0]).toEqual({
      change: { patch: { budgets: { beta: LOWER } }, within: ['budgets'] },
      options: { ifMatch: 'e1' },
    });
    expect(sent[1]).toEqual({
      change: { patch: { budgets: { beta: undefined } }, within: ['budgets'] },
      options: { ifMatch: 'e7' },
    });
  });

  test('the zone is a top-level key on its own: no `within`', async () => {
    const sent: Sent[] = [];
    await said(port({ before: OK, after: OK, outcome: WRITTEN, sent }), { timeZone: 'Asia/Singapore' });
    expect(sent).toEqual([{ change: { patch: { timeZone: 'Asia/Singapore' } }, options: { ifMatch: 'e1' } }]);
  });
});

describe('what the budget save says it did', () => {
  test('the answer is the version IN EFFECT: its budgets and its zone (absent when the file names none)', async () => {
    const value = { budgets: { alpha: LOWER }, timeZone: 'UTC' };
    const answer = await said(port({ before: OK, after: OK, outcome: WRITTEN, value }), {
      login: 'beta',
      budget: LOWER,
    });
    expect([answer.outcome, answer.etag, answer.budgets, answer.timeZone]).toEqual([
      'applied',
      'e2',
      value.budgets,
      'UTC',
    ]);
    const bare = await said(port({ before: OK, after: OK, outcome: WRITTEN }), { login: 'beta', budget: LOWER });
    expect(bare.budgets).toEqual({});
    expect('timeZone' in bare).toBe(false);
  });

  test('a file that has a problem AFTER the save says so: `problem`, no text, no value', async () => {
    const config = port({
      before: OK,
      after: { state: 'invalid', inEffect: true, sentences: ['budgets: Invalid input'] },
      outcome: WRITTEN,
    });
    const answer = await said(config, { login: 'beta', budget: LOWER });
    expect(answer.problem).toBe(true);
    expect(answer.waiting).toEqual([]);
    expect(JSON.stringify(answer)).not.toContain('Invalid input');
    expect(
      (await said(port({ before: OK, after: OK, outcome: WRITTEN }), { login: 'beta', budget: LOWER })).problem,
    ).toBe(false);
  });

  test('`replaced` is the waiting sentences that NO LONGER wait; `waiting` is the ones that still do; nothing waited = nothing replaced', async () => {
    const config = port({
      before: HELD([
        'login "alpha"\'s weekly hard limit in dollars goes up from 100 to 500',
        'login "beta"\'s daily hard limit in dollars goes up from 8 to 80',
      ]),
      after: HELD(['login "alpha"\'s weekly hard limit in dollars goes up from 100 to 500']),
      outcome: WRITTEN,
    });
    const answer = await said(config, { login: 'beta', budget: { daily: { trigger: 5, hard: 8 } } });
    expect(answer.replaced).toEqual(['login "beta"\'s daily hard limit in dollars goes up from 8 to 80']);
    expect(answer.waiting).toEqual(['login "alpha"\'s weekly hard limit in dollars goes up from 100 to 500']);
    const none = await said(
      port({ before: OK, after: HELD(['x']), outcome: { kind: 'held', etag: 'e3', id: 'i', sentences: ['x'] } }),
      { timeZone: 'UTC' },
    );
    expect([none.outcome, none.replaced, none.waiting]).toEqual(['pending', [], ['x']]);
  });
});

describe('what the budget save refuses', () => {
  test('a file that does not check is the writer’s to handle: the save is sent as it is, never refused here', async () => {
    const sent: Sent[] = [];
    const config = port({
      before: { state: 'invalid', inEffect: true, sentences: ['x'] },
      after: OK,
      outcome: WRITTEN,
      sent,
    });
    expect((await said(config, { login: 'beta', budget: LOWER })).outcome).toBe('applied');
    expect(sent).toHaveLength(1);
  });

  test('a file that moved is a 409 and a text the schema refuses is a 422 that says only HOW MANY problems, never the file’s own words', async () => {
    const conflict = port({ before: OK, after: OK, outcome: { kind: 'conflict' } as never });
    await expect(budgetSave(conflict)(request({ login: 'beta', budget: LOWER, etag: 'old' }))).rejects.toMatchObject({
      status: 409,
      code: 'config_conflict',
    });
    const refused = port({
      before: OK,
      after: OK,
      // A hostile key quoted raw by an issue: ESC, a bidi override and a line break.
      outcome: {
        kind: 'refused',
        issues: [{ message: 'unknown key "\u001b[2K\u202eevil\nfake line"' }, { message: 'a zone nobody knows' }],
      } as never,
    });
    const error = await budgetSave(refused)(request({ timeZone: 'UTC' })).catch((cause: unknown) => cause);
    expect(error).toMatchObject({
      status: 422,
      code: 'config_invalid',
      message: 'usage.yaml does not check (2 problems); nothing was written',
    });
  });

  test('a save that names no etag is a 400 before the writer is asked (the etag is required)', async () => {
    const sent: Sent[] = [];
    const config = port({ before: OK, after: OK, outcome: WRITTEN, sent });
    await expect(budgetSave(config)(request({ login: 'beta', budget: LOWER, from: null }, true))).rejects.toMatchObject(
      {
        status: 400,
      },
    );
    await expect(budgetSave(config)(request({ timeZone: 'UTC', from: null }, true))).rejects.toMatchObject({
      status: 400,
    });
    expect(sent).toEqual([]);
  });

  test('a body that is not exactly one login with its budget, or the zone alone, is a 400 before the writer is asked', async () => {
    const sent: Sent[] = [];
    const config = port({ before: OK, after: OK, outcome: WRITTEN, sent });
    for (const body of [
      {},
      { login: 'beta' },
      { login: 'beta', budget: LOWER, timeZone: 'UTC' },
      { timeZone: 'Not/AZone' },
      { login: 'Beta', budget: LOWER },
    ])
      await expect(budgetSave(config)(request(body))).rejects.toMatchObject({ status: 400 });
    expect(sent).toEqual([]);
  });

  describe('the edit says what it STARTED FROM (round 4): the route writes only when that is what is in effect now', () => {
    // weekly FIRST: the body schema puts the keys back in its own order (daily, weekly), so only the sort makes these two equal.
    const IN_EFFECT = { budgets: { work: { weekly: { hard: 100 }, daily: { hard: 20 } } }, timeZone: 'Asia/Tokyo' };
    const conflict = async (config: BudgetSaveConfig, body: unknown) =>
      await budgetSave(config)(request(body)).catch((cause: unknown) => cause);

    test('the same entry, in another key order, is the one in effect: it is written', async () => {
      const sent: Sent[] = [];
      const config = port({ before: OK, after: OK, outcome: WRITTEN, value: IN_EFFECT, sent });
      const answer = await said(config, {
        login: 'work',
        budget: { daily: { hard: 10 }, weekly: { hard: 100 } },
        from: { weekly: { hard: 100 }, daily: { hard: 20 } },
      });
      expect(answer.outcome).toBe('applied');
      expect(sent).toHaveLength(1);
    });

    test('another entry than the one in effect is a 409 config_conflict and nothing is written', async () => {
      const sent: Sent[] = [];
      const config = port({ before: OK, after: OK, outcome: WRITTEN, value: IN_EFFECT, sent });
      expect(
        await conflict(config, {
          login: 'work',
          budget: { daily: { hard: 10 } },
          from: { daily: { hard: 20 }, weekly: { hard: 500 } },
        }),
      ).toMatchObject({ status: 409, code: 'config_conflict' });
      // A login that has no entry in effect, and an edit that says it began from one.
      expect(
        await conflict(config, { login: 'other', budget: { daily: { hard: 10 } }, from: { daily: { hard: 20 } } }),
      ).toMatchObject({ status: 409, code: 'config_conflict' });
      expect(sent).toEqual([]);
    });

    test('a new login that began from nothing is written, and so is a login called "constructor" (the prototype is no entry)', async () => {
      const sent: Sent[] = [];
      const config = port({ before: OK, after: OK, outcome: WRITTEN, value: IN_EFFECT, sent });
      for (const login of ['other', 'constructor'])
        expect((await said(config, { login, budget: LOWER, from: null })).outcome).toBe('applied');
      expect(sent).toHaveLength(2);
    });

    test('a file with nothing in effect: every login began from nothing', async () => {
      const sent: Sent[] = [];
      const config = port({ before: OK, after: OK, outcome: WRITTEN, value: undefined, sent });
      expect((await said(config, { login: 'work', budget: LOWER, from: null })).outcome).toBe('applied');
      expect(sent).toHaveLength(1);
    });

    test('the zone call says the zone it began with: another zone is a 409, the same one (or none, when none is named) is written', async () => {
      const sent: Sent[] = [];
      const config = port({ before: OK, after: OK, outcome: WRITTEN, value: IN_EFFECT, sent });
      expect(await conflict(config, { timeZone: 'UTC', from: 'Europe/London' })).toMatchObject({
        status: 409,
        code: 'config_conflict',
      });
      expect(sent).toEqual([]);
      expect((await said(config, { timeZone: 'UTC', from: 'Asia/Tokyo' })).outcome).toBe('applied');
      const none = port({ before: OK, after: OK, outcome: WRITTEN, value: { budgets: {} }, sent });
      expect((await said(none, { timeZone: 'UTC', from: null })).outcome).toBe('applied');
      expect(await conflict(none, { timeZone: 'UTC', from: 'Asia/Tokyo' })).toMatchObject({ status: 409 });
    });
  });

  describe('one budget save at a time', () => {
    const deferred = () => {
      let release: () => void = () => undefined;
      const done = new Promise<void>(resolve => (release = resolve));
      return { done, release };
    };

    test('a second save does not reach the writer before the first has finished, and each is answered', async () => {
      const gate = deferred();
      const order: string[] = [];
      let calls = 0;
      const config: BudgetSaveConfig = {
        etag: async () => 'e',
        file: (() => undefined) as never,
        fileState: () => OK,
        writeAsOwner: (async () => {
          calls += 1;
          const mine = calls;
          order.push(`start ${String(mine)}`);
          if (mine === 1) await gate.done;
          order.push(`end ${String(mine)}`);
          return WRITTEN;
        }) as never,
      };
      const route = budgetSave(config);
      const first = route(request({ login: 'work', budget: LOWER }));
      const second = route(request({ login: 'other', budget: LOWER }));
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(order).toEqual(['start 1']);
      gate.release();
      expect((await first).status).toBe(200);
      expect((await second).status).toBe(200);
      expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
    });

    test('a save that FAILS does not block the next one', async () => {
      let calls = 0;
      const config: BudgetSaveConfig = {
        etag: async () => 'e',
        file: (() => undefined) as never,
        fileState: () => OK,
        writeAsOwner: (async () => {
          calls += 1;
          if (calls === 1) throw new Error('the writer failed');
          return WRITTEN;
        }) as never,
      };
      const route = budgetSave(config);
      const first = route(request({ login: 'work', budget: LOWER })).catch((cause: unknown) => cause);
      const second = route(request({ login: 'other', budget: LOWER }));
      expect(await first).toBeInstanceOf(Error);
      expect((await second).status).toBe(200);
    });
  });
});
