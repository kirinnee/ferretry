import { expect, it } from 'bun:test';
import { type AgendaLedgerRepository, AgendaService } from '../../../daemon/lib/agenda/index.ts';
import { FakeLedgerRepository } from './routes/support.ts';

const AT = '2024-05-01T10:00:00.000Z';

/** A repository that counts ledger reads and holds an outbox that names `pending` ferrets. */
function world(pending: string[]) {
  const inner = new FakeLedgerRepository();
  const counts = { reads: 0, flushed: [] as string[] };
  const repository: AgendaLedgerRepository = {
    read: async () => {
      counts.reads += 1;
      return await inner.read();
    },
    transact: async (id, apply) => await inner.transact(id, apply),
    changeOutbox: {
      flush: async id => {
        counts.flushed.push(id);
      },
      pendingFerrets: () => pending,
    },
  };
  const service = new AgendaService(
    repository,
    { now: () => AT },
    { has: async () => true },
    { raised: async () => undefined },
  );
  return { service, counts };
}

it('a drain tick with 300 boards and no pending outbox makes 0 ledger reads and 0 flushes', async () => {
  const { service, counts } = world([]);
  await service.flushPending(() => undefined);
  expect(counts.reads).toBe(0);
  expect(counts.flushed).toEqual([]);
});

it('a drain tick with one pending outbox touches only that ferret, and reads no ledger', async () => {
  const { service, counts } = world(['b7']);
  await service.flushPending(() => undefined);
  expect(counts.flushed).toEqual(['b7']);
  expect(counts.reads).toBe(0);
});

it('a drain stops before the next ferret once its signal aborts', async () => {
  const { service, counts } = world(['a', 'b', 'c']);
  const controller = new AbortController();
  controller.abort();
  await expect(service.flushPending(() => undefined, controller.signal)).rejects.toBeDefined();
  expect(counts.flushed).toEqual([]);
});

it('a committed change whose critical sink does not accept it fails the call, so its outbox stays pending', async () => {
  const inner = new FakeLedgerRepository();
  const repository: AgendaLedgerRepository = {
    read: async () => await inner.read(),
    transact: async (id, apply) => await inner.transact(id, apply),
    changeOutbox: {
      // The outbox hands the held change to the sink, as the real one does after a commit.
      flush: async (id, sink) => await sink.changed(id, { change: 'created', snapshot: {} } as never),
      pendingFerrets: () => [],
    },
  };
  const service = new AgendaService(
    repository,
    { now: () => AT },
    { has: async () => true },
    { raised: async () => undefined },
    {
      requiresAcceptance: true,
      changed: async () => {
        throw new Error('not accepted');
      },
    },
  );
  await expect(
    service.raise(
      's1',
      {
        subject: 'Which region?',
        why: 'The release waits.',
        howToResolve: 'Answer in words.',
        ask: { kind: 'open-question' },
      } as never,
      { kind: 'agent', sessionId: 's1', name: 'Ada' },
    ),
  ).rejects.toThrow('not accepted');
});
