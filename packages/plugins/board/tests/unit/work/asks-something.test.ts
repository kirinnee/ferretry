import { describe, expect, test } from 'bun:test';
import { type AsksSomethingReads, asksSomething } from '../../../daemon/lib/work/asks-something.ts';

/** A ferret's open items as the nudge reads them (made-up ids and words). */
type Row = { id: string; raiser?: string; type: string };
type Read = { page?: { type?: string }; agenda: { rounds: { action: { type: string } }[] } } | undefined;
const world = (rows: readonly Row[], reads: Record<string, Read> = {}, failing = false): AsksSomethingReads => ({
  find: async () => {
    if (failing) throw new Error('asks is down');
    return { rows };
  },
  readAgenda: async id => reads[id as unknown as string],
});
const got = (type: string): Read => ({ agenda: { rounds: [{ action: { type } }] } });

describe('a ferret with an open item that asks something', () => {
  const ME = 'f1';
  test('its own open topic or notice is no question', async () => {
    expect(await asksSomething(world([{ id: 'A1', raiser: ME, type: 'topic' }]), ME)).toBe(false);
    expect(await asksSomething(world([{ id: 'A2', raiser: ME, type: 'notice' }]), ME)).toBe(false);
  });

  test('an open Got it is none; a choice is one; a to-do (a Got it underneath) is one', async () => {
    const one = [{ id: 'A3', raiser: ME, type: 'agenda' }];
    expect(await asksSomething(world(one, { A3: got('got-it') }), ME)).toBe(false);
    expect(await asksSomething(world(one, { A3: got('choice') }), ME)).toBe(true);
    expect(
      await asksSomething(
        world(one, { A3: { page: { type: 'todo' }, agenda: { rounds: [{ action: { type: 'got-it' } }] } } }),
        ME,
      ),
    ).toBe(true);
  });

  test('an item that cannot be read, or a list that cannot, counts as a question', async () => {
    expect(await asksSomething(world([{ id: 'A4', raiser: ME, type: 'agenda' }], {}), ME)).toBe(true);
    expect(await asksSomething(world([], {}, true), ME)).toBe(true);
  });

  test('an item another ferret raised, or nothing at all, is none; a topic beside a choice still counts', async () => {
    expect(await asksSomething(world([{ id: 'A5', raiser: 'f2', type: 'agenda' }], { A5: got('choice') }), ME)).toBe(
      false,
    );
    expect(await asksSomething(world([]), ME)).toBe(false);
    const both = [
      { id: 'A6', raiser: ME, type: 'topic' },
      { id: 'A7', raiser: ME, type: 'agenda' },
    ];
    expect(await asksSomething(world(both, { A7: got('choice') }), ME)).toBe(true);
  });
});
