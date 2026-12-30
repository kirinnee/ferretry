import { describe, expect, test } from 'bun:test';
import {
  PAIR_ASK_LIFE_MS,
  PAIR_ASK_MAX_OPEN,
  PAIR_ASK_NO_HOLD_MS,
  PairAskAnswerSchema,
  PairAskInputSchema,
  PairAskViewSchema,
} from '../../../../contract/index.ts';
import { PairAsks } from '../../../../daemon/lib/pair-asks/service.ts';

/** A made-up Asks port: raises answer an id, closes are written down. */
function world() {
  const raised: unknown[] = [];
  const closed: { readonly id: string; readonly reason: string }[] = [];
  const open: { id: string }[] = [];
  let clock = 1_000_000;
  let count = 0;
  const port = {
    raiseRequest: async (input: unknown) => {
      raised.push(input);
      return { id: `A${String(raised.length)}` };
    },
    close: async (ref: string, input: { readonly reason: string }) => {
      closed.push({ id: ref, reason: input.reason });
    },
    find: async () => ({ rows: open }),
  };
  const asks = new PairAsks({
    asks: () => port as never,
    nowMs: () => clock,
    ids: () => {
      count += 1;
      return `ask${String(count)}`;
    },
    warn: () => undefined,
  });
  return {
    asks,
    raised,
    closed,
    open,
    pass: (ms: number) => {
      clock += ms;
    },
  };
}

const WISH = { name: 'anna’s phone', rights: 'limited', why: 'She wants to see her ferrets from the bus.' } as const;

describe('a ferret asks for a device to be added', () => {
  test('the answer has no field a code could ride in, and the view none either', () => {
    expect(PairAskAnswerSchema.safeParse({ phase: 'made', sentence: 'a code was made' }).success).toBe(true);
    for (const extra of ['code', 'link', 'pairUrl', 'device', 'qr'])
      expect(PairAskAnswerSchema.safeParse({ phase: 'made', sentence: 'x', [extra]: 'ABCD-2345' }).success).toBe(false);
    const view = {
      id: 'a',
      ferret: 'f1',
      name: 'n',
      askedRights: 'limited',
      why: 'w',
      raisedAt: '2026-12-29T22:00:00.000Z',
    };
    expect(PairAskViewSchema.safeParse(view).success).toBe(true);
    expect(PairAskViewSchema.safeParse({ ...view, code: 'ABCD-2345' }).success).toBe(false);
  });

  test('the input is one plain line each and a named right: no rights, a long name or a control character is refused', () => {
    expect(PairAskInputSchema.safeParse(WISH).success).toBe(true);
    expect(PairAskInputSchema.safeParse({ name: 'x', why: 'y' }).success).toBe(false);
    expect(PairAskInputSchema.safeParse({ ...WISH, name: 'x'.repeat(41) }).success).toBe(false);
    expect(PairAskInputSchema.safeParse({ ...WISH, why: 'two\nlines' }).success).toBe(false);
    expect(PairAskInputSchema.safeParse({ ...WISH, rights: 'host' }).success).toBe(false);
  });

  test('the request carries none of the ferret’s words, and the list carries them as given', async () => {
    const w = world();
    const answer = await w.asks.ask('f1', WISH);
    expect(answer.phase).toBe('open');
    expect(JSON.stringify(w.raised)).not.toContain('anna');
    expect(JSON.stringify(w.raised)).not.toContain('bus');
    const [one] = await w.asks.list();
    expect([one?.name, one?.why, one?.askedRights, one?.ask]).toEqual([WISH.name, WISH.why, 'limited', 'A1']);
  });

  test('one open ask per ferret, and the machine holds only a few', async () => {
    const w = world();
    await w.asks.ask('f1', WISH);
    expect((await w.asks.ask('f1', { ...WISH, name: 'other' })).phase).toBe('open');
    expect(w.raised).toHaveLength(1);
    for (let n = 2; n <= PAIR_ASK_MAX_OPEN; n += 1) await w.asks.ask(`f${String(n)}`, WISH);
    const over = await w.asks.ask('fx', WISH);
    expect(over.sentence).toContain('Too many');
    expect(w.raised).toHaveLength(PAIR_ASK_MAX_OPEN);
  });

  test('a no ends the request as refused, tells the ferret once, and holds that ferret for a day whatever name it gives', async () => {
    const w = world();
    await w.asks.ask('f1', WISH);
    const [one] = await w.asks.list();
    expect(await w.asks.decline(one?.id ?? '')).toBe(true);
    expect(w.closed).toEqual([{ id: 'A1', reason: 'refused' }]);
    expect((await w.asks.ask('f1', { ...WISH, name: 'another' })).phase).toBe('declined');
    // Told once; after that the hold speaks.
    const held = await w.asks.ask('f1', { ...WISH, name: 'a third' });
    expect(held.phase).toBe('declined');
    expect(held.sentence).toContain('said no a short while ago');
    expect(w.raised).toHaveLength(1);
    // Another ferret is not held.
    expect((await w.asks.ask('f2', WISH)).phase).toBe('open');
    w.pass(PAIR_ASK_NO_HOLD_MS + 1);
    expect((await w.asks.ask('f1', WISH)).phase).toBe('open');
  });

  test('the ask is spent once: of two takes one wins, and the ferret hears made only when the code was made', async () => {
    const w = world();
    await w.asks.ask('f1', WISH);
    const [one] = await w.asks.list();
    const id = one?.id ?? '';
    const first = w.asks.take(id);
    expect(first).toBeDefined();
    expect(w.asks.take(id)).toBeUndefined();
    expect(await w.asks.isOpen(id)).toBe(false);
    // Taken but not yet made: the ferret is told nothing yet.
    expect(w.closed).toEqual([]);
    if (first !== undefined) await w.asks.made(first);
    expect(w.closed).toEqual([{ id: 'A1', reason: 'approved' }]);
    const told = await w.asks.ask('f1', WISH);
    expect(told.phase).toBe('made');
    expect(told.sentence).toContain('does not mean a device is paired');
    expect(JSON.stringify(told)).not.toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}/u);
  });

  test('the end of one ask is told to an ask of the same name only: another name raises its own request', async () => {
    const w = world();
    await w.asks.ask('f1', WISH);
    const [one] = await w.asks.list();
    const taken = w.asks.take(one?.id ?? '');
    if (taken !== undefined) await w.asks.made(taken);
    const another = await w.asks.ask('f1', { ...WISH, name: 'the kitchen tablet' });
    expect(another.phase).toBe('open');
    expect(w.raised).toHaveLength(2);
    expect((await w.asks.list()).map(ask => ask.name)).toEqual(['the kitchen tablet']);
  });

  test('a code that could not be made ends the request, and the ferret is not told one exists', async () => {
    const w = world();
    await w.asks.ask('f1', WISH);
    const [one] = await w.asks.list();
    const taken = w.asks.take(one?.id ?? '');
    if (taken !== undefined) await w.asks.aborted(taken);
    expect(w.closed).toEqual([{ id: 'A1', reason: 'withdrawn' }]);
    expect((await w.asks.ask('f1', WISH)).phase).toBe('left');
  });

  test('an ask nobody answers leaves after its life, closes its request and is told to the ferret', async () => {
    const w = world();
    await w.asks.ask('f1', WISH);
    w.pass(PAIR_ASK_LIFE_MS + 1);
    expect(await w.asks.list()).toEqual([]);
    expect(w.closed).toEqual([{ id: 'A1', reason: 'expired' }]);
    expect((await w.asks.ask('f1', WISH)).phase).toBe('expired');
    // After a take the clock still counts: an ask past its life cannot be taken.
    await w.asks.ask('f1', WISH);
    const [two] = await w.asks.list();
    w.pass(PAIR_ASK_LIFE_MS + 1);
    expect(w.asks.take(two?.id ?? '')).toBeUndefined();
  });

  test('a restart ends the requests an earlier run left open', async () => {
    const w = world();
    w.open.push({ id: 'A77' });
    await w.asks.sweep();
    expect(w.closed).toEqual([{ id: 'A77', reason: 'source-gone' }]);
  });
});

describe('an Asks that fails or is not there', () => {
  const book = (port: Record<string, unknown> | undefined, warnings: string[]) =>
    new PairAsks({
      asks: () => port as never,
      nowMs: () => 1_000_000,
      ids: () => 'ask1',
      warn: message => warnings.push(message),
    });

  test('a request that cannot be raised leaves no ask behind, and the ferret is told the owner cannot be asked', async () => {
    const warnings: string[] = [];
    const asks = book(
      {
        raiseRequest: async () => {
          throw new Error('no store');
        },
      },
      warnings,
    );
    const answer = await asks.ask('f1', WISH);
    expect(answer.phase).toBe('left');
    expect(answer.sentence).toContain('cannot be asked');
    expect(await asks.list()).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  test('no Asks at all: nothing is raised and the ferret is told so', async () => {
    const answer = await book(undefined, []).ask('f1', WISH);
    expect(answer.phase).toBe('left');
    expect(answer.sentence).toContain('cannot be asked');
  });

  test('a request that cannot be ended is a warning, and the ask is still gone', async () => {
    const warnings: string[] = [];
    const asks = book(
      {
        raiseRequest: async () => ({ id: 'A1' }),
        close: async () => {
          throw new Error('no store');
        },
      },
      warnings,
    );
    await asks.ask('f1', WISH);
    const [one] = await asks.list();
    expect(await asks.decline(one?.id ?? '')).toBe(true);
    expect(await asks.list()).toEqual([]);
    expect(warnings).toEqual(['the request of a pairing ask could not be ended']);
  });

  test('a restart that cannot read the earlier requests warns and goes on', async () => {
    const warnings: string[] = [];
    await book(
      {
        find: async () => {
          throw new Error('no store');
        },
      },
      warnings,
    ).sweep();
    expect(warnings).toHaveLength(1);
    // And with no Asks there is nothing to sweep.
    await book(undefined, []).sweep();
  });
});
