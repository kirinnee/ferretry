import { expect, it } from 'bun:test';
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

it('open({ ferret }) names no board the engine does not list, however the file system folds case', async () => {
  const { agenda, reads } = counted();
  const api = asksPort(agenda, boards, () => 'unavailable');
  expect(await api.open({ ferret: 'B7' as FerretId })).toEqual([]);
  expect(reads.list).toBe(0);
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

it('complete snapshots reject a partial board read instead of confirming absence', async () => {
  const { agenda } = counted();
  const api = asksPort(
    {
      ...agenda,
      list: async id =>
        id === 'b1'
          ? { ok: false as const, error: { code: 'not-found' as const, message: 'registry unavailable' } }
          : agenda.list(id),
      missing: async () => false,
    },
    { ferrets: async () => ['s1', 'b1'] },
    () => 'unavailable',
  );
  expect(await api.snapshots()).toHaveLength(1);
  await expect(api.snapshots({ complete: true })).rejects.toThrow('registry unavailable');
});

it('complete snapshots read retained boards as the daemon rather than omitting removed owners', async () => {
  const { agenda } = counted();
  const api = asksPort(
    {
      ...agenda,
      list: async (id, actor) => {
        if (id !== 'b1') return agenda.list(id);
        if (actor?.kind !== 'daemon')
          return { ok: false as const, error: { code: 'not-found' as const, message: 'removed' } };
        const listed = await agenda.list('s1');
        return listed.ok ? { ok: true as const, value: { ...listed.value, sessionId: id } } : listed;
      },
    },
    { ferrets: async () => ['s1', 'b1'] },
    () => 'unavailable',
  );
  expect(await api.snapshots()).toHaveLength(1);
  expect((await api.snapshots({ complete: true })).map(board => board.sessionId)).toEqual(['s1', 'b1']);
});

it('answers retain an unread rejection after its board owner is removed', async () => {
  const { agenda, inner } = counted();
  let removed = false;
  const api = asksPort(
    {
      ...agenda,
      list: async (id, actor) =>
        removed && actor?.kind !== 'daemon'
          ? { ok: false as const, error: { code: 'not-found' as const, message: 'removed' } }
          : agenda.list(id),
    },
    { ferrets: async () => ['s1'] },
    () => 'unavailable',
  );
  const ref = await api.raise({ ...draft('e1'), kind: 'permission' });
  expect((await inner.answer('s1', ref.id, { kind: 'permission', decision: 'reject' }, { kind: 'human' })).ok).toBe(
    true,
  );
  removed = true;
  expect(await api.open({})).toEqual([]);
  expect(await api.answers({ source: 'daemon' as SourceKey })).toMatchObject([
    { ferret: 's1', ask: ref.id, entry: 'e1', effect: 'reject' },
  ]);
});
