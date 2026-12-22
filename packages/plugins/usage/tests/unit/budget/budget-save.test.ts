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
const request = (body: unknown): ApiRequest =>
  ({
    method: 'PATCH',
    path: '/v1/usage/budget',
    query: queryFrom([]),
    headers: headersFrom({}),
    text: async () => JSON.stringify(body),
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
    await said(config, { login: 'beta', budget: null });
    expect(sent[0]).toEqual({
      change: { patch: { budgets: { beta: LOWER } }, within: ['budgets'] },
      options: { ifMatch: 'e1' },
    });
    expect(sent[1]).toEqual({ change: { patch: { budgets: { beta: undefined } }, within: ['budgets'] }, options: {} });
  });

  test('the zone is a top-level key on its own: no `within`', async () => {
    const sent: Sent[] = [];
    await said(port({ before: OK, after: OK, outcome: WRITTEN, sent }), { timeZone: 'Asia/Singapore' });
    expect(sent).toEqual([{ change: { patch: { timeZone: 'Asia/Singapore' } }, options: {} }]);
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
});
