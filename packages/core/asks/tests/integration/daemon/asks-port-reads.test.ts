import { describe, expect, it } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import type { AskDraft, SourceKey } from '../../../contract/index.ts';
import { asksPort } from '../../../daemon/adapters/asks-port.ts';
import { agendaService } from './routes/support.ts';

const LEDGERS = 300;
const names = Array.from({ length: LEDGERS }, (_, i) => `b${i}`);
const boards = { ferrets: async () => names };

/** The real agenda service with every ledger read counted by the verb that made it. */
function counted() {
  const inner = agendaService();
  const reads = { list: 0, raisedObligation: 0, raisedObligations: 0 };
  const agenda = {
    list: (id: string) => {
      reads.list += 1;
      return inner.list(id);
    },
    raisedObligation: (id: string, ref: string) => {
      reads.raisedObligation += 1;
      return inner.raisedObligation(id, ref);
    },
    raisedObligations: (id: string) => {
      reads.raisedObligations += 1;
      return inner.raisedObligations(id);
    },
    raise: inner.raise.bind(inner),
    resolve: inner.resolve.bind(inner),
    dismiss: inner.dismiss.bind(inner),
    snooze: inner.snooze.bind(inner),
    unsnooze: inner.unsnooze.bind(inner),
    cardAsk: inner.cardAsk.bind(inner),
  };
  return { agenda, reads, inner };
}

const draft = (entry: string): AskDraft => ({
  source: 'daemon',
  entry,
  ref: {},
  kind: 'yesno',
  subject: 'Release?',
  why: 'Ready',
  raisedBy: { kind: 'daemon' },
  ferret: 's1',
});

it.each(['throw', 'not-found', 'parse'] as const)(
  'answers reject a one-off %s failure instead of returning a partial decision list',
  async failure => {
    const { agenda, inner } = counted();
    let fail = false;
    const api = asksPort(
      {
        ...agenda,
        list: async id => {
          if (!fail) return agenda.list(id);
          fail = false;
          if (failure === 'throw') throw new Error('EIO');
          if (failure === 'not-found')
            return { ok: false as const, error: { code: 'not-found' as const, message: 'registry offline' } };
          const listed = await agenda.list(id);
          return listed.ok ? { ...listed, value: { ...listed.value, parseErrors: 1 } } : listed;
        },
        missing: async () => false,
      },
      { ferrets: async () => ['s1'] },
      () => 'unavailable',
    );
    const ref = await api.raise({ ...draft('e1'), kind: 'permission' });
    expect((await inner.answer('s1', ref.id, { kind: 'permission', decision: 'reject' }, { kind: 'human' })).ok).toBe(
      true,
    );
    fail = true;
    await expect(api.answers({ source: 'daemon' as SourceKey })).rejects.toThrow(
      failure === 'throw' ? 'EIO' : failure === 'not-found' ? 'registry offline' : 'could not be fully read',
    );
    expect(await api.answers({ source: 'daemon' as SourceKey })).toMatchObject([
      { ferret: 's1', ask: ref.id, effect: 'reject' },
    ]);
  },
);

it('answers omit a missing board only when owner removal is verified', async () => {
  const { agenda } = counted();
  const missing = async () => true;
  const api = asksPort({ ...agenda, missing }, { ferrets: async () => ['b1'] }, () => 'unavailable');
  expect(await api.answers({ source: 'daemon' as SourceKey })).toEqual([]);
  const unknown = asksPort(agenda, { ferrets: async () => ['b1'] }, () => 'unavailable');
  await expect(unknown.answers({ source: 'daemon' as SourceKey })).rejects.toThrow('no such session');
});

it('open({ ferret }) reads only the named ferret board, not all 300', async () => {
  const { agenda, reads } = counted();
  const api = asksPort(agenda, boards, () => 'unavailable');
  await api.open({ ferret: 'b7' as FerretId });
  expect(reads.list).toBe(1);
});

it('open without a ferret still reads every board once', async () => {
  const { agenda, reads } = counted();
  const api = asksPort(agenda, boards, () => 'unavailable');
  await api.open({});
  expect(reads.list).toBe(LEDGERS);
});

it('a second raise reads one board, not every board (the obligation index)', async () => {
  const { agenda, reads } = counted();
  const api = asksPort(agenda, boards, () => 'unavailable');
  await api.raise(draft('e1'));
  const afterFirst = reads.raisedObligation + reads.raisedObligations;
  await api.raise(draft('e2'));
  const second = reads.raisedObligation + reads.raisedObligations - afterFirst;
  expect(second).toBeLessThanOrEqual(3);
  expect(afterFirst).toBeLessThanOrEqual(LEDGERS + 3);
});

it('a raise held on another board is returned from the index without a rescan', async () => {
  const { agenda, reads } = counted();
  const api = asksPort(agenda, boards, () => 'unavailable');
  const first = await api.raise(draft('e1'));
  const before = reads.raisedObligations;
  expect(await api.raise(draft('e1'))).toEqual(first);
  expect(reads.raisedObligations).toBe(before);
});

it('a board ledger that cannot be read does not poison the index: that raise fails, the next one scans afresh', async () => {
  const inner = agendaService();
  let unreadable = true;
  const agenda = {
    list: inner.list.bind(inner),
    raisedObligation: inner.raisedObligation.bind(inner),
    raisedObligations: async (id: string) => {
      if (unreadable) throw new Error('the ledger of this board is unreadable');
      return await inner.raisedObligations(id);
    },
    raise: inner.raise.bind(inner),
    resolve: inner.resolve.bind(inner),
    dismiss: inner.dismiss.bind(inner),
    snooze: inner.snooze.bind(inner),
    unsnooze: inner.unsnooze.bind(inner),
    cardAsk: inner.cardAsk.bind(inner),
  };
  const api = asksPort(agenda, { ferrets: async () => ['b1'] }, () => 'unavailable');

  await expect(api.raise(draft('e1'))).rejects.toThrow('unreadable');
  unreadable = false;

  expect(await api.raise(draft('e1'))).toMatchObject({ ferret: 's1' });
});

describe('snapshots through the port', () => {
  it('says the owner removed a ferret whose registry no longer holds it, and otherwise what the board said', async () => {
    const { agenda } = counted();
    const removed = asksPort(
      { ...agenda, missing: async () => true },
      { ferrets: async () => ['b1'] },
      () => 'unavailable',
    );
    const unknown = asksPort(agenda, { ferrets: async () => ['b1'] }, () => 'unavailable');

    await expect(removed.snapshots({ ferret: 'b1' as FerretId })).rejects.toMatchObject({
      name: 'AskOwnerActionError',
      code: 'owner-removed',
    });
    await expect(unknown.snapshots({ ferret: 'b1' as FerretId })).rejects.toMatchObject({
      name: 'AskOwnerActionError',
      code: 'not-found',
    });
  });

  it('reads every board in full on request, and refuses the whole read when one board cannot be read', async () => {
    const { agenda } = counted();
    const api = asksPort(agenda, { ferrets: async () => ['s1'] }, () => 'unavailable');
    await api.raise(draft('e1'));
    const broken = asksPort(agenda, { ferrets: async () => ['s1', 'b1'] }, () => 'unavailable');

    const complete = await api.snapshots({ complete: true });

    expect(complete.map(board => [board.sessionId, board.count])).toEqual([['s1', 1]]);
    await expect(broken.snapshots({ complete: true })).rejects.toMatchObject({
      name: 'AskOwnerActionError',
      code: 'not-found',
    });
  });
});
