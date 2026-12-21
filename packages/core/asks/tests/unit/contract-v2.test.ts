import { describe, expect, test } from 'bun:test';
import {
  AskAboutSchema,
  AskIdSchema,
  type AskRow,
  askRefText,
  digestOf,
  ferretsOfAsk,
  InMemoryReceipts,
  RaiseInputSchema,
  RaiseMetaSchema,
} from '../../contract/v2/index.ts';
import { asksV2Conformance, StubAsksV2Store } from '../../contract/testing/v2.ts';

asksV2Conformance('StubAsksV2', () => {
  const store = new StubAsksV2Store();
  store.leads.set('ferret-own', 'lead-1');
  return {
    view: caller => store.view(caller),
    ferret: 's1',
    lineage: { lead: 'lead-1', sub: 'ferret-own', stranger: 'stranger-1' },
    published: () => store.answered,
  };
});

describe('v2 ids and inputs', () => {
  test('ask ids are machine-wide A-numbers', () => {
    expect(AskIdSchema.safeParse('A12').success).toBe(true);
    expect(AskIdSchema.safeParse('A0').success).toBe(false);
    expect(AskIdSchema.safeParse('F12').success).toBe(false);
    expect(askRefText(AskIdSchema.parse('A12'))).toBe('^A12');
  });
  test('an ask is about a task by its own id: a bug, a feature, an infra task or a chore', () => {
    for (const ref of ['B12', 'F412', 'I3', 'C9'])
      expect(AskAboutSchema.safeParse({ kind: 'task', ref }).success).toBe(true);
    expect(AskAboutSchema.safeParse({ kind: 'task', ref: 'X1' }).success).toBe(false);
    expect(AskAboutSchema.safeParse({ kind: 'task', ref: 'B0' }).success).toBe(false);
  });
  test('an agent raise names its ferret; a form names its fields', () => {
    const base = { kind: 'yesno', title: 't', why: 'w', raisedBy: 'agent' } as const;
    expect(RaiseInputSchema.safeParse(base).success).toBe(false);
    expect(RaiseInputSchema.safeParse({ ...base, from: 'f1' }).success).toBe(true);
    expect(RaiseInputSchema.safeParse({ ...base, from: 'f1', kind: 'form' }).success).toBe(false);
  });
  test('about and urgency default', () => {
    const parsed = RaiseInputSchema.parse({ kind: 'notice', title: 't', why: 'w', raisedBy: 'daemon' });
    expect(parsed.about).toEqual({ kind: 'machine' });
    expect(parsed.urgency).toBe(1);
  });
  test('a raise key and a request id are bounded', () => {
    expect(RaiseMetaSchema.safeParse({ requestId: 'r1', raiseKey: 'loop:L3:ci:7' }).success).toBe(true);
    expect(RaiseMetaSchema.safeParse({ requestId: 'r1', raiseKey: ' ' }).success).toBe(false);
    expect(RaiseMetaSchema.safeParse({ requestId: 'x'.repeat(129) }).success).toBe(false);
  });
  test('concurrent calls with one id run the act once', async () => {
    const receipts = new InMemoryReceipts<number>();
    let runs = 0;
    const act = async () => {
      runs += 1;
      await Promise.resolve();
      return runs;
    };
    const [a, b] = await Promise.all([
      receipts.once('c', 'r', digestOf('v', 1), act),
      receipts.once('c', 'r', digestOf('v', 1), act),
    ]);
    expect([a, b, runs]).toEqual([1, 1, 1]);
  });
});

describe('the ferrets whose board an ask is on', () => {
  const row = (over: Partial<Pick<AskRow, 'from' | 'about'>>): Pick<AskRow, 'from' | 'about'> => ({
    about: { kind: 'machine' },
    ...over,
  });

  test('is the ferret that raised it and the one it is about, each once', () => {
    expect(ferretsOfAsk(row({ from: 'f1' }))).toEqual(['f1']);
    expect(ferretsOfAsk(row({ about: { kind: 'ferret', ref: 'f2' } }))).toEqual(['f2']);
    expect(ferretsOfAsk(row({ from: 'f1', about: { kind: 'ferret', ref: 'f2' } }))).toEqual(['f1', 'f2']);
    expect(ferretsOfAsk(row({ from: 'f1', about: { kind: 'ferret', ref: 'f1' } }))).toEqual(['f1']);
  });

  test('is nobody for an ask no ferret raised and that is about no ferret', () => {
    expect(ferretsOfAsk(row({}))).toEqual([]);
    expect(ferretsOfAsk(row({ about: { kind: 'task', ref: 'F1' } }))).toEqual([]);
  });
});
