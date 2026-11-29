import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { EntryIdSchema } from '@ferretry/core-asks/contract';
import { SPEND_DECISIONS, type SpendDecision } from '../../contract/index.ts';
import { requestStem, standingOf } from '../../daemon/lib/spend-holds.ts';
import { recoveryAnswer } from '../../daemon/lib/spend-recovery.ts';
import { SpendLedger } from '../../daemon/lib/spend.ts';

const ferret = 'child';
const request = 'abcdef0123456789';
const at = '2026-11-28T00:00:00.000Z';
const later = '2026-11-28T00:00:01.000Z';
const decision = (patch: Partial<SpendDecision>): SpendDecision => ({
  ferret,
  entry: EntryIdSchema.parse(`${requestStem(ferret, request)}0-1200000`),
  attempt: 0,
  decision: 'declined',
  ask: { ferret: 'lead', id: 'A1' as never },
  ...patch,
});

for (const reverse of [false, true]) {
  test(`ambiguous legacy ties hold in either journal order: ${reverse}`, () => {
    const decline = decision({ answeredAt: at });
    const approval = decision({ decision: 'approved', answeredAt: at });
    expect(standingOf(reverse ? [approval, decline] : [decline, approval], ferret, request).held).toBe(true);
    expect(standingOf([decline, decision({ decision: 'approved', answeredAt: later })], ferret, request).held).toBe(
      false,
    );
  });
}

test('daemon order remains authoritative through wall-clock rollback and duplicate learning', () => {
  const decline = decision({ answeredAt: later, answerSequence: 1 });
  const approval = decision({ decision: 'approved', answeredAt: at, answerSequence: 2 });
  expect(standingOf([approval, decline, decline], ferret, request).held).toBe(false);
  expect(standingOf([approval, decision({ answeredAt: at, answerSequence: 3 })], ferret, request).held).toBe(true);
});

test('undated cancellation persists its learning barrier and only a later owner answer can clear it after restart', async () => {
  const folder = new MemoryStateFolder();
  const before = new Date().toISOString();
  const ledger = () => new SpendLedger(folder.port([SPEND_DECISIONS]), () => new Date(before));
  await ledger().remember(decision({}));
  const records = (await folder.port([SPEND_DECISIONS]).records(SPEND_DECISIONS)).records;
  expect(records[0]?.learnedAt).toBeDefined();
  expect(records[0]!.learnedAt! >= before).toBe(true);
  await ledger().remember(decision({ decision: 'approved', answeredAt: at }));
  expect((await ledger().standing(ferret, request)).held).toBe(true);
  await ledger().remember(decision({ decision: 'approved', answeredAt: new Date(Date.now() + 1_000).toISOString() }));
  expect((await ledger().standing(ferret, request)).held).toBe(false);
});

test('a completely undated legacy decline cannot be cleared by an unverifiable approval', () => {
  expect(standingOf([decision({}), decision({ decision: 'approved', answeredAt: later })], ferret, request).held).toBe(
    true,
  );
  expect(standingOf([decision({ answeredAt: at }), decision({ decision: 'approved' })], ferret, request).held).toBe(
    true,
  );
});

test('missing and unreadable recovery snapshots supply no invented owner time or order', async () => {
  const record = decision({ recovery: { ask: { ferret: 'lead', id: 'A2' as never } } });
  for (const boards of [
    [],
    [{ sessionId: 'lead', parseErrors: 1, resolved: [] }],
    [{ sessionId: 'lead', parseErrors: 0, resolved: [] }],
  ]) {
    expect(await recoveryAnswer({ snapshots: async () => boards } as never, record)).toEqual({});
  }
});
