import { describe, expect, it } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { EMPTY_BOOK, type RoundRunRow } from '../../contract/index.ts';
import { LoopReadService, type LoopReadDeps } from '../../daemon/lib/rebuild/loop-read-service.ts';

const SHA = 'b'.repeat(40);
const run: RoundRunRow = {
  task: 'F1',
  project: 'unfiled',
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
const roleRow = (ferret: string, slot: string) => ({
  task: 'F1',
  round: 1,
  ferret,
  role: 'builder' as const,
  lead: 'lead-1',
  startedAt: 5,
  endedAt: null,
  generation: 1,
  slot,
});

const deps = (over: Partial<LoopReadDeps> = {}): LoopReadDeps => ({
  runs: { get: async () => run },
  rounds: {
    roundsOf: async () => [meta],
    roles: async () => [roleRow('f-b', 'builder'), roleRow('f-r', 'review:1:1')],
  },
  book: async () => EMPTY_BOOK,
  ferrets: { get: async ferret => (ferret === 'f-b' ? { model: 'made-up-model' } : undefined) },
  waiting: async ferret => (ferret === 'f-r' ? 'a free place' : undefined),
  spend: async () =>
    new Map([
      [
        'f-b',
        {
          status: 'read' as const,
          inputTokens: 100,
          cachedInputTokens: 60,
          outputTokens: 7,
          cost: { usdMicros: 2_000_000, unpricedCalls: 0 },
          peak: { tokens: 5_000, window: 200_000 },
        },
      ],
      ['f-r', { status: 'pending' as const, note: 'queued' }],
    ]),
  roundLimit: () => 6,
  ...over,
});

describe('the loop read service', () => {
  it('reads each ferret once and says "not known" (null) where another plugin cannot say', async () => {
    const answer = await new LoopReadService(deps()).show('F1');
    const [builder, reviewer] = answer.rounds[0]?.seats ?? [];
    expect(builder).toMatchObject({
      model: 'made-up-model',
      waiting: null,
      tokens: { input: 100, cached: 60, output: 7 },
      usdMicros: 2_000_000,
      context: { tokens: 5_000, window: 200_000 },
    });
    expect(reviewer).toMatchObject({
      model: null,
      waiting: 'a free place',
      tokens: null,
      usdMicros: null,
      context: null,
    });
    expect(answer.run).toEqual({ state: 'active', reason: null, of: 6 });
  });

  it('a price that is missing for some calls is not a money figure', async () => {
    const answer = await new LoopReadService(
      deps({
        spend: async () =>
          new Map([
            [
              'f-b',
              {
                status: 'read' as const,
                inputTokens: 1,
                cachedInputTokens: 0,
                outputTokens: 1,
                cost: { usdMicros: 40, unpricedCalls: 2 },
              },
            ],
          ]),
      }),
    ).show('F1');
    expect(answer.rounds[0]?.seats[0]?.usdMicros).toBeNull();
    expect(answer.rounds[0]?.seats[0]?.context).toBeNull();
  });

  it('a ferret Usage has read only in part keeps what was read and is marked partial', async () => {
    const answer = await new LoopReadService(
      deps({
        spend: async () =>
          new Map([
            [
              'f-b',
              {
                status: 'partial' as const,
                inputTokens: 10,
                cachedInputTokens: 0,
                outputTokens: 2,
                cost: { usdMicros: 500_000, unpricedCalls: 0 },
              },
            ],
          ]),
      }),
    ).show('F1');
    expect(answer.rounds[0]?.seats[0]).toMatchObject({
      tokens: { input: 10, cached: 0, output: 2 },
      usdMicros: 500_000,
      partial: true,
    });
    expect(answer.rounds[0]?.seats[1]).toMatchObject({ partial: false });
  });

  it('a read that throws leaves that one fact unknown and the rest stands', async () => {
    const answer = await new LoopReadService(
      deps({
        ferrets: {
          get: async () => {
            throw new Error('down');
          },
        },
        spend: async () => {
          throw new Error('down');
        },
      }),
    ).show('F1');
    expect(answer.rounds[0]?.seats.map(seat => seat.model)).toEqual([null, null]);
    expect(answer.rounds[0]?.seats[0]?.tokens).toBeNull();
  });

  it('a task that is not a task is a 400, and a task with no run answers an empty read', async () => {
    await expect(new LoopReadService(deps()).show('nope')).rejects.toBeInstanceOf(ApiError);
    const answer = await new LoopReadService(deps({ runs: { get: async () => undefined } })).show('F1');
    expect(answer).toEqual({ task: 'F1', run: null, rounds: [], notes: [] });
  });
});
