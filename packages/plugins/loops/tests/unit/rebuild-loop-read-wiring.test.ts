import { describe, expect, it } from 'bun:test';
import { EMPTY_BOOK, type Book, type RoundRunRow } from '../../contract/index.ts';
import { buildLoopRead } from '../../daemon/lib/rebuild/loop-read-wiring.ts';

const SHA = 'c'.repeat(40);
const run: RoundRunRow = {
  task: 'F1',
  project: 'main',
  lead: 'lead-1',
  state: 'active',
  reason: null,
  config: { folder: '/w/x', runtimes: { builder: 'b', reviewers: ['r'] } },
  startedAt: 1,
  endedAt: null,
  generation: 1,
};
const meta = {
  task: 'F1',
  n: 1,
  headSha: SHA,
  state: 'reviewing' as const,
  startedAt: 0,
  endedAt: null,
  missed: false,
  rev: 1,
  generation: 1,
  specDigest: null,
  visit: 1,
};
const seat = {
  task: 'F1',
  round: 1,
  ferret: 'f-b',
  role: 'builder' as const,
  lead: 'lead-1',
  startedAt: 5,
  endedAt: null,
  generation: 1,
  slot: 'builder',
};
const sweetSpend = {
  status: 'read' as const,
  inputTokens: 100,
  cachedInputTokens: 60,
  outputTokens: 7,
  cost: { usdMicros: 1_000, unpricedCalls: 0 },
  peak: { tokens: 50, window: 200 },
};

/** What the daemon's root holds, made up: the book a task has, whether Usage is on, and the project's own round limit. */
const parts = (over: {
  readonly book?: { readonly ok: true; readonly value: Book | undefined } | { readonly ok: false };
  readonly usage?: 'off' | 'on';
  readonly projectRounds?: number;
  readonly waitsFor?: (ferret: string) => Promise<string | undefined>;
}) => {
  const asked: string[] = [];
  const read = {
    kernel: {
      state: {
        read: async (_state: unknown, task: string) => {
          asked.push(task);
          return over.book ?? { ok: true as const, value: EMPTY_BOOK };
        },
      },
      config: {
        file: () => ({ build: { rounds: 4 } }),
        collection: () => ({
          get: (project: string) =>
            project === 'main' && over.projectRounds !== undefined
              ? { build: { rounds: over.projectRounds } }
              : undefined,
        }),
      },
    },
    runner: { runs: { get: async () => run } },
    records: { rounds: { roundsOf: async () => [meta], roles: async () => [seat] } },
    needs: { ferrets: { get: async () => ({ model: 'made-up-model' }) } },
    uses: {
      usage: {
        current: () => (over.usage === 'on' ? { sessionSpend: async () => new Map([['f-b', sweetSpend]]) } : undefined),
      },
    },
    ...(over.waitsFor === undefined ? {} : { waitsFor: over.waitsFor }),
  };
  return { read: buildLoopRead(read as never), asked };
};

describe('who answers the loop read', () => {
  it('should read the task’s book, the ferret’s model and the start line, and take the round limit from the project before the machine', async () => {
    const book: Book = { ...EMPTY_BOOK, tries: [{ generation: 1, round: 1, sentBack: 2 } as never] };
    const { read, asked } = parts({
      book: { ok: true, value: book },
      projectRounds: 3,
      waitsFor: async () => 'a free place',
    });

    const answer = await read.show('F1');

    expect(asked).toEqual(['F1']);
    expect(answer.run?.of).toBe(3);
    expect(answer.rounds[0]?.decided).toContain('The builder was sent back 2 times for red checks.');
    expect(answer.rounds[0]?.seats[0]).toMatchObject({ model: 'made-up-model', waiting: 'a free place' });
  });

  it('should show no decisions, and invent none, when the book is damaged or empty', async () => {
    for (const book of [{ ok: false as const }, { ok: true as const, value: undefined }]) {
      const answer = await parts({ book }).read.show('F1');
      expect(answer.rounds[0]?.decided).toEqual([]);
    }
  });

  it('should say a ferret’s spend when Usage is on, and "not known" when Usage is off', async () => {
    expect((await parts({ usage: 'on' }).read.show('F1')).rounds[0]?.seats[0]).toMatchObject({
      tokens: { input: 100, cached: 60, output: 7 },
      usdMicros: 1_000,
    });
    expect((await parts({ usage: 'off' }).read.show('F1')).rounds[0]?.seats[0]).toMatchObject({
      tokens: null,
      usdMicros: null,
    });
  });

  it('should take the round limit from the machine alone when the project says nothing, and a start line nobody keeps says nothing', async () => {
    const answer = await parts({}).read.show('F1');
    expect(answer.run?.of).toBe(4);
    expect(answer.rounds[0]?.seats[0]?.waiting).toBeNull();
  });
});
