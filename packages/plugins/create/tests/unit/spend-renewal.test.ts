import { expect, test } from 'bun:test';
import type { AskRef, AsksApi, EntryId, SourceKey } from '@ferretry/core-asks/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { asksPort } from '../../../../core/asks/daemon/adapters/asks-port.ts';
import { agendaService, FakeLedgerRepository } from '../../../../core/asks/tests/unit/daemon/routes/support.ts';
import { CreateConfigSchema, SPEND_LEDGER, SPEND_DECISIONS } from '../../contract/index.ts';
import manifest from '../../manifest.ts';
import { paidCall, serialQueue } from '../../daemon/lib/paid-call.ts';
import { approvalFor, SpendLedger, type SpendAsks } from '../../daemon/lib/spend.ts';

const details = {
  tool: 'generate_image' as const,
  what: 'one picture',
  promptLabel: 'Prompt',
  ferret: 's1',
  request: 'abcdef0123456789',
  receiptSequence: 0,
  cost: 1_200_000,
  model: 'flux-pro',
  threshold: 1_000_000,
  prompt: 'a fox',
};
function world() {
  const repositories = new Map<string, FakeLedgerRepository>();
  const repository = (ferret: string) => {
    if (!repositories.has(ferret)) repositories.set(ferret, new FakeLedgerRepository());
    return repositories.get(ferret)!;
  };
  const service = agendaService({
    read: async ferret => repository(ferret).read(),
    transact: async (ferret, apply) => repository(ferret).transact(ferret, apply),
  });
  const api = () =>
    asksPort(
      service,
      { ferrets: async () => ['s1', 'ferret-own'] },
      () =>
        ({
          schema: { parse: (ref: unknown) => ref },
        }) as never,
    );
  const asks = api();
  const folder = new MemoryStateFolder();
  const ledger = () => new SpendLedger(folder.port(manifest.data.state));
  let submissions = 0;
  const serial = serialQueue();
  const call = (port: Partial<SpendAsks> = asks, changes: Partial<typeof details> = {}, spendLedger = ledger()) =>
    serial(() =>
      paidCall(
        {
          asks: { ...asks, ...port },
          ledger: spendLedger,
          now: () => new Date('2026-11-28T00:00:00.000Z'),
          config: () => ({ ...CreateConfigSchema.parse({}), timeZone: 'UTC' }),
        },
        {
          ...details,
          ...changes,
          label: 'picture',
          priced: 'table',
          provider: 'test provider',
          cheaper: 'Use a cheaper model',
          run: async () => {
            submissions += 1;
            return { made: true };
          },
        },
      ),
    );
  // Recovery tasks cannot authorize spending; these regressions track only permission obligations.
  const open = async () =>
    (await asks.open({ source: 'create-spend' as SourceKey })).filter(ask => ask.kind === 'permission');
  const finalDecisions = async () =>
    (await folder.port(manifest.data.state).records(SPEND_DECISIONS)).records.filter(
      record => record.decision !== 'pending',
    );
  const answer = (ref: AskRef, decision: 'approve' | 'reject') =>
    service.answer(ref.ferret, ref.id, { kind: 'permission', decision }, { kind: 'human' });
  let later = 0;
  const archive = async () => {
    for (let i = 0; i < 100; i++) {
      const ref = await asks.raise({
        source: 'daemon' as SourceKey,
        entry: `later-${later++}` as EntryId,
        ref: {},
        kind: 'permission',
        subject: 'Later ask',
        why: 'Synthetic archival test',
        ferret: 's1',
        raisedBy: { kind: 'daemon' },
      });
      await asks.close(ref, 'expired');
    }
  };
  const lines = () => (folder.files.get(SPEND_LEDGER.path) ?? '').trim().split('\n').filter(Boolean);
  return {
    finalDecisions,
    asks,
    api,
    service,
    folder,
    ledger,
    call,
    open,
    answer,
    archive,
    submissions: () => submissions,
    lines,
  };
}

// Three generations of `archive()`: 100 raises and 100 closes each, in series, every one rewriting the whole in-memory ledger.
// That is ~600 serial agenda writes of pure CPU (~1.5 s on a quiet machine, against ~0.3 s for the one-archive tests in this
// file), so a CI runner several times slower than this one passes 5 s. The 100 per archive is the size that pushes an ask
// out of the live set, which is what the test is about, so the work cannot shrink: the bound is what moves.
const THREE_ARCHIVES_TIMEOUT_MS = 30_000;
test(
  'r3 marylouise A / calvin 1: every archived successor renews to one answerable successor after restart',
  async () => {
    const w = world();
    await w.call();
    const seen: string[] = [];
    for (let generation = 0; generation < 3; generation++) {
      const [current] = await w.open();
      expect(current).toBeDefined();
      seen.push(current!.id);
      const ref = { ferret: 's1', id: current!.id };
      await w.asks.close(ref, 'expired');
      await w.archive();
      expect(await w.asks.get(ref)).toBeUndefined();
      await Promise.all([w.call(w.api()), w.call(w.api()), w.call(w.api())]);
      const opened = await w.open();
      expect(opened).toHaveLength(1);
      expect(seen).not.toContain(opened[0]!.id);
      expect(w.submissions()).toBe(0);
    }
    const [last] = await w.open();
    await w.answer({ ferret: 's1', id: last!.id }, 'approve');
    await Promise.all([w.call(w.api()), w.call(w.api()), w.call(w.api())]);
    expect(w.submissions()).toBe(1);
    expect(w.lines()).toHaveLength(1);
  },
  THREE_ARCHIVES_TIMEOUT_MS,
);

test.each(['approve', 'reject'] as const)(
  'r3 marylouise B: %s belongs only to its ferret, including durable receipts',
  async decision => {
    const w = world();
    await w.call();
    const [first] = await w.open();
    await w.answer({ ferret: 's1', id: first!.id }, decision);
    expect((await approvalFor(w.asks, details, w.ledger())).kind).toBe(
      decision === 'approve' ? 'approved' : 'declined',
    );
    const second = await w.call(w.api(), { ferret: 'ferret-own' });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.answer.text).toContain('waiting');
    expect(await w.open()).toHaveLength(1);
    expect((await w.open())[0]!.ferret).toBe('ferret-own');
    expect(w.submissions()).toBe(0);
    expect((await approvalFor(w.api(), details, w.ledger())).kind).toBe(
      decision === 'approve' ? 'approved' : 'declined',
    );
  },
);

test.each(['reject', 'dismiss'] as const)(
  'r3 calvin 2: one transient undefined read cannot supersede an unobserved %s',
  async effect => {
    const w = world();
    await w.call();
    const [first] = await w.open();
    const ref = { ferret: 's1', id: first!.id };
    if (effect === 'reject') await w.answer(ref, 'reject');
    else await w.service.dismiss(ref.ferret, ref.id, { kind: 'human' });
    const failed = await w.call({ ...w.asks, answers: async () => [], get: async () => undefined });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.answer.text).toContain('could not check');
    expect(await w.open()).toHaveLength(0);
    expect(await w.finalDecisions()).toEqual([]);
    await w.call(w.api());
    await w.call(w.api());
    expect(await w.open()).toHaveLength(0);
    expect(w.submissions()).toBe(0);
  },
);

test('r3 calvin 3: refund of an older reservation cannot reuse a later consumed approval', async () => {
  const w = world();
  const cheap = await w.call(w.asks, { cost: 800_000 });
  expect(cheap.ok).toBe(true);
  await w.call();
  const [ask] = await w.open();
  await w.answer({ ferret: 's1', id: ask!.id }, 'approve');
  expect((await w.call()).ok).toBe(true);
  expect(w.submissions()).toBe(2);
  if (cheap.ok) await w.ledger().refund(cheap.reservation);
  await Promise.all([w.call(w.api()), w.call(w.api()), w.call(w.api())]);
  expect(w.submissions()).toBe(2);
  expect(await w.open()).toHaveLength(1);
});

test.each(['throw', 'empty', 'damaged'] as const)(
  'a %s confirmation read never renews or remembers a final decision',
  async failure => {
    const w = world();
    await w.call();
    const opened = await w.open();
    const snapshots: AsksApi['snapshots'] = async filter => {
      if (failure === 'throw') throw new Error('temporary board failure');
      if (failure === 'empty') return [];
      return (await w.asks.snapshots(filter)).map(board => ({ ...board, items: [], resolved: [], parseErrors: 1 }));
    };
    const broken = { ...w.asks, answers: async () => [], get: async () => undefined, snapshots };
    for (let retry = 0; retry < 3; retry++) {
      const result = await w.call(broken);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.answer.text).toContain('could not check');
    }
    expect(await w.open()).toEqual(opened);
    expect(await w.finalDecisions()).toEqual([]);
    expect(w.submissions()).toBe(0);
    await w.answer({ ferret: 's1', id: opened[0]!.id }, 'approve');
    expect((await w.call()).ok).toBe(true);
  },
);

test('an answer from another ferret with the exact entry never authorizes or refuses this call', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  const answers = await w.asks.answers({ source: 'create-spend' as SourceKey });
  for (const effect of ['approve', 'reject'] as const) {
    const mixed = {
      ...w.asks,
      answers: async () => answers.map(answer => ({ ...answer, ferret: 'ferret-own', effect })),
    };
    expect((await w.call(mixed)).ok).toBe(false);
    expect(w.submissions()).toBe(0);
    expect(await w.finalDecisions()).toEqual([]);
  }
  expect((await w.call()).ok).toBe(true);
});

test('another ferret spending the same request cannot consume an unused approval', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  expect((await approvalFor(w.asks, details, w.ledger())).kind).toBe('approved');
  await w.call(w.api(), { ferret: 'ferret-own' });
  const [second] = await w.open();
  await w.answer({ ferret: 'ferret-own', id: second!.id }, 'approve');
  expect((await w.call(w.api(), { ferret: 'ferret-own' })).ok).toBe(true);
  expect((await w.call(w.api())).ok).toBe(true);
  expect(w.submissions()).toBe(2);
});

test('100 real later closes archive an expired ask; late approval fails; same request gets one durable successor', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  const ref = { ferret: 's1', id: first!.id };
  await w.asks.close(ref, 'expired');
  await w.archive();
  expect(await w.asks.get(ref)).toBeUndefined();
  const late = await w.answer(ref, 'approve');
  expect(late.ok).toBe(false);
  if (!late.ok) expect(late.error.code).toBe('not-found');
  const retry = await w.call();
  expect(retry.ok).toBe(false);
  expect(await w.open()).toHaveLength(1);
  const [successor] = await w.open();
  expect(successor!.id).not.toBe(first!.id);
  for (let i = 0; i < 3; i++) await w.call(w.api());
  expect((await w.open()).map(ask => ask.id)).toEqual([successor!.id]);
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
  await w.answer({ ferret: 's1', id: successor!.id }, 'approve');
  await Promise.all([w.call(), w.call(), w.call()]);
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('an approved unused decision read before archival survives Create restart and spends once', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  const ref = { ferret: 's1', id: first!.id };
  await w.answer(ref, 'approve');
  expect(await approvalFor(w.asks, details, w.ledger())).toEqual({ kind: 'approved' });
  await w.archive();
  expect(await w.asks.get(ref)).toBeUndefined();
  expect(await w.asks.answers({ source: 'create-spend' as SourceKey })).toHaveLength(0);
  await Promise.all([w.call(w.api()), w.call(w.api()), w.call(w.api())]);
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test.each(['reject', 'dismiss'] as const)(
  'an observed owner %s remains closed after archive and restart',
  async effect => {
    const w = world();
    await w.call();
    const [first] = await w.open();
    const ref = { ferret: 's1', id: first!.id };
    if (effect === 'reject') await w.answer(ref, 'reject');
    else await w.service.dismiss(ref.ferret, ref.id, { kind: 'human' });
    expect((await w.call()).ok).toBe(false);
    await w.archive();
    await w.call(w.api());
    await w.call(w.api());
    expect(await w.open()).toHaveLength(0);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
  },
);

test('a failed board read spends nothing and repeated retries keep the original ask, whose approval works', async () => {
  const w = world();
  await w.call();
  const broken = {
    snapshots: w.asks.snapshots,
    raise: w.asks.raise,
    answers: async () => [],
    get: async () => undefined,
  };
  const failed = await w.call(broken);
  expect(failed.ok).toBe(false);
  if (!failed.ok) {
    expect(failed.answer.text).toContain('could not check');
    expect(failed.answer.text).not.toContain('archived');
  }
  const opened = await w.open();
  expect(opened).toHaveLength(1);
  const successor = opened.at(-1)!;
  for (let i = 0; i < 3; i++) await w.call(broken);
  expect((await w.open()).map(ask => ask.id)).toEqual(opened.map(ask => ask.id));
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
  await w.answer({ ferret: 's1', id: successor.id }, 'approve');
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('a late answer to the predecessor cannot spend after renewal; only the successor approval can', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  const stale = await w.asks.answers({ source: 'create-spend' as SourceKey });
  await w.archive();
  await w.call();
  const successor = (await w.open()).at(-1)!;
  await w.call({ ...w.asks, answers: async () => stale });
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
  expect((await w.open()).map(ask => ask.id)).toEqual([successor.id]);
  await w.answer({ ferret: 's1', id: successor.id }, 'approve');
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('a thrown board read is retried; a failed receipt read or write never permits spending', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  const broken = {
    snapshots: w.asks.snapshots,
    raise: w.asks.raise,
    answers: async () => {
      throw new Error('temporary read failure');
    },
    get: w.asks.get,
  };
  expect((await w.call(broken)).ok).toBe(false);
  expect(await w.open()).toHaveLength(1);
  expect(w.submissions()).toBe(0);
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  const state = w.folder.port(manifest.data.state);
  const ledger = new SpendLedger({
    ...state,
    append: async () => {
      throw new Error('disk full');
    },
  });
  expect((await approvalFor(w.asks, details, ledger)).kind).toBe('unavailable');
  expect(w.submissions()).toBe(0);
  w.folder.plant(SPEND_DECISIONS, 'damaged-line\n');
  expect((await w.call()).ok).toBe(false);
  expect(w.submissions()).toBe(0);
  w.folder.plant(SPEND_DECISIONS, '');
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('reading a cheaper unused approval while a higher price asks also preserves it through archival', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  expect((await approvalFor(w.asks, { ...details, cost: 1_300_000 }, w.ledger())).kind).toBe('waiting');
  await w.archive();
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('an answered item whose receipt read failed does not become a terminal refusal', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  expect(
    (await w.call({ snapshots: w.asks.snapshots, raise: w.asks.raise, get: w.asks.get, answers: async () => [] })).ok,
  ).toBe(false);
  expect(w.submissions()).toBe(0);
  expect(await w.finalDecisions()).toEqual([]);
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test.each(['approve', 'reject'] as const)(
  'known gap: an owner %s archived before Create reads it asks afresh, never spends the lost decision',
  async decision => {
    const w = world();
    await w.call();
    const [first] = await w.open();
    const ref = { ferret: 's1', id: first!.id };
    await w.answer(ref, decision);
    // Deliberately do NOT retry Create while the answer is still visible.
    await w.archive();
    expect(await w.asks.get(ref)).toBeUndefined();
    expect(await w.asks.answers({ source: 'create-spend' as SourceKey })).toHaveLength(0);
    await w.call(w.api());
    const [successor] = await w.open();
    expect(successor!.id).not.toBe(first!.id);
    await w.call(w.api());
    await w.call(w.api());
    expect((await w.open()).map(ask => ask.id)).toEqual([successor!.id]);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
    await w.answer({ ferret: 's1', id: successor!.id }, 'approve');
    await Promise.all([w.call(w.api()), w.call(w.api()), w.call(w.api())]);
    expect(w.submissions()).toBe(1);
    expect(w.lines()).toHaveLength(1);
  },
);

for (const mismatch of ['unavailable', 'wrong-board', 'wrong-id', 'wrong-attempt'] as const) {
  test(`r8 keeps the owner cancellation open for ${mismatch} answers`, async () => {
    const w = world();
    await w.call();
    const [original] = await w.open();
    const ref = { ferret: 's1', id: original!.id };
    await w.call({
      get: async () => {
        throw new Error('EIO');
      },
    });
    const recovery = (await w.asks.open({})).find(item => item.kind === 'task')!;
    const cancel = { ferret: 's1', id: recovery.id };
    await w.answer(ref, 'approve');
    const port = {
      answers: async () => {
        if (mismatch === 'unavailable') throw new Error('EIO');
        return (await w.asks.answers({ source: 'create-spend' as SourceKey })).map(answer => ({
          ...answer,
          ...(mismatch === 'wrong-board' ? { ferret: 'ferret-own' } : {}),
          ...(mismatch === 'wrong-id' ? { ask: recovery.id } : {}),
          ...(mismatch === 'wrong-attempt' ? { entry: `${answer.entry}-r1` as EntryId } : {}),
        }));
      },
    };
    expect((await w.call(port, { cost: 900_000 })).ok).toBe(false);
    expect((await w.asks.get(cancel))?.state).toBe('open');
    expect(await w.finalDecisions()).toEqual([]);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
    // The still-open action remains usable after restart and wins over the older approval.
    expect((await w.service.resolve(cancel.ferret, cancel.id, { kind: 'human' })).ok).toBe(true);
    expect((await w.call(w.api(), { cost: 900_000 })).ok).toBe(false);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
  });
}

test.each(['snapshot', 'close'] as const)('r8 rechecks cancellation during verified answer %s', async race => {
  const w = world();
  await w.call();
  const [original] = await w.open();
  await w.call({
    get: async () => {
      throw new Error('EIO');
    },
  });
  const recovery = (await w.asks.open({})).find(item => item.kind === 'task')!;
  const cancel = { ferret: 's1', id: recovery.id };
  await w.answer({ ferret: 's1', id: original!.id }, 'approve');
  const resolve = async () => {
    expect((await w.service.resolve(cancel.ferret, cancel.id, { kind: 'human' })).ok).toBe(true);
  };
  expect(
    (
      await w.call(
        {
          answers: async (...args) => {
            const answers = await w.asks.answers(...args);
            if (race === 'snapshot') await resolve();
            return answers;
          },
          close: async (...args) => {
            if (race === 'close') await resolve();
            await w.asks.close(...args);
          },
        },
        { cost: 900_000 },
      )
    ).ok,
  ).toBe(false);
  expect(await w.finalDecisions()).toEqual([expect.objectContaining({ decision: 'declined' })]);
  expect((await w.call(w.api(), { cost: 900_000 })).ok).toBe(false);
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
});

test.each(['expired', 'source-gone', 'withdrawn'] as const)(
  'r8 a daemon %s at another price permits the normal cheaper retry',
  async reason => {
    const w = world();
    await w.call();
    const [original] = await w.open();
    await w.asks.close({ ferret: 's1', id: original!.id }, reason);
    expect((await w.call(w.api(), { cost: 900_000 })).ok).toBe(true);
    expect((await w.asks.open({})).filter(item => item.kind === 'task')).toEqual([]);
    expect(w.submissions()).toBe(1);
    expect(w.lines()).toHaveLength(1);
  },
);

test('r8 an initial journal failure creates no orphaned permission ask', async () => {
  const w = world();
  const state = w.folder.port(manifest.data.state);
  const ledger = new SpendLedger({
    ...state,
    append: async () => {
      throw new Error('disk full');
    },
  });
  expect((await w.call(w.asks, {}, ledger)).ok).toBe(false);
  expect(await w.open()).toEqual([]);
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
});

test.each(['raise', 'receipt'] as const)(
  'r8 interrupted initial %s retains an owner rejection across restart',
  async crash => {
    const w = world();
    const state = w.folder.port(manifest.data.state);
    let writes = 0;
    const ledger = new SpendLedger({
      ...state,
      append: async (store, record) => {
        if (++writes === 2 && crash === 'receipt') throw new Error('lost raise receipt');
        return await state.append(store, record);
      },
    });
    expect(
      (
        await w.call(
          {
            raise: async draft => {
              const ref = await w.asks.raise(draft);
              if (crash === 'raise') throw new Error('lost raise return');
              return ref;
            },
          },
          {},
          ledger,
        )
      ).ok,
    ).toBe(false);
    const [original] = await w.open();
    expect(original).toBeDefined();
    expect([...(await w.ledger().decisions()).values()]).toEqual([
      expect.objectContaining({ decision: 'pending', attempt: 0 }),
    ]);
    await w.answer({ ferret: 's1', id: original!.id }, 'reject');
    expect((await w.call(w.api(), { cost: 900_000 })).ok).toBe(false);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
  },
);

test('r8 an initial raise interrupted before creation retries the same ask', async () => {
  const w = world();
  expect(
    (
      await w.call({
        raise: async () => {
          throw new Error('raise offline');
        },
      })
    ).ok,
  ).toBe(false);
  expect(await w.open()).toHaveLength(0);
  expect((await w.call(w.api())).ok).toBe(false);
  expect(await w.open()).toHaveLength(1);
  expect((await w.asks.open({})).filter(item => item.kind === 'task')).toEqual([]);
  const [original] = await w.open();
  await w.answer({ ferret: 's1', id: original!.id }, 'approve');
  expect((await w.call(w.api())).ok).toBe(true);
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('r8 a lost initial receipt keeps its original price when reconciled by a cheaper retry', async () => {
  const w = world();
  expect(
    (
      await w.call({
        raise: async () => {
          throw new Error('raise offline');
        },
      })
    ).ok,
  ).toBe(false);
  expect((await w.call(w.api(), { cost: 900_000 })).ok).toBe(true);
  const [original] = await w.open();
  expect(original!.subject).toContain('$1.20');
  expect(original!.entry).toEndWith('-1200000');
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});
