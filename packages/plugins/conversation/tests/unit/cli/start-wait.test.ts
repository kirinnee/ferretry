import { describe, expect, test } from 'bun:test';
import { ClientConversationGateway } from '../../../cli/lib/gateway.ts';
import { ClientQueueGateway } from '../../../cli/lib/queue/gateway.ts';
import { readStartWait, START_WAIT_ROUTE, START_WAIT_TIMEOUT_MS } from '../../../cli/lib/start-wait.ts';

const NOTE =
  'it has not started yet: it waits because this computer is overloaded, and starts by itself when the load falls';
const notFound = Object.assign(new Error('no route'), { status: 404 });

describe('the start line’s sentence, asked for by fy', () => {
  test('is the note when the daemon has one, and nothing for anything else', async () => {
    expect(await readStartWait(async () => ({ note: NOTE }))).toBe(NOTE);
    // The ferret is not in the start line.
    expect(await readStartWait(async () => ({}))).toBeUndefined();
    // An older daemon (no such route), a refusal or any error is today's words, never an error of the send.
    expect(
      await readStartWait(async () => {
        throw notFound;
      }),
    ).toBeUndefined();
    expect(
      await readStartWait(async () => {
        throw new Error('403 forbidden');
      }),
    ).toBeUndefined();
    // A shape nobody knows.
    expect(await readStartWait(async () => ({ note: 42 }))).toBeUndefined();
    expect(await readStartWait(async () => 'text')).toBeUndefined();
    expect(await readStartWait(async () => ({ note: 'x'.repeat(301) }))).toBeUndefined();
  });

  test('both gateways ask the ferret’s own route, and answer nothing when it is missing', async () => {
    const calls: { route: string; init: unknown }[] = [];
    const answers: unknown[] = [{ note: NOTE }, notFound, { note: NOTE }, notFound];
    const client = {
      call: async (route: string, init?: unknown) => {
        calls.push({ route, init });
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    };
    const conversation = new ClientConversationGateway(client as never);
    const queue = new ClientQueueGateway(client as never);
    expect(await conversation.startWait('hadi')).toBe(NOTE);
    expect(await conversation.startWait('hadi')).toBeUndefined();
    expect(await queue.startWait('hadi')).toBe(NOTE);
    expect(await queue.startWait('hadi')).toBeUndefined();
    expect(START_WAIT_ROUTE).toBe('GET /v1/ferrets/:ferretId/start-wait');
    expect(calls.map(call => call.route)).toEqual(Array(4).fill(START_WAIT_ROUTE));
    // The extra read has its own short limit: the ordinary minute would hold `fy send` back on a busy computer.
    for (const call of calls)
      expect(call.init).toMatchObject({ params: { ferretId: 'hadi' }, timeoutMs: START_WAIT_TIMEOUT_MS });
    expect(START_WAIT_TIMEOUT_MS).toBe(2_000);
  });

  test("a read past its limit is today's words: the limit rides the call, and the client's failure is not an error of the send", async () => {
    const limits: unknown[] = [];
    const client = {
      call: async (_route: string, init?: { timeoutMs?: number }) => {
        limits.push(init?.timeoutMs);
        throw new Error(`timed out after ${String(init?.timeoutMs)} ms`);
      },
    };
    expect(await new ClientConversationGateway(client as never).startWait('hadi')).toBeUndefined();
    expect(await new ClientQueueGateway(client as never).startWait('hadi')).toBeUndefined();
    expect(limits).toEqual([2_000, 2_000]);
  });
});
