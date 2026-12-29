/** How a Request that left the list ended, in the machine's own word: an item says the same of it. */
import { describe, expect, it } from 'bun:test';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { REQUEST_ENDS, readRequestEnd } from '../../../app/lib/request-over.ts';

const ENDED = { id: 'A1', state: 'ended', ended: { said: 'yes', at: '2026-12-28T23:14:00.000Z', by: 'host' } };

const machine = (answer: () => unknown) => {
  const calls: unknown[] = [];
  const client = {
    call: async (...call: unknown[]) => {
      calls.push(call);
      return answer();
    },
  } as unknown as AgendaCall;
  return { client, calls };
};

describe('a Request that left the list', () => {
  it('is asked for by its number, quietly, and the machine says how it ended', async () => {
    const { client, calls } = machine(() => ({ requests: [ENDED] }));
    expect(await readRequestEnd(client, 'A1')).toEqual(ENDED as never);
    expect(calls).toEqual([[REQUEST_ENDS, { query: { ids: 'A1' }, quiet: true }]]);
  });

  it('has no end while it is open, when the machine names another, or when what it says cannot be read', async () => {
    const answers = [
      { requests: [{ id: 'A1', state: 'open' }] },
      { requests: [{ ...ENDED, id: 'A2' }] },
      { requests: [{ ...ENDED, ended: { said: 'perhaps' } }] },
      { requests: [] },
      {},
      null,
    ];
    for (const answer of answers) expect(await readRequestEnd(machine(() => answer).client, 'A1')).toBeUndefined();
  });

  it('passes a refusal on, so the list asks again with its next read', async () => {
    const refused = machine(() => {
      throw Object.assign(new Error('gone'), { status: 503 });
    });
    await expect(readRequestEnd(refused.client, 'A1')).rejects.toThrow('gone');
  });
});
