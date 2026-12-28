import { describe, expect, test } from 'bun:test';
import { answerAsk, answerReasonOf, type AsksClient, reasonOf } from '../../../app/features/asks/asks-api.ts';

const refusal = (code: string) => Object.assign(new Error(`the daemon said ${code}`), { status: 409, code });

const scripted = (post: () => unknown) => {
  const calls: { route: string; headers?: Record<string, string> }[] = [];
  const client = {
    call: async (route: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ route, ...(init?.headers === undefined ? {} : { headers: init.headers }) });
      if (route.startsWith('POST')) return await post();
      return { items: [] };
    },
    subscribe: () => () => undefined,
  } as unknown as AsksClient;
  return { client, calls };
};

describe('answerAsk is exactly-once (CORE-6b r1 B3)', () => {
  test('a 409 outcome_unknown reads the board (the reconcile read) and resolves may-have-applied, with no second POST', async () => {
    const { client, calls } = scripted(() => {
      throw refusal('outcome_unknown');
    });
    await expect(answerAsk(client, 'f1', { action: 'dismiss', id: 'A1' })).resolves.toBe('may-have-applied');
    expect(calls.map(call => call.route)).toEqual([
      'POST /v1/ferrets/:ferretId/agenda',
      'GET /v1/ferrets/:ferretId/agenda',
    ]);
  });

  test('a 200 "applied, answer not kept" resolves applied after the reconcile read, with no second POST (X2)', async () => {
    const { client, calls } = scripted(() => ({
      replayed: true,
      answerKept: false,
      reconcile: 'GET /v1/ferrets/:ferretId/agenda',
      note: 'too big to keep',
    }));
    await expect(answerAsk(client, 'f1', { action: 'dismiss', id: 'A1' })).resolves.toBe('applied');
    expect(calls.map(call => call.route)).toEqual([
      'POST /v1/ferrets/:ferretId/agenda',
      'GET /v1/ferrets/:ferretId/agenda',
    ]);
  });

  test('a refusal that is not a receipt answer rejects with the daemon’s own sentence', async () => {
    const { client } = scripted(() => {
      throw Object.assign(new Error('That ask was answered already.'), { status: 409, code: 'ask_changed' });
    });
    await expect(answerAsk(client, 'f1', { action: 'dismiss', id: 'A1' })).rejects.toThrow('answered already');
  });

  test('a first answer is applied', async () => {
    const { client } = scripted(() => ({}));
    await expect(answerAsk(client, 'f1', { action: 'dismiss', id: 'A1' })).resolves.toBe('applied');
  });
});

describe('what a failure says', () => {
  const unfit = Object.assign(new Error('[ { "code": "invalid_value", "path": [ "moreOpen" ] } ]'), {
    name: 'ZodError',
  });

  test('a read that does not fit says to update or try again, never the checker’s own words', () => {
    expect(reasonOf(unfit)).toBe('Update this computer or try again.');
  });

  test('an ANSWER whose reply does not fit says it may have gone through, never "try again"', () => {
    expect(answerReasonOf(unfit)).toBe('The answer may have gone through. Look again before you send it twice.');
    expect(answerReasonOf(new Error('refused'))).toBe('refused');
  });
});
