// The held agent peer and the old-way child at the edges the join rows never reach: a pipe whose write throws, whose stop is
// refused, whose output holds a damaged or too-long line, and a call that cannot even be made. A hand-made pipe; nothing else is faked.
import { describe, expect, test } from 'bun:test';
import type { HeldPipe, HeldPipeRecord } from '@ferretry/plugin-terminals/contract';
import { err, ok } from '@ferretry/std';
import { MAX_PENDING_REQUESTS } from '../../contract/index.ts';
import { AgentChild } from '../../daemon/adapters/child.ts';
import { HeldAgentChild } from '../../daemon/adapters/held-agent.ts';
import { realStart } from '../support/world.ts';

const noDeadlines = { after: () => () => undefined };

/** A pipe that says what the test tells it: lines pushed, an end when asked, a write and a stop that may misbehave. */
function pipe(options: { write?: () => void; stop?: () => Promise<unknown> } = {}) {
  const queue: HeldPipeRecord[] = [];
  let wake: (() => void) | undefined;
  let finish: (end: { status: number | null }) => void = () => undefined;
  const ended = new Promise<{ status: number | null }>(resolve => {
    finish = resolve;
  });
  let offset = 0;
  const made = {
    kind: 'held',
    pid: 4321,
    start: 99,
    generation: 'g1',
    ended,
    write: options.write ?? (() => undefined),
    stop: options.stop ?? (async () => ok(undefined)),
    detach: async () => ({ torn: false, unsent: 0 }),
    erase: async () => ok(undefined),
    async *records() {
      for (;;) {
        const next = queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        const over = await Promise.race([
          ended.then(() => true),
          new Promise<false>(resolve => {
            wake = () => resolve(false);
          }),
        ]);
        if (over) return;
      }
    },
  } as unknown as HeldPipe;
  return {
    pipe: made,
    line(text: string) {
      const bytes = new TextEncoder().encode(`${text}\n`);
      offset += bytes.byteLength;
      queue.push({ kind: 'lines', bytes, offset });
      wake?.();
    },
    tooLong() {
      queue.push({ kind: 'oversize', from: offset, offset: offset + 9 });
      offset += 9;
      wake?.();
    },
    end: () => finish({ status: 0 }),
  };
}

const handlers = () => {
  const seen = { faults: [] as string[], exits: [] as (number | undefined)[] };
  return {
    seen,
    handlers: {
      request: () => undefined,
      notification: () => undefined,
      fault: (fault: string) => void seen.faults.push(fault),
      exit: (status: number | undefined) => void seen.exits.push(status),
    },
  };
};

describe('a held agent peer at its edges', () => {
  test('a pipe whose write throws: the call is settled as exited, and respond, respondError and notify say they were not written', async () => {
    const hand = pipe({
      write: () => {
        throw new Error('pipe broke');
      },
    });
    const { handlers: events } = handlers();
    const agent = new HeldAgentChild(hand.pipe, events as never, noDeadlines, 1, 0);
    expect(agent.pid).toBe(4321);
    const result = await agent.call('session/new', {});
    expect(result.ok).toBe(false);
    expect(agent.respond(7, {})).toBe(false);
    expect(agent.respondError(7, -32601, 'no')).toBe(false);
    expect(() => agent.notify('x', {})).not.toThrow();
    hand.end();
  });

  test('an agent that ended with nothing left to read waits at the door too: the prompt that was open hears its end', async () => {
    const hand = pipe();
    const { handlers: events, seen } = handlers();
    const agent = new HeldAgentChild(hand.pipe, events as never, noDeadlines, 2, 0);
    agent.hold();
    hand.end();
    await Bun.sleep(20);
    expect(seen.exits).toEqual([]);
    const heard: unknown[] = [];
    const answer = agent.expect(1_000_003, result => void heard.push(result));
    agent.release();
    expect(await answer).toEqual(err({ kind: 'exited' }));
    expect(heard).toEqual([err({ kind: 'exited' })]);
    expect(seen.exits).toEqual([0]);
  });

  test('a call on an ended agent, and one past the pending limit, is settled at once and the caller hears of it', async () => {
    const hand = pipe();
    const { handlers: events, seen } = handlers();
    const agent = new HeldAgentChild(hand.pipe, events as never, noDeadlines, 1, 0);
    const heard: unknown[] = [];
    for (let i = 0; i < MAX_PENDING_REQUESTS; i += 1) void agent.call('m', {});
    const busy = await agent.call('m', {}, undefined, undefined, undefined, result => void heard.push(result));
    expect(busy).toEqual(err({ kind: 'busy' }));
    expect(heard).toHaveLength(1);
    hand.end();
    while (seen.exits.length === 0) await Bun.sleep(1);
    const gone = await agent.call('m', {}, undefined, undefined, undefined, result => void heard.push(result));
    expect(gone).toEqual(err({ kind: 'exited' }));
    expect(heard).toHaveLength(2);
  });

  test('a stop that is refused or throws leaves the agent stoppable again', async () => {
    let tries = 0;
    const hand = pipe({
      stop: async () => {
        tries += 1;
        if (tries === 1) return err('still-running');
        throw new Error('holder gone');
      },
    });
    const { handlers: events } = handlers();
    const agent = new HeldAgentChild(hand.pipe, events as never, noDeadlines, 1, 0);
    agent.kill('SIGTERM');
    await Bun.sleep(5);
    agent.kill('SIGTERM');
    await Bun.sleep(5);
    agent.kill('SIGTERM');
    await Bun.sleep(5);
    expect(tries).toBe(3);
    hand.end();
  });

  test('a damaged line and a line that is too long are faults and end the agent', async () => {
    const hand = pipe();
    const { handlers: events, seen } = handlers();
    const agent = new HeldAgentChild(hand.pipe, events as never, noDeadlines, 1, 0);
    expect(agent.readTo).toBe(0);
    hand.line('not json at all');
    hand.tooLong();
    for (let i = 0; i < 200 && seen.faults.length < 2; i += 1) await Bun.sleep(5);
    expect(seen.faults).toHaveLength(2);
    expect(seen.faults[1]).toBe('line_too_long');
    hand.end();
  });
});

describe('the old-way child refuses a call it cannot make', () => {
  test('a call past the pending limit tells the caller who asked to hear of it', async () => {
    const child = realStart('sleep', ['60'], { ownGroup: true } as never);
    try {
      const { handlers: events } = handlers();
      const agent = new AgentChild(child, events as never, noDeadlines);
      for (let i = 0; i < MAX_PENDING_REQUESTS; i += 1) void agent.call('m', {});
      const heard: unknown[] = [];
      const busy = await agent.call('m', {}, undefined, undefined, undefined, result => void heard.push(result));
      expect(busy).toEqual(err({ kind: 'busy' }));
      expect(heard).toHaveLength(1);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
