import { expect, test } from 'bun:test';
import type { AskRef, AsksApi, EntryId, SourceKey } from '@ferretry/core-asks/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { asksPort } from '../../../../core/asks/daemon/adapters/asks-port.ts';
import { AgendaService } from '../../../../core/asks/daemon/lib/agenda/index.ts';
import { FakeLedgerRepository } from '../../../../core/asks/tests/unit/daemon/routes/support.ts';
import { CreateConfigSchema, SPEND_DECISIONS, SPEND_LEDGER } from '../../contract/index.ts';
import manifest from '../../manifest.ts';
import { paidCall, serialQueue } from '../../daemon/lib/paid-call.ts';
import { approvalFor, SpendLedger } from '../../daemon/lib/spend.ts';

// `child` is a sub-ferret started by `lead`; daemon asks about it land on the lead's board (its agenda home).
function subWorld() {
  let tick = 0;
  const repos = new Map<string, FakeLedgerRepository>();
  const repo = (f: string) => {
    if (!repos.has(f)) repos.set(f, new FakeLedgerRepository());
    return repos.get(f)!;
  };
  const service = new AgendaService(
    { read: async f => repo(f).read(), transact: async (f, apply) => repo(f).transact(f, apply) },
    { now: () => new Date(Date.UTC(2026, 10, 28) + tick++ * 1000).toISOString() },
    { has: async s => ['lead', 'child', 'sibling'].includes(s) },
    { raised: async () => undefined },
    undefined,
    undefined,
    {
      leadOf: async s => (s === 'child' || s === 'sibling' ? 'lead' : undefined),
      addressOf: async s => s,
    },
    undefined,
    { of: async s => (s === 'child' || s === 'sibling' ? 'lead' : s) },
  );
  const api = () =>
    asksPort(
      service,
      { ferrets: async () => ['lead', 'child', 'sibling'] },
      () => ({ schema: { parse: (r: unknown) => r } }) as never,
    );
  const asks = api();
  const folder = new MemoryStateFolder();
  let submissions = 0;
  const serial = serialQueue();
  const ledger = () => new SpendLedger(folder.port(manifest.data.state));
  const details = (ferret: string) => ({
    tool: 'generate_image' as const,
    what: 'one picture',
    promptLabel: 'Prompt',
    ferret,
    request: 'abcdef0123456789',
    receiptSequence: 0,
    cost: 1_200_000,
    model: 'flux-pro',
    threshold: 1_000_000,
    prompt: 'a fox',
  });
  const call = (ferret = 'child', port: AsksApi = api(), cost = 1_200_000, request = 'abcdef0123456789') =>
    serial(() =>
      paidCall(
        {
          asks: port,
          ledger: ledger(),
          now: () => new Date('2026-11-28T00:00:00.000Z'),
          config: () => ({ ...CreateConfigSchema.parse({}), timeZone: 'UTC' }),
        },
        {
          tool: 'generate_image',
          what: 'one picture',
          promptLabel: 'Prompt',
          ferret,
          request,
          cost,
          model: 'flux-pro',
          prompt: 'a fox',
          label: 'picture',
          priced: 'table',
          provider: 'p',
          cheaper: 'Use a cheaper model',
          run: async () => {
            submissions += 1;
            return { made: true };
          },
        },
      ),
    );
  const open = () => asks.open({ source: 'create-spend' as SourceKey });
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
        ferret: 'child',
        raisedBy: { kind: 'daemon' },
      });
      expect(ref.ferret).toBe('lead');
      await asks.close(ref, 'expired');
    }
  };
  const lines = () => (folder.files.get(SPEND_LEDGER.path) ?? '').trim().split('\n').filter(Boolean);
  const decisions = async () => (await folder.port(manifest.data.state).records(SPEND_DECISIONS)).records;
  const learn = (ferret = 'child') => approvalFor(api(), details(ferret), ledger());
  return {
    call,
    ledger,
    open,
    answer,
    asks,
    service,
    archive,
    lines,
    decisions,
    learn,
    submissions: () => submissions,
  };
}

test('PROBE sub-ferret: owner approval of an ask that landed on the lead board lets the child spend once', async () => {
  const w = subWorld();
  const first = await w.call();
  console.log('first:', first.ok ? 'SPENT' : first.answer.text);
  const asksOpen = await w.open();
  console.log(
    'open asks:',
    asksOpen.map(a => `${a.ferret}/${a.id}`),
  );
  expect(asksOpen).toHaveLength(1);
  await w.answer({ ferret: asksOpen[0]!.ferret!, id: asksOpen[0]!.id }, 'approve');
  for (let i = 0; i < 3; i++) {
    const r = await w.call();
    console.log(`retry ${i}:`, r.ok ? 'SPENT' : r.answer.text);
  }
  expect(w.submissions()).toBe(1);
});

test.each(['approve', 'reject', 'dismiss'] as const)(
  'r4 a landed %s stays with its requester across sibling calls, archival and restart',
  async effect => {
    const w = subWorld();
    await w.call();
    const [first] = await w.open();
    const ref: AskRef = { ferret: first!.ferret!, id: first!.id };
    expect(ref.ferret).toBe('lead');
    if (effect === 'dismiss') await w.service.dismiss(ref.ferret, ref.id, { kind: 'human' });
    else await w.answer(ref, effect);
    expect((await w.learn()).kind).toBe(effect === 'approve' ? 'approved' : 'declined');
    expect(await w.decisions()).toContainEqual(expect.objectContaining({ ferret: 'child', ask: ref }));
    // The identical request from a sibling lands on the SAME board, but is a different obligation.
    const sibling = await w.call('sibling');
    expect(sibling.ok).toBe(false);
    if (!sibling.ok) expect(sibling.answer.text).toContain('waiting');
    const [second] = await w.open();
    expect(second!.ferret).toBe('lead');
    expect(second!.id).not.toBe(first!.id);
    expect(second!.entry).not.toBe(first!.entry);
    await w.archive();
    expect(await w.asks.get(ref)).toBeUndefined();
    await Promise.all([w.call(), w.call(), w.call()]);
    expect(w.submissions()).toBe(effect === 'approve' ? 1 : 0);
    expect(w.lines()).toHaveLength(effect === 'approve' ? 1 : 0);
    // The sibling's own fresh approval still authorizes only that sibling's call.
    await w.answer({ ferret: 'lead', id: second!.id }, 'approve');
    expect((await w.call('sibling')).ok).toBe(true);
    expect(w.submissions()).toBe(effect === 'approve' ? 2 : 1);
  },
);

test.each(['before', 'after'] as const)(
  'r4 interruption %s successor raise preserves one landed successor',
  async when => {
    const w = subWorld();
    await w.call();
    const [first] = await w.open();
    const ref: AskRef = { ferret: 'lead', id: first!.id };
    await w.asks.close(ref, 'expired');
    const broken = {
      ...w.asks,
      raise: async (draft: Parameters<AsksApi['raise']>[0]) => {
        if (String(draft.entry).endsWith('-r1')) {
          if (when === 'after') await w.asks.raise(draft);
          throw new Error('synthetic interrupted successor raise');
        }
        return w.asks.raise(draft);
      },
    };
    expect((await w.call('child', broken)).ok).toBe(false);
    expect((await w.decisions()).at(-1)).toMatchObject({ decision: 'pending', attempt: 1, predecessor: ref });
    await Promise.all([w.call(), w.call(), w.call()]);
    const [successor] = await w.open();
    expect(await w.open()).toHaveLength(1);
    expect(successor!.ferret).toBe('lead');
    expect((await w.decisions()).at(-1)).toMatchObject({ attempt: 1, ask: { ferret: 'lead', id: successor!.id } });
    expect(w.submissions()).toBe(0);
    await w.answer({ ferret: 'lead', id: successor!.id }, 'approve');
    await Promise.all([w.call(), w.call(), w.call()]);
    expect(w.submissions()).toBe(1);
    expect(w.lines()).toHaveLength(1);
  },
);

test.each(['expired', 'approve'] as const)(
  'r4 two archived %s generations stay on the landed board and spend once',
  async effect => {
    const w = subWorld();
    await w.call();
    const seen: string[] = [];
    for (let generation = 0; generation < 2; generation++) {
      const [current] = await w.open();
      expect(current!.ferret).toBe('lead');
      seen.push(current!.id);
      const ref: AskRef = { ferret: 'lead', id: current!.id };
      // Cover both unanswered expiry and a never-read approval lost to archival.
      if (effect === 'approve') await w.answer(ref, 'approve');
      else await w.asks.close(ref, 'expired');
      const stale = await w.asks.answers({ source: 'create-spend' as SourceKey });
      await w.archive();
      expect(await w.asks.get(ref)).toBeUndefined();
      await Promise.all([w.call(), w.call(), w.call()]);
      const [fresh] = await w.open();
      expect(await w.open()).toHaveLength(1);
      expect(fresh!.ferret).toBe('lead');
      expect(seen).not.toContain(fresh!.id);
      await w.call('child', { ...w.asks, answers: async () => stale });
      expect((await w.open()).map(ask => ask.id)).toEqual([fresh!.id]);
      expect(w.submissions()).toBe(0);
      const pending = (await w.decisions()).at(-1)!;
      expect(pending).toMatchObject({
        attempt: generation + 1,
        ask: { ferret: 'lead', id: fresh!.id },
        predecessor: ref,
      });
    }
    const [last] = await w.open();
    await w.answer({ ferret: 'lead', id: last!.id }, 'approve');
    await Promise.all([w.call(), w.call(), w.call()]);
    expect(w.submissions()).toBe(1);
    expect(w.lines()).toHaveLength(1);
  },
);

test.each(['ferret', 'ask'] as const)(
  'r4 an answer with a different landed %s cannot authorize the child',
  async field => {
    const w = subWorld();
    await w.call();
    const [first] = await w.open();
    await w.answer({ ferret: 'lead', id: first!.id }, 'approve');
    const answers = await w.asks.answers({ source: 'create-spend' as SourceKey });
    for (const effect of ['approve', 'reject'] as const) {
      const mixed = {
        ...w.asks,
        answers: async () =>
          answers.map(answer => ({
            ...answer,
            effect,
            ...(field === 'ferret' ? { ferret: 'sibling' } : { ask: 'A999' as typeof answer.ask }),
          })),
      };
      expect((await w.call('child', mixed)).ok).toBe(false);
      expect(w.submissions()).toBe(0);
      expect((await w.decisions()).filter(record => record.decision !== 'pending')).toHaveLength(0);
    }
    expect((await w.call()).ok).toBe(true);
  },
);

const OTHER = 'fedcba9876543210';

for (const delivery of ['newest-first', 'oldest-first', 'separate-reads'] as const) {
  test.each([900_000, 1_100_000])(
    `a newer rejection beats an older current-receipt approval (${delivery}) at %i across restart`,
    async cost => {
      const w = subWorld();
      await w.call();
      const [original] = await w.open();
      expect((await w.call('child', undefined, 900_000)).ok).toBe(true);
      await w.call('child', undefined, 1_300_000);
      const current = (await w.open()).find(ask => ask.id !== original!.id)!;
      await w.answer({ ferret: current.ferret!, id: current.id }, 'approve');
      await w.answer({ ferret: original!.ferret!, id: original!.id }, 'reject');
      const answers = [...(await w.asks.answers({ source: 'create-spend' as SourceKey }))];
      answers.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      expect(Date.parse(answers[0]!.at)).toBeLessThan(Date.parse(answers[1]!.at));
      const port = {
        ...w.asks,
        answers: async () =>
          delivery === 'oldest-first'
            ? answers
            : delivery === 'newest-first'
              ? [...answers].reverse()
              : answers.slice(1),
      };
      // Every call constructs a new ledger over the same durable records.
      for (let i = 0; i < 3; i++) {
        const result = await w.call('child', i === 0 ? port : w.asks, cost);
        expect(!result.ok && result.answer.text).toContain(
          delivery === 'separate-reads' && i === 0 ? 'could not check' : 'rejected this same request',
        );
        expect(await w.ledger().standing('child', 'abcdef0123456789')).toMatchObject({ held: true });
      }
      expect({ submissions: w.submissions(), reservations: w.lines().length }).toEqual({
        submissions: 1,
        reservations: 1,
      });
      const [fresh] = await w.open();
      expect(await w.open()).toHaveLength(1);
      await w.answer({ ferret: fresh!.ferret!, id: fresh!.id }, 'approve');
      expect((await w.call('child', undefined, cost)).ok).toBe(true);
      expect(await w.ledger().standing('child', 'abcdef0123456789')).toMatchObject({ held: false });
      expect(w.submissions()).toBe(2);
    },
  );
}

/** A $1.20 call asks; the owner rejects it. */
async function rejected() {
  const w = subWorld();
  expect((await w.call('child', undefined, 1_200_000)).ok).toBe(false);
  const [ask] = await w.open();
  await w.answer({ ferret: ask!.ferret!, id: ask!.id }, 'reject');
  return w;
}

test('a $0.90 retry of a rejected request asks and spends nothing, across restart', async () => {
  const w = await rejected();
  const retry = await w.call('child', undefined, 900_000);
  expect(!retry.ok && retry.answer.text).toContain('rejected');
  expect(await w.open()).toHaveLength(1);
  const again = await w.call('child', undefined, 900_000);
  expect(again.ok).toBe(false);
  expect(await w.open()).toHaveLength(1);
  expect({ submissions: w.submissions(), reservations: w.lines().length }).toEqual({ submissions: 0, reservations: 0 });
});

test('a $1.10 retry of a rejected request raises exactly one ask', async () => {
  const w = await rejected();
  for (let i = 0; i < 3; i++) expect((await w.call('child', undefined, 1_100_000)).ok).toBe(false);
  expect(await w.open()).toHaveLength(1);
  expect(w.submissions()).toBe(0);
});

test('approving the fresh ask clears the hold, and the call spends once', async () => {
  const w = await rejected();
  await w.call('child', undefined, 900_000);
  const [fresh] = await w.open();
  await w.answer({ ferret: fresh!.ferret!, id: fresh!.id }, 'approve');
  expect((await w.call('child', undefined, 900_000)).ok).toBe(true);
  // The hold is gone: the next cheap call of the same request goes through with no ask.
  expect((await w.call('child', undefined, 900_000)).ok).toBe(true);
  expect({ submissions: w.submissions(), open: await w.open() }).toEqual({ submissions: 2, open: [] });
});

test('a rejected request after an approval holds again', async () => {
  const w = await rejected();
  await w.call('child', undefined, 900_000);
  await w.answer(await w.open().then(([a]) => ({ ferret: a!.ferret!, id: a!.id })), 'approve');
  expect((await w.call('child', undefined, 900_000)).ok).toBe(true);
  await w.call('child', undefined, 1_200_000);
  await w.answer(await w.open().then(([a]) => ({ ferret: a!.ferret!, id: a!.id })), 'reject');
  expect((await w.call('child', undefined, 900_000)).ok).toBe(false);
  expect(w.submissions()).toBe(1);
});

test('the ferret ending clears the hold', async () => {
  const w = await rejected();
  await w.call('child', undefined, 900_000);
  await w.ledger().release('child');
  expect((await w.call('child', undefined, 900_000)).ok).toBe(true);
  expect(w.submissions()).toBe(1);
});

test('a different request and a sibling ferret are unaffected', async () => {
  const w = await rejected();
  expect((await w.call('child', undefined, 900_000, OTHER)).ok).toBe(true);
  expect((await w.call('sibling', undefined, 900_000)).ok).toBe(true);
  await w.ledger().release('sibling');
  expect((await w.call('child', undefined, 900_000)).ok).toBe(false);
  expect(w.submissions()).toBe(2);
});

test.each([900_000, 1_100_000])(
  'a late rejection holds across earlier receipts and restart at %i micro-USD',
  async cost => {
    const w = subWorld();
    expect((await w.call()).ok).toBe(false);
    const [original] = await w.open();
    for (let i = 0; i < 2; i++) expect((await w.call('child', undefined, 900_000)).ok).toBe(true);
    await w.answer({ ferret: original!.ferret!, id: original!.id }, 'reject');
    for (let i = 0; i < 3; i++) {
      const retry = await w.call('child', undefined, cost);
      expect(!retry.ok && retry.answer.text).toContain('rejected this same request');
      expect(await w.ledger().standing('child', 'abcdef0123456789')).toMatchObject({ held: true });
    }
    expect({ submissions: w.submissions(), reservations: w.lines().length }).toEqual({
      submissions: 2,
      reservations: 2,
    });
    const [fresh] = await w.open();
    expect(await w.open()).toHaveLength(1);
    expect(fresh!.id).not.toBe(original!.id);
    await w.answer({ ferret: fresh!.ferret!, id: fresh!.id }, 'approve');
    expect((await w.call('child', undefined, cost)).ok).toBe(true);
    expect(w.submissions()).toBe(3);
    expect(await w.ledger().standing('child', 'abcdef0123456789')).toMatchObject({ held: false });
  },
);
