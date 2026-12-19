/** U5: a Codex rollout's events as the records the turn watch and the live readout read: kinds and counts, no text. */
import { describe, expect, test } from 'bun:test';
import { LOGIN_ENDED_CODE } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { CodexTranscriptParser } from '../../daemon/lib/transcript/codex.ts';
import { loginEndedError, markCutWindow, tailRecordOf } from '../../daemon/lib/transcript/tail-record.ts';

const AT = '2026-11-08T10:00:00.000Z';
const parser = new CodexTranscriptParser();
const records = (...lines: unknown[]) =>
  lines.flatMap((line, index) =>
    parser.parseRecord(line, { source: 'rollout.jsonl', line: index + 1, sessionId: 's1' }).events.flatMap(event => {
      const record = tailRecordOf(event, text => text);
      return record === undefined ? [] : [record];
    }),
  );

describe('markCutWindow', () => {
  const work = { kind: 'work' } as const;
  const usage = { kind: 'usage', inputTokens: 1 } as const;

  test('BG-041 a cut window with no user or agent message, work or turn boundary read whole is marked as at work', () => {
    expect(markCutWindow([], true)).toEqual([work]);
    expect(markCutWindow([usage], true)).toEqual([usage, work]);
    expect(markCutWindow([{ kind: 'compaction' }, { kind: 'error' }], true)).toEqual([
      { kind: 'compaction' },
      { kind: 'error' },
      work,
    ]);
    expect(markCutWindow([], false)).toEqual([]);
    expect(markCutWindow([usage], false)).toEqual([usage]);
  });

  test('BG-041 a developer or system note after the cut record is marked too: the fold skips it, so it decides nothing', () => {
    for (const role of ['developer', 'system'] as const) {
      const note = { kind: 'message', role } as const;
      expect(markCutWindow([note], true)).toEqual([note, work]);
      expect(markCutWindow([usage, note], true)).toEqual([usage, note, work]);
    }
  });

  test('BG-041 a user or agent message, work or a turn boundary read whole decides the turn itself, so a finished turn finishes', () => {
    const assistant = { kind: 'message', role: 'assistant' } as const;
    const user = { kind: 'message', role: 'user' } as const;
    const completed = { kind: 'turn', state: 'completed' } as const;
    expect(markCutWindow([assistant], true)).toEqual([assistant]);
    expect(markCutWindow([user], true)).toEqual([user]);
    expect(markCutWindow([work], true)).toEqual([work]);
    expect(markCutWindow([completed, usage], true)).toEqual([completed, usage]);
    // A final message after a developer note still ends it: nothing is added.
    const note = { kind: 'message', role: 'developer' } as const;
    expect(markCutWindow([note, assistant, completed], true)).toEqual([note, assistant, completed]);
  });
});

describe('tailRecordOf', () => {
  test('G161 a vault value that crosses the 200-character cut is masked whole BEFORE the notice is cut, so no prefix survives', () => {
    const secret = `sk-live-${'q'.repeat(60)}`;
    const message = `${'a'.repeat(170)} ${secret} tail`;
    const [event] = parser
      .parseRecord(
        {
          timestamp: AT,
          type: 'event_msg',
          payload: { type: 'task_complete', error: { message, codex_error_info: 'usage_limit_exceeded' } },
        },
        { source: 'rollout.jsonl', line: 1, sessionId: 's1' },
      )
      .events.filter(each => each.kind === 'error');
    if (event === undefined) throw new Error('the failure is an error event');
    const record = tailRecordOf(event, text => text.replaceAll(secret, '*'.repeat(secret.length)));
    const notice = record?.kind === 'error' ? (record.notice ?? '') : '';
    expect(notice.length).toBeGreaterThan(0);
    expect(notice.length).toBeLessThanOrEqual(200);
    expect(notice).not.toContain('sk-');
  });

  test('a turn boundary and a usage-limit failure keep their kind, code and short notice, and nothing else is said', () => {
    const tail = records(
      { timestamp: AT, type: 'event_msg', payload: { type: 'task_started' } },
      {
        timestamp: AT,
        type: 'event_msg',
        payload: {
          type: 'task_complete',
          error: { message: 'You hit your usage limit.\nSECRET second line', codex_error_info: 'usage_limit_exceeded' },
        },
      },
    );
    expect(tail.map(record => record.kind)).toEqual(['turn', 'turn', 'error']);
    const error = tail.find(record => record.kind === 'error');
    expect(error).toMatchObject({ code: 'usage_limit_exceeded', notice: 'You hit your usage limit.' });
    expect(JSON.stringify(tail)).not.toContain('SECRET');
  });
});

describe('tailRecordOf — the model Codex applied', () => {
  test('a real turn_context line becomes a settings record with the model, effort and tier, and no text', () => {
    expect(
      records({
        timestamp: AT,
        type: 'turn_context',
        payload: { model: 'gpt-6.1-sol', effort: 'high', service_tier: 'priority', cwd: '/SECRET/path' },
      }),
    ).toEqual([
      { kind: 'settings', at: AT as Instant, model: 'gpt-6.1-sol', reasoningEffort: 'high', serviceTier: 'priority' },
    ]);
  });

  test('a turn_context that states only the model carries only the model', () => {
    expect(records({ timestamp: AT, type: 'turn_context', payload: { model: 'gpt-6.1-sol' } })).toEqual([
      { kind: 'settings', at: AT as Instant, model: 'gpt-6.1-sol' },
    ]);
  });
});

describe('tailRecordOf over events of every kind', () => {
  const base = { harness: 'codex' as const, timestamp: AT };
  const INSTANT = AT as Instant;
  const tailOf = (event: Parameters<typeof tailRecordOf>[0]) => tailRecordOf(event, text => text);

  test('a message keeps its role and where it came from, and a tool’s message is a system one', () => {
    expect(tailOf({ ...base, kind: 'message', role: 'user', text: 'hi', inputSource: 'native-queue' })).toEqual({
      kind: 'message',
      role: 'user',
      at: INSTANT,
      inputSource: 'native-queue',
    });
    expect(tailOf({ ...base, kind: 'message', role: 'tool', text: 'out' })).toEqual({
      kind: 'message',
      role: 'system',
      at: INSTANT,
    });
  });

  test('work is reasoning, a tool call or a tool result, with no text, and an event without a time carries none', () => {
    const { timestamp: _unused, ...untimed } = base;
    expect(
      tailOf({ ...untimed, role: 'assistant', kind: 'reasoning', text: 'secret thoughts', format: 'reasoning' }),
    ).toEqual({
      kind: 'work',
    });
    expect(tailOf({ ...base, role: 'assistant', kind: 'tool-call', call: { id: 'c', name: 'n', input: {} } })).toEqual({
      kind: 'work',
      at: INSTANT,
    });
    expect(
      tailOf({ ...base, role: 'tool', kind: 'tool-result', result: { callId: 'c', content: null, isError: false } }),
    ).toEqual({ kind: 'work', at: INSTANT });
  });

  test('a usage record keeps every count it has, the call it belongs to, and nothing it does not have', () => {
    expect(
      tailOf({
        ...base,
        role: 'system',
        kind: 'usage',
        messageId: 'm1',
        usage: {
          inputTokens: 10,
          outputTokens: 2,
          cachedInputTokens: 6,
          cacheCreationInputTokens: 1,
          contextTokens: 12,
        },
      }),
    ).toEqual({
      kind: 'usage',
      at: INSTANT,
      call: 'm1',
      inputTokens: 10,
      outputTokens: 2,
      cachedInputTokens: 6,
      cacheCreationInputTokens: 1,
      contextTokens: 12,
    });
    expect(tailOf({ ...base, role: 'system', kind: 'usage', usage: {} })).toEqual({ kind: 'usage', at: INSTANT });
  });

  test('a compaction keeps its trigger and its counts when the harness stated them', () => {
    expect(
      tailOf({
        ...base,
        role: 'system',
        kind: 'compaction',
        trigger: 'auto',
        tokensBefore: 90_000,
        tokensAfter: 4_000,
      }),
    ).toEqual({ kind: 'compaction', at: INSTANT, trigger: 'auto', tokensBefore: 90_000, tokensAfter: 4_000 });
    expect(tailOf({ ...base, role: 'system', kind: 'compaction' })).toEqual({ kind: 'compaction', at: INSTANT });
  });

  test('settings keep only the model, effort and tier; an error with no words has no notice; an attachment is dropped', () => {
    expect(tailOf({ ...base, role: 'system', kind: 'error', error: { message: '   ', recoverable: true } })).toEqual({
      kind: 'error',
      at: INSTANT,
    });
    expect(
      tailOf({
        ...base,
        role: 'system',
        kind: 'settings',
        settings: { model: 'gpt-6.1-sol', reasoningEffort: 'high', serviceTier: 'priority' },
      }),
    ).toEqual({
      kind: 'settings',
      at: INSTANT,
      model: 'gpt-6.1-sol',
      reasoningEffort: 'high',
      serviceTier: 'priority',
    });
    expect(
      tailOf({ ...base, role: 'user', kind: 'attachment', attachment: { kind: 'image', data: 'QUJD' } }),
    ).toBeUndefined();
  });
});

describe('P3b a dead Codex login is a hint, never a guess from free text', () => {
  const FIXTURES = `${import.meta.dir}/../fixtures/codex/login-ended`;
  const tailOfFixture = async (name: string) => {
    const lines = (await Bun.file(`${FIXTURES}/${name}.jsonl`).text())
      .split('\n')
      .filter(line => line !== '')
      .map(line => JSON.parse(line) as unknown);
    return records(...lines);
  };
  const errorOf = (tail: Awaited<ReturnType<typeof tailOfFixture>>) => tail.find(record => record.kind === 'error');

  test.each([
    'dead-401-measured',
    'refresh-expired',
    'refresh-revoked',
    'refresh-reused',
    'refresh-other-account',
    'recovery-unavailable',
    'code-unauthorized',
  ])('%s: the failed turn carries the login-ended code and its own first line', async name => {
    const error = errorOf(await tailOfFixture(name));
    expect(error).toMatchObject({ kind: 'error', code: LOGIN_ENDED_CODE });
    expect(LOGIN_ENDED_CODE).toBe('login-ended');
    expect(error?.kind === 'error' ? (error.notice ?? '').length : 0).toBeGreaterThan(0);
  });

  test.each([
    ['not-502', 'other'],
    ['not-stream-disconnect', 'other'],
    ['not-overloaded', 'server_overloaded'],
    ['not-usage-limit', 'usage_limit_exceeded'],
    ['not-quoted-in-error', 'other'],
  ])('%s: any other failure keeps the harness code and raises no hint', async (name, code) => {
    expect(errorOf(await tailOfFixture(name))).toMatchObject({ kind: 'error', code });
  });

  test('an agent quoting the sentence in a message or a tool output is no failure at all, so nothing is hinted', async () => {
    const tail = await tailOfFixture('not-quoting-transcript');
    expect(tail.some(record => record.kind === 'error')).toBe(false);
    expect(JSON.stringify(tail)).not.toContain('login-ended');
    expect(JSON.stringify(tail)).not.toContain('sign in');
  });

  test('loginEndedError reads only the START of the first line, and never turns a quota failure into a dead login', () => {
    expect(
      loginEndedError('other', 'Your access token could not be refreshed. Please log out and sign in again.'),
    ).toBe(true);
    expect(loginEndedError('other', 'YOUR ACCESS TOKEN COULD NOT BE REFRESHED')).toBe(true);
    expect(loginEndedError(undefined, 'unexpected status 401 Unauthorized: Missing bearer')).toBe(true);
    expect(loginEndedError(undefined, '{"type":"error","status":401,"error":{"type":"authentication_error"}}')).toBe(
      true,
    );
    expect(loginEndedError('unauthorized', '')).toBe(true);
    expect(loginEndedError('other', 'ran: unexpected status 401 Unauthorized')).toBe(false);
    expect(loginEndedError('other', 'unexpected status 4010 not a thing')).toBe(false);
    expect(loginEndedError('other', '{"type":"error","status":400}')).toBe(false);
    expect(loginEndedError('usage_limit_exceeded', 'unexpected status 401 Unauthorized')).toBe(false);
    expect(loginEndedError('unauthorized_client', 'whatever')).toBe(false);
    expect(loginEndedError(undefined, '')).toBe(false);
  });

  test('the hint keeps the notice masked and bounded, and the secret second line never leaves', () => {
    const secret = `sk-live-${'q'.repeat(40)}`;
    const [event] = parser
      .parseRecord(
        {
          timestamp: AT,
          type: 'event_msg',
          payload: {
            type: 'task_complete',
            error: {
              message: `unexpected status 401 Unauthorized: bad ${secret} ${'x'.repeat(300)}\nSECOND ${secret}`,
              codex_error_info: 'other',
            },
          },
        },
        { source: 'rollout.jsonl', line: 1, sessionId: 's1' },
      )
      .events.filter(each => each.kind === 'error');
    if (event === undefined) throw new Error('the failure is an error event');
    const record = tailRecordOf(event, text => text.replaceAll(secret, '*'.repeat(secret.length)));
    expect(record).toMatchObject({ kind: 'error', code: LOGIN_ENDED_CODE });
    const notice = record?.kind === 'error' ? (record.notice ?? '') : '';
    expect(notice.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(record)).not.toContain('sk-');
    expect(JSON.stringify(record)).not.toContain('SECOND');
  });
});
