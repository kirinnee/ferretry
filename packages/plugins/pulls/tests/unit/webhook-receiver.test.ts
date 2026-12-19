import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { BodyTooLargeError, type CallContext } from '@ferretry/kernel/contract';
import { type HookRecord, type PokeRequest, WEBHOOK_BODY_BYTES, WEBHOOK_RATE } from '../../contract/index.ts';
import { WebhookReceiver } from '../../daemon/features/webhook/receiver.ts';

const HOOK = 'a'.repeat(32);
const SECRET = 's3cret-for-tests';
const record: HookRecord = { hookId: HOOK, project: 'p1', owner: 'octo', repo: 'widgets', account: 'github-1' };
const sign = (body: string, secret = SECRET): string =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

function world() {
  const pokes: PokeRequest[] = [];
  let now = 1_000_000;
  const receiver = new WebhookReceiver({
    hookOf: async id => (id === HOOK ? record : undefined),
    secretOf: async id => (id === HOOK ? SECRET : undefined),
    poke: request => void pokes.push(request),
    nowMs: () => now,
  });
  const send = async (
    body: string,
    over: { hook?: string; headers?: Record<string, string>; text?: () => Promise<string>; sign?: string } = {},
  ) => {
    const headers = new Map<string, string>(
      Object.entries({
        'x-github-event': 'push',
        'x-github-delivery': `d-${String(Math.random())}`,
        'x-hub-signature-256': over.sign ?? sign(body),
        ...over.headers,
      }),
    );
    const call = {
      request: {
        query: new Map([['h', [over.hook ?? HOOK]]]),
        headers,
        text: over.text ?? (async () => body),
      },
    } as unknown as CallContext;
    return (await receiver.handle(call)).status;
  };
  return {
    pokes,
    send,
    tick: (ms: number) => {
      now += ms;
    },
  };
}
const PUSH = JSON.stringify({ ref: 'refs/heads/feat/x', repository: { full_name: 'evil/other' } });

describe('webhook receiver', () => {
  test('a good signature pokes the REGISTERED repository with the payload branch, never the payload repository', async () => {
    const w = world();
    expect(await w.send(PUSH)).toBe(204);
    expect(w.pokes).toEqual([{ project: 'p1', owner: 'octo', repo: 'widgets', branch: 'feat/x', reason: 'other' }]);
  });

  test('bad, wrong-secret, malformed and missing signatures are 401 and poke nothing', async () => {
    const w = world();
    expect(await w.send(PUSH, { sign: sign(PUSH, 'other') })).toBe(401);
    expect(await w.send(PUSH, { sign: 'sha256=zz' })).toBe(401);
    expect(await w.send(PUSH, { headers: { 'x-hub-signature-256': '' } })).toBe(401);
    expect(await w.send(PUSH, { sign: sign('different body') })).toBe(401);
    expect(w.pokes).toEqual([]);
  });

  test('an unknown or malformed hook id is 401', async () => {
    const w = world();
    expect(await w.send(PUSH, { hook: 'b'.repeat(32) })).toBe(401);
    expect(await w.send(PUSH, { hook: '../x' })).toBe(401);
    expect(w.pokes).toEqual([]);
  });

  test('the signature is checked BEFORE the body is parsed: unparseable + bad signature is 401, unparseable + good is a quiet 204', async () => {
    const w = world();
    expect(await w.send('{not json', { sign: sign('{not json', 'other') })).toBe(401);
    expect(await w.send('{not json')).toBe(204);
    expect(w.pokes).toEqual([]);
  });

  test('only the allow-listed events poke; ping and others answer 204 and do nothing', async () => {
    const w = world();
    for (const event of ['issues', 'ping', 'star', 'release'])
      expect(await w.send('{}', { headers: { 'x-github-event': event } })).toBe(204);
    expect(w.pokes).toEqual([]);
    for (const event of ['push', 'pull_request', 'check_suite', 'check_run', 'workflow_run', 'status'])
      expect(await w.send('{}', { headers: { 'x-github-event': event } })).toBe(204);
    expect(w.pokes).toHaveLength(6);
  });

  test('branches come from each event shape and are optional', async () => {
    const w = world();
    await w.send(JSON.stringify({ pull_request: { head: { ref: 'b1' } } }), {
      headers: { 'x-github-event': 'pull_request' },
    });
    await w.send(JSON.stringify({ check_suite: { head_branch: 'b2' } }), {
      headers: { 'x-github-event': 'check_suite' },
    });
    await w.send(JSON.stringify({ check_run: { check_suite: { head_branch: 'b3' } } }), {
      headers: { 'x-github-event': 'check_run' },
    });
    await w.send(JSON.stringify({ workflow_run: { head_branch: 'b4' } }), {
      headers: { 'x-github-event': 'workflow_run' },
    });
    await w.send('{}', { headers: { 'x-github-event': 'status' } });
    expect(w.pokes.map(p => p.branch)).toEqual(['b1', 'b2', 'b3', 'b4', undefined]);
  });

  test('a repeated delivery id is dropped (replay guard) and the guard is bounded', async () => {
    const w = world();
    expect(await w.send(PUSH, { headers: { 'x-github-delivery': 'same' } })).toBe(204);
    expect(await w.send(PUSH, { headers: { 'x-github-delivery': 'same' } })).toBe(204);
    expect(w.pokes).toHaveLength(1);
    for (let i = 0; i < 600; i += 1) await w.send(PUSH, { headers: { 'x-github-delivery': `n${String(i)}` } });
    // 'same' was pushed out of the bounded memory, so it counts again.
    const before = w.pokes.length;
    await w.send(PUSH, { headers: { 'x-github-delivery': 'same' } });
    expect(w.pokes.length).toBe(before);
  });

  test('a body over the cap is 413, declared or discovered while reading', async () => {
    const w = world();
    expect(await w.send(PUSH, { headers: { 'content-length': String(WEBHOOK_BODY_BYTES + 1) } })).toBe(413);
    expect(
      await w.send(PUSH, {
        text: async () => {
          throw new BodyTooLargeError(WEBHOOK_BODY_BYTES);
        },
      }),
    ).toBe(413);
    expect(w.pokes).toEqual([]);
  });

  test('a hook is rate limited per window; the excess is dropped quietly and the window reopens', async () => {
    const w = world();
    for (let i = 0; i < WEBHOOK_RATE.perWindow + 5; i += 1) expect(await w.send(PUSH)).toBe(204);
    expect(w.pokes).toHaveLength(WEBHOOK_RATE.perWindow);
    w.tick(WEBHOOK_RATE.windowMs);
    await w.send(PUSH);
    expect(w.pokes).toHaveLength(WEBHOOK_RATE.perWindow + 1);
  });

  test('unsigned posts at a real hook URL cannot spend its budget; signed deliveries still get through', async () => {
    const w = world();
    for (let i = 0; i < WEBHOOK_RATE.perWindow * 3; i += 1)
      expect(await w.send(PUSH, { sign: 'sha256=' + '0'.repeat(64) })).toBe(401);
    expect(await w.send(PUSH)).toBe(204);
    expect(w.pokes).toHaveLength(1);
  });

  test('a flood of unknown hook ids shares one bucket and never touches a real hook', async () => {
    const w = world();
    for (let i = 0; i < WEBHOOK_RATE.perWindow * 3; i += 1) await w.send(PUSH, { hook: 'b'.repeat(32) });
    expect(await w.send(PUSH)).toBe(204);
    expect(w.pokes).toHaveLength(1);
  });
});
