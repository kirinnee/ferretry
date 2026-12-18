import { describe, expect, test } from 'bun:test';
import { parseServerMessage } from '../../daemon/lib/app-server/events.ts';
import {
  answer,
  CodexRpc,
  notification,
  refuse,
  RPC_DEFAULT_TIMEOUT_MS,
  RPC_METHOD_NOT_FOUND,
} from '../../daemon/lib/app-server/rpc.ts';

const reply = (rpcId: number | string, result: unknown = {}) => ({ type: 'reply', rpcId, result }) as const;
const failure = (rpcId: number | string, message = 'no', code?: number) =>
  ({ type: 'rpc-error', rpcId, message, ...(code === undefined ? {} : { code }) }) as const;

describe('requests and their replies', () => {
  test('ids go up from 1; params are left out when there are none', () => {
    const rpc = new CodexRpc();
    expect(rpc.request('thread/start', { cwd: '/w' }, 0)).toEqual({
      id: 1,
      method: 'thread/start',
      params: { cwd: '/w' },
    });
    expect(rpc.request('account/rateLimits/read', undefined, 0)).toEqual({ id: 2, method: 'account/rateLimits/read' });
    expect(rpc.pending).toBe(2);
  });

  test('a reply resolves its own request, by id, whatever order they come in', () => {
    const rpc = new CodexRpc();
    rpc.request('a', 1, 0);
    rpc.request('b', 2, 0);
    expect(rpc.receive(reply(2, 'B'))).toEqual({ type: 'reply', id: 2, method: 'b', result: 'B' });
    expect(rpc.receive(reply(1, 'A'))).toEqual({ type: 'reply', id: 1, method: 'a', result: 'A' });
    expect(rpc.pending).toBe(0);
  });

  test('a refusal resolves its request as a failure, with or without a code', () => {
    const rpc = new CodexRpc();
    rpc.request('a', undefined, 0);
    rpc.request('b', undefined, 0);
    expect(rpc.receive(failure(1, 'bad', -32600))).toEqual({
      type: 'failure',
      id: 1,
      method: 'a',
      message: 'bad',
      code: -32600,
    });
    expect(rpc.receive(failure(2))).toEqual({ type: 'failure', id: 2, method: 'b', message: 'no' });
  });

  test('a second reply to the same id, and a reply to an id never asked, are late', () => {
    const rpc = new CodexRpc();
    rpc.request('a', undefined, 0);
    expect(rpc.receive(reply(1)).type).toBe('reply');
    expect(rpc.receive(reply(1))).toEqual({ type: 'late', id: 1 });
    expect(rpc.receive(reply(99))).toEqual({ type: 'late', id: 99 });
    expect(rpc.receive(failure('text-id'))).toEqual({ type: 'late', id: 'text-id' });
  });

  test('works on what parseServerMessage produced', () => {
    const rpc = new CodexRpc();
    rpc.request('thread/start', undefined, 0);
    const parsed = parseServerMessage('{"id":1,"result":{"thread":{}}}');
    expect(parsed.type === 'reply' && rpc.receive(parsed).type).toBe('reply');
  });
});

describe('a request that gets no reply', () => {
  test('it is overdue at its deadline, and no earlier; only the overdue ones are named', () => {
    const rpc = new CodexRpc();
    rpc.request('slow', undefined, 1000, 500);
    rpc.request('patient', undefined, 1000, 20_000);
    rpc.request('default', undefined, 1000);
    expect(rpc.expire(1499)).toEqual([]);
    expect(rpc.expire(1500)).toEqual([{ id: 1, method: 'slow' }]);
    expect(rpc.pending).toBe(2);
    expect(rpc.expire(21_000)).toEqual([{ id: 2, method: 'patient' }]);
    expect(rpc.expire(1000 + RPC_DEFAULT_TIMEOUT_MS)).toEqual([{ id: 3, method: 'default' }]);
  });

  test('its reply, when it finally comes, is late and answers nothing — not even a newer request', () => {
    const rpc = new CodexRpc();
    rpc.request('slow', undefined, 0, 10);
    rpc.expire(10);
    const next = rpc.request('newer', undefined, 20);
    expect(next.id).toBe(2);
    expect(rpc.receive(reply(1, 'old answer'))).toEqual({ type: 'late', id: 1 });
    expect(rpc.pending).toBe(1);
    expect(rpc.receive(reply(2, 'new answer'))).toMatchObject({ type: 'reply', method: 'newer', result: 'new answer' });
  });

  test('a lost connection fails everything in flight, oldest first, and their replies are late', () => {
    const rpc = new CodexRpc();
    rpc.request('a', undefined, 0);
    rpc.request('b', undefined, 0);
    expect(rpc.failAll()).toEqual([
      { id: 1, method: 'a' },
      { id: 2, method: 'b' },
    ]);
    expect(rpc.pending).toBe(0);
    expect(rpc.failAll()).toEqual([]);
    expect(rpc.receive(reply(1))).toEqual({ type: 'late', id: 1 });
  });
});

describe('an id the caller picks', () => {
  test('is accepted above every id used, and later generated ids continue above it', () => {
    const rpc = new CodexRpc();
    const first = rpc.requestWithId(100, 'initialize', { x: 1 }, 0);
    expect(first).toEqual({ ok: true, message: { id: 100, method: 'initialize', params: { x: 1 } } });
    expect(rpc.request('next', undefined, 0).id).toBe(101);
    expect(rpc.requestWithId(200, 'bare', undefined, 0)).toEqual({ ok: true, message: { id: 200, method: 'bare' } });
  });

  test('is refused while in flight, and once used, even after it was answered or timed out', () => {
    const rpc = new CodexRpc();
    rpc.requestWithId(5, 'a', undefined, 0, 10);
    expect(rpc.requestWithId(5, 'again', undefined, 0)).toEqual({ ok: false, reason: 'in-flight' });
    rpc.expire(10);
    expect(rpc.requestWithId(5, 'again', undefined, 0)).toEqual({ ok: false, reason: 'used' });
    expect(rpc.requestWithId(3, 'lower', undefined, 0)).toEqual({ ok: false, reason: 'used' });
    rpc.requestWithId(6, 'b', undefined, 0);
    rpc.receive(reply(6));
    expect(rpc.requestWithId(6, 'again', undefined, 0)).toEqual({ ok: false, reason: 'used' });
    expect(rpc.pending).toBe(0);
  });
});

describe('messages that are not requests', () => {
  test("a notification has no id; an answer carries the server request's own id; a refusal carries a code", () => {
    expect(notification('initialized', {})).toEqual({ method: 'initialized', params: {} });
    expect(notification('initialized')).toEqual({ method: 'initialized' });
    expect(answer(7, { decision: 'decline' })).toEqual({ id: 7, result: { decision: 'decline' } });
    expect(answer('s', null)).toEqual({ id: 's', result: null });
    expect(refuse(7, RPC_METHOD_NOT_FOUND, 'not supported')).toEqual({
      id: 7,
      error: { code: -32601, message: 'not supported' },
    });
  });
});
