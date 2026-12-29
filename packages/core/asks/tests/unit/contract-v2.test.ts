import { describe, expect, test } from 'bun:test';
import {
  AgendaCreateSchema,
  AskAboutSchema,
  AskIdSchema,
  type AskRow,
  askRefText,
  digestOf,
  AskRowSchema,
  ferretsOfAsk,
  InMemoryReceipts,
  RaiseInputSchema,
  RaiseMetaSchema,
} from '../../contract/v2/index.ts';
import { asksV2Conformance, StubAsksV2Store, withAgendas } from '../../contract/testing/v2.ts';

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
  const row = (over: Partial<Pick<AskRow, 'from' | 'about' | 'chat'>>): Pick<AskRow, 'from' | 'about' | 'chat'> => ({
    about: { kind: 'machine' },
    ...over,
  });

  test('is the ferret that raised it and the one it is about, each once', () => {
    expect(ferretsOfAsk(row({ from: 'f1' }))).toEqual(['f1']);
    expect(ferretsOfAsk(row({ about: { kind: 'ferret', ref: 'f2' } }))).toEqual(['f2']);
    expect(ferretsOfAsk(row({ from: 'f1', about: { kind: 'ferret', ref: 'f2' } }))).toEqual(['f1', 'f2']);
    expect(ferretsOfAsk(row({ from: 'f1', about: { kind: 'ferret', ref: 'f1' } }))).toEqual(['f1']);
  });

  test('and the one in whose chat it stands, when it is about a task; a list with that word and one without are both read', () => {
    const about = { kind: 'task', ref: 'F12' } as const;
    expect(ferretsOfAsk(row({ about }))).toEqual([]);
    expect(ferretsOfAsk(row({ about, chat: 'f3' }))).toEqual(['f3']);
    expect(ferretsOfAsk(row({ about, from: 'f3', chat: 'f3' }))).toEqual(['f3']);
    const plain = {
      ...{
        id: 'A1',
        ref: '^A1',
        type: 'reply',
        state: 'open',
        title: 'May the watch start?',
        urgency: 2,
        waiting: 'owner',
      },
      ...{ about, raisedBy: 'daemon', at: '2026-12-28T20:00:00.000Z' },
    };
    const list = [plain, { ...plain, chat: 'f3' }];
    expect(AskRowSchema.array().parse(list) as unknown).toEqual(list);
  });

  test('is nobody for an ask no ferret raised and that is about no ferret', () => {
    expect(ferretsOfAsk(row({}))).toEqual([]);
    expect(ferretsOfAsk(row({ about: { kind: 'task', ref: 'F1' } }))).toEqual([]);
  });
});

describe('withAgendas: the stub’s agenda port', () => {
  const agenda = (tasks: readonly string[]) =>
    AgendaCreateSchema.parse({
      agenda: {
        title: 'Approve the spec',
        topic: 'A1',
        premise: 'It needs your yes.',
        context: '',
        whereWeAre: 'Waiting.',
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: 'approve', label: 'Approve' },
                { id: 'change', label: 'Change' },
              ],
              recommended: 'approve',
              why: 'Because.',
            },
            after: 'Then it starts.',
          },
        ],
        links: { tasks, artifacts: [] },
      },
    });

  test('raises one choice ask per key, named by option ids and about the linked task', async () => {
    const view = withAgendas(new StubAsksV2Store().view('board'));
    const first = await view.raiseAgenda?.(agenda(['F7']), { requestId: 'r1', raiseKey: 'board.spec:F7:v1' });
    const again = await view.raiseAgenda?.(agenda(['F7']), { requestId: 'r2', raiseKey: 'board.spec:F7:v1' });

    expect(again).toBe(first);
    const open = (await view.find({ key: 'board.spec:F7:v1', state: ['open'] })).rows;
    expect(open).toHaveLength(1);
    expect(open[0]?.about).toEqual({ kind: 'task', ref: 'F7' });
  });

  test('a topic-only agenda is about the machine, and every other member of the view still works', async () => {
    const view = withAgendas(new StubAsksV2Store().view('board'));
    const id = await view.raiseAgenda?.(agenda([]), { requestId: 'r3', raiseKey: 'board.autonomy:A1' });

    expect((await view.show(id as never))?.about).toEqual({ kind: 'machine' });
    expect(typeof view.close).toBe('function');
  });
});
