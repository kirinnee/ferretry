import { describe, expect, test } from 'bun:test';
import { FakeAsks } from '@ferretry/core-asks/contract/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { CreateConfigSchema, SPEND_DECISIONS } from '../../contract/index.ts';
import { requestDigest } from '../../daemon/lib/paid-call.ts';
import { approvalFor, dayOf, judgeSpend, SpendLedger } from '../../daemon/lib/spend.ts';

const config = { ...CreateConfigSchema.parse({}), timeZone: 'UTC' };
const facts = (spentToday: number) => ({ spentToday, receiptSequence: 0 });

describe('judgeSpend: the day’s cap is a wall, the one-call limit is a question', () => {
  test('a call under the limit goes', () => {
    expect(judgeSpend(30_000, facts(0), config)).toEqual({ kind: 'go' });
  });
  test('exactly $1 goes; a cent over asks', () => {
    expect(judgeSpend(1_000_000, facts(0), config)).toEqual({ kind: 'go' });
    expect(judgeSpend(1_010_000, facts(0), config)).toEqual({ kind: 'ask', threshold: 1_000_000 });
  });
  test('a call that would pass $5 for the day is refused, and it is refused before it is asked', () => {
    const verdict = judgeSpend(1_200_000, facts(4_000_000), config);
    expect(verdict.kind).toBe('refuse');
    expect(verdict.kind === 'refuse' && verdict.sentence).toContain('$5.00');
  });
  test('exactly reaching $5 is allowed', () => {
    expect(judgeSpend(1_000_000, facts(4_000_000), config).kind).toBe('go');
  });
});

describe('dayOf is the owner’s day', () => {
  test('the same instant is two days in two zones', () => {
    const at = new Date('2026-11-24T03:00:00Z');
    expect(dayOf(at, 'UTC')).toBe('2026-11-24');
    expect(dayOf(at, 'America/Los_Angeles')).toBe('2026-11-23');
  });
});

describe('requestDigest', () => {
  test('is the same for the same words, and differs by model, size and words', () => {
    const base = { prompt: 'a fox', model: 'flux-dev', size: 'square' } as const;
    const digest = (parts: Record<string, string | number | boolean>) => requestDigest('generate_image', parts);
    expect(digest(base)).toBe(digest({ ...base }));
    expect(digest(base)).toMatch(/^[0-9a-f]{16}$/u);
    expect(digest({ ...base, model: 'flux-pro' })).not.toBe(digest(base));
    expect(digest({ ...base, size: 'square_hd' })).not.toBe(digest(base));
    expect(digest({ ...base, prompt: 'a cat' })).not.toBe(digest(base));
  });
  test('does not depend on the order the settings are written in, and differs by tool, number and flag', () => {
    expect(requestDigest('generate_sfx', { prompt: 'a bell', seconds: 5 })).toBe(
      requestDigest('generate_sfx', { seconds: 5, prompt: 'a bell' }),
    );
    expect(requestDigest('generate_sfx', { prompt: 'a bell', seconds: 6 })).not.toBe(
      requestDigest('generate_sfx', { prompt: 'a bell', seconds: 5 }),
    );
    expect(requestDigest('generate_music', { prompt: 'a bell', seconds: 5 })).not.toBe(
      requestDigest('generate_sfx', { prompt: 'a bell', seconds: 5 }),
    );
    expect(requestDigest('generate_music', { prompt: 'x', instrumental: true })).not.toBe(
      requestDigest('generate_music', { prompt: 'x', instrumental: false }),
    );
  });
});

describe('approvalFor goes through Asks, and only the owner’s answer approves', () => {
  const details = {
    tool: 'generate_image' as const,
    what: 'one picture',
    promptLabel: 'Prompt',
    ferret: 'f1',
    request: 'abcdef0123456789',
    receiptSequence: 0,
    cost: 1_200_000,
    model: 'flux-pro',
    threshold: 1_000_000,
    prompt: 'a fox',
  };
  test('the first ask waits; asking again finds the same ask; approve approves; the next time asks again', async () => {
    const asks = new FakeAsks();
    const ledger = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
    const first = await approvalFor(asks, details, ledger);
    expect(first.kind).toBe('waiting');
    expect(await approvalFor(asks, details, ledger)).toEqual(first);
    const [open] = await asks.open({});
    expect(open).toMatchObject({ source: 'create-spend', kind: 'permission', ferret: 'f1', blocking: true });
    expect(open?.subject).toContain('$1.20');
    expect(open?.subject).toContain('one picture');
    asks.answerAs({ ferret: 'f1', id: open!.id }, 'approve');
    expect(await approvalFor(asks, details, ledger)).toEqual({ kind: 'approved' });
    // a paid-for request is a NEW question the next time: the entry carries how many times it was spent
    expect((await approvalFor(asks, { ...details, receiptSequence: 1 }, ledger)).kind).toBe('waiting');
  });
  test('an approval holds up to the price it was asked at: a higher price asks again, an equal or lower one does not', async () => {
    const asks = new FakeAsks();
    const ledger = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
    await approvalFor(asks, details, ledger);
    const [open] = await asks.open({});
    // the price is part of the entry the ask is keyed by
    expect(String(open?.entry)).toMatch(/^abcdef0123456789-[a-f0-9]{16}-0-1200000$/u);
    asks.answerAs({ ferret: 'f1', id: open!.id }, 'approve');
    expect(await approvalFor(asks, { ...details, cost: 1_100_000 }, ledger)).toEqual({ kind: 'approved' });
    const dearer = await approvalFor(asks, { ...details, cost: 1_300_000 }, ledger);
    expect(dearer.kind).toBe('waiting');
    expect(await asks.open({})).toHaveLength(1);
    expect(String((await asks.open({}))[0]?.entry)).toMatch(/^abcdef0123456789-[a-f0-9]{16}-0-1300000$/u);
  });
  test('reject declines, and so does a dismissal', async () => {
    const asks = new FakeAsks();
    const ledger = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
    await approvalFor(asks, details, ledger);
    const [open] = await asks.open({});
    asks.answerAs({ ferret: 'f1', id: open!.id }, 'reject');
    expect(await approvalFor(asks, details, ledger)).toEqual({ kind: 'declined' });
  });
  test('an ask that closed with no answer (expired) raises one successor and reuses it on every retry', async () => {
    const asks = new FakeAsks();
    const ledger = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
    const first = await approvalFor(asks, details, ledger);
    expect(first.kind).toBe('waiting');
    const [open] = await asks.open({});
    await asks.close({ ferret: 'f1', id: open!.id }, 'expired');
    const retry = await approvalFor(asks, details, ledger);
    expect(retry).toMatchObject({ kind: 'renewed', why: 'expired' });
    expect(retry.kind === 'renewed' && retry.ask).not.toBe(open!.id);
    expect(await approvalFor(asks, details, ledger)).toEqual(retry);
    // only one fresh decision is put in front of the owner
    expect(await asks.open({})).toHaveLength(1);
  });
  test.each(['withdrawn', 'superseded', 'source-gone', 'dismissed', 'answered'] as const)(
    'an ask the daemon closed as %s renews only if eligible',
    async reason => {
      const asks = new FakeAsks();
      const ledger = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
      await approvalFor(asks, details, ledger);
      const [open] = await asks.open({});
      await asks.close({ ferret: 'f1', id: open!.id }, reason);
      const renewed = reason !== 'dismissed' && reason !== 'answered';
      expect(await approvalFor(asks, details, ledger)).toMatchObject({
        kind: renewed ? 'renewed' : 'closed',
        why: reason,
      });
      const repeated = await approvalFor(asks, details, ledger);
      expect(repeated.kind).toBe(renewed ? 'renewed' : 'closed');
      expect(await asks.open({})).toHaveLength(renewed ? 1 : 0);
    },
  );
  test('an ask whose item cannot be read gets one successor on retry', async () => {
    const asks = new FakeAsks();
    const ledger = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
    await approvalFor(asks, details, ledger);
    const [open] = await asks.open({});
    await asks.close({ ferret: 'f1', id: open!.id }, 'expired');
    asks.archive({ ferret: 'f1', id: open!.id });
    expect(await asks.get({ ferret: 'f1', id: open!.id })).toBeUndefined();
    const retry = await approvalFor(asks, details, ledger);
    expect(retry).toMatchObject({ kind: 'renewed', why: 'gone' });
    expect(await approvalFor(asks, details, ledger)).toEqual(retry);
    expect(await asks.open({})).toHaveLength(1);
  });
  test('an answered ask stays closed as it was answered: reject declines, approve approves', async () => {
    const asks = new FakeAsks();
    const ledger = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
    await approvalFor(asks, details, ledger);
    const [open] = await asks.open({});
    asks.answerAs({ ferret: 'f1', id: open!.id }, 'reject');
    expect(await approvalFor(asks, details, ledger)).toEqual({ kind: 'declined' });
    expect(await approvalFor(asks, details, ledger)).toEqual({ kind: 'declined' });
    expect(await asks.open({})).toHaveLength(0);
  });
  test('an agenda that cannot take the ask means nothing is sent', async () => {
    const broken = {
      raise: async () => {
        throw new Error('the board is full');
      },
      answers: async () => [],
      get: async () => undefined,
      snapshots: async () => [],
      standing: async () => {
        throw new Error('the board is full');
      },
      close: async () => undefined,
    };
    const result = await approvalFor(broken, details, new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS])));
    expect(result.kind).toBe('unavailable');
  });
});
