import { expect, test } from 'bun:test';
import { MemoryStateFolder, testHost } from '@ferretry/kernel/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { SPEND_DECISIONS, type SpendDecision } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import manifest from '../../manifest.ts';
import { requestStem, standingOf } from '../../daemon/lib/spend-holds.ts';
import { recoveryAnswer } from '../../daemon/lib/spend-recovery.ts';
import { SpendLedger } from '../../daemon/lib/spend.ts';

const ferret = 'child';
const request = 'abcdef0123456789';
const at = '2026-11-28T00:00:00.000Z';
const later = '2026-11-28T00:00:01.000Z';
const decision = (patch: Partial<SpendDecision>): SpendDecision => ({
  ferret,
  entry: `${requestStem(ferret, request)}0-1200000`,
  attempt: 0,
  decision: 'declined',
  ask: 'A1' as never,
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

test('undated cancellation persists its durable barrier; clock rollback never makes an older approval later', async () => {
  const folder = new MemoryStateFolder();
  const ledger = () => new SpendLedger(folder.port([SPEND_DECISIONS]));
  await ledger().remember(decision({ answerSequence: 2 }));
  const records = (await folder.port([SPEND_DECISIONS]).records(SPEND_DECISIONS)).records;
  expect(records[0]?.answerSequence).toBe(2);
  expect(records[0]?.learnedAt).toBeUndefined();
  await ledger().remember(decision({ decision: 'approved', answeredAt: later, answerSequence: 1 }));
  expect((await ledger().standing(ferret, request)).held).toBe(true);
  await ledger().remember(decision({ decision: 'approved', answeredAt: at, answerSequence: 3 }));
  expect((await ledger().standing(ferret, request)).held).toBe(false);
});

test('a completely undated legacy decline cannot be cleared by an unverifiable approval', () => {
  expect(standingOf([decision({}), decision({ decision: 'approved', answeredAt: later })], ferret, request).held).toBe(
    true,
  );
  expect(standingOf([decision({ answeredAt: at }), decision({ decision: 'approved' })], ferret, request).held).toBe(
    true,
  );
  expect(
    standingOf(
      [decision({ learnedAt: at }), decision({ decision: 'approved', answeredAt: later, answerSequence: 9 })],
      ferret,
      request,
    ).held,
  ).toBe(true);
});

test('a recovery cancel with no answer on the agenda reserves a durable owner order, never an invented time', async () => {
  const record = decision({ recovery: { ask: 'A2' as never } });
  let order = 10;
  const asks = {
    answers: async () => ({ rows: [] }),
    ownerAnswerBarrier: async () => ++order,
  };
  expect(await recoveryAnswer(asks as never, record)).toEqual({ answerSequence: 11 });
  // the owner's own answer carries its time and order
  const answered = { ...asks, answers: async () => ({ rows: [{ at, sequence: 7 }] }) };
  expect(await recoveryAnswer(answered as never, record)).toEqual({ answeredAt: at, answerSequence: 7 });
  const unavailable = {
    ...asks,
    answers: async () => {
      throw new Error('offline');
    },
  };
  await expect(recoveryAnswer(unavailable as never, record)).rejects.toThrow('offline');
  const refused = {
    ...asks,
    ownerAnswerBarrier: async () => {
      throw new Error('cannot reserve');
    },
  };
  await expect(recoveryAnswer(refused as never, record)).rejects.toThrow('cannot reserve');
});

test('ending a ferret lifts an unverifiable legacy cancellation durably; siblings and live ferrets stay held', async () => {
  for (const end of [{ state: 'stopped' as const }, { gone: true as const }]) {
    const host = await testHost({
      plugins: [daemon],
      fakes: { asks: new StubAsksV2(), ferrets: {} },
      fetch: async () => {
        throw new Error('no provider calls');
      },
    });
    const ledger = new SpendLedger(host.state('create').port(manifest.data.state));
    await ledger.remember(decision({ learnedAt: at }));
    await ledger.remember(decision({ ferret: 'sibling', entry: `${requestStem('sibling', request)}0-1200000` }));
    host.emit(FerretsChanged, { ferret, generation: 1, state: 'working' });
    await host.settle();
    expect((await ledger.standing(ferret, request)).held).toBe(true);
    host.emit(FerretsChanged, { ferret, generation: 2, ...end });
    await host.settle();
    const restarted = await host.restart();
    expect(
      (await new SpendLedger(restarted.state('create').port(manifest.data.state)).standing(ferret, request)).held,
    ).toBe(false);
    expect((await ledger.standing('sibling', request)).held).toBe(true);
    await restarted.stop();
  }
});

test('the answers catch-up runs as a job and on each asks.v2.answered wake-up, and an empty feed changes nothing', async () => {
  const host = await testHost({
    plugins: [daemon],
    fakes: { asks: new StubAsksV2(), ferrets: {} },
    fetch: async () => {
      throw new Error('no provider calls');
    },
  });
  expect(host.jobIds()).toContain('catch-up-answers');
  await host.runJob('catch-up-answers');
  host.emit(AskAnsweredV2, { ask: 'A1' as never, answerId: 'an_000000000000000000000001' as never, raiser: 'create' });
  await host.settle();
  const ledger = new SpendLedger(host.state('create').port(manifest.data.state));
  expect([...(await ledger.decisions()).values()]).toEqual([]);
  await host.stop();
});
