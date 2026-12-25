import { describe, expect, it } from 'bun:test';
import { EMPTY_BOOK, LoopReadSchema, type Book, type RoundRunRow } from '../../contract/index.ts';
import { type SeatKnown, projectLoopRead } from '../../daemon/lib/rebuild/loop-read.ts';

const SHA = 'a'.repeat(40);
const run = (over: Partial<RoundRunRow> = {}): RoundRunRow => ({
  task: 'F1',
  project: 'unfiled',
  lead: 'lead-1',
  state: 'active',
  reason: null,
  config: { folder: '/w/x', runtimes: { builder: 'b', reviewers: ['r'] } },
  startedAt: 1_000,
  endedAt: null,
  generation: 2,
  ...over,
});
const meta = (n: number, state: 'building' | 'reviewing' | 'judging' | 'designing' | 'closed' = 'closed') => ({
  task: 'F1',
  n,
  headSha: SHA,
  state,
  startedAt: 0,
  endedAt: null,
  missed: false,
  rev: 1,
  generation: 2,
  specDigest: null,
  visit: 1,
});
const role = (round: number, slot: string, ferret: string, startedAt: number, endedAt: number | null = null) => ({
  task: 'F1',
  round,
  ferret,
  role: 'reviewer' as const,
  lead: 'lead-1',
  startedAt,
  endedAt,
  generation: 2,
  slot,
});
const nothing: SeatKnown = { model: null, waiting: null, spend: undefined };
const read = (over: Partial<Parameters<typeof projectLoopRead>[0]> = {}) =>
  projectLoopRead({
    task: 'F1',
    run: run(),
    of: 6,
    rounds: [],
    book: EMPTY_BOOK,
    known: () => nothing,
    areaOf: slot => `area ${slot.split(':')[2] ?? '1'}`,
    ...over,
  });

describe('the loop read of one task', () => {
  it('says there is no run and no round when nobody started one', () => {
    const answer = read({ run: undefined });
    expect(answer).toEqual({ task: 'F1', run: null, rounds: [], notes: [] });
    expect(LoopReadSchema.safeParse(answer).success).toBe(true);
  });

  it('groups the seats of a round in the order a person reads them, with an area on each reviewer', () => {
    const answer = read({
      rounds: [
        {
          meta: meta(1),
          roles: [
            role(1, 'dampener', 'f-d', 40, 50),
            role(1, 'review:2:1', 'f-r2', 20, 30),
            role(1, 'builder', 'f-b', 0, 10),
            role(1, 'review:1:2', 'f-r1', 21, 31),
          ],
        },
      ],
    });
    expect(answer.rounds).toHaveLength(1);
    expect(answer.rounds[0]?.seats.map(seat => [seat.role, seat.ferret, seat.area])).toEqual([
      ['builder', 'f-b', null],
      ['reviewer', 'f-r2', 'area 1'],
      ['reviewer', 'f-r1', 'area 2'],
      ['dampener', 'f-d', null],
    ]);
  });

  it('never turns a fact it does not know into a 0', () => {
    const answer = read({ rounds: [{ meta: meta(1), roles: [role(1, 'builder', 'f-b', 5)] }] });
    const seat = answer.rounds[0]?.seats[0];
    expect(seat).toMatchObject({
      model: null,
      tokens: null,
      usdMicros: null,
      context: null,
      partial: false,
      to: null,
      waiting: null,
    });
  });

  it('carries what is known: model, what it waits for, tokens, money and the fullest context', () => {
    const answer = read({
      rounds: [{ meta: meta(1), roles: [role(1, 'builder', 'f-b', 5, 9)] }],
      known: () => ({
        model: 'made-up-model',
        waiting: 'a free place',
        spend: {
          tokens: { input: 900, cached: 800, output: 50 },
          usdMicros: 1_250_000,
          context: { tokens: 70_000, window: 200_000 },
          partial: true,
        },
      }),
    });
    expect(answer.rounds[0]?.seats[0]).toMatchObject({
      model: 'made-up-model',
      waiting: 'a free place',
      from: 5,
      to: 9,
      tokens: { input: 900, cached: 800, output: 50 },
      usdMicros: 1_250_000,
      context: { tokens: 70_000, window: 200_000 },
      partial: true,
    });
  });

  it('says what each round decided, from this run only', () => {
    const book: Book = {
      tries: [
        { generation: 2, round: 1, at: 1, base: SHA, sha: SHA, sentBack: 2 },
        { generation: 1, round: 1, at: 1, base: SHA, sha: SHA, sentBack: 9 },
      ],
      weighings: [
        {
          generation: 2,
          round: 1,
          at: 2,
          by: 'f-d',
          weighing: {
            sha: SHA,
            places: [
              { place: 'need', finding: 'fnd-1', why: 'a guest sees it', mustHold: 'refused' },
              { place: 'note', finding: 'fnd-2', why: 'rare', line: 'rename the helper' },
              { place: 'merged', finding: 'fnd-3', into: 'fnd-1' },
            ],
            earlier: [],
            keep: [],
          },
        },
      ],
      checkpoints: [{ generation: 2, round: 1, at: 3, by: 'f-c', answer: { answer: 'go-on', why: 'close' } }],
      redesigns: [{ generation: 2, round: 1, at: 4, by: 'f-x', answer: { answer: 'keep', why: 'sound' } }],
      repairs: [],
    };
    const answer = read({ book, rounds: [{ meta: meta(1), roles: [] }] });
    expect(answer.rounds[0]?.decided).toEqual([
      'The builder was sent back 2 times for red checks.',
      'Weighed: 1 must be fixed, 1 small note, 1 merged.',
      'Worth going on: go on. close',
      'Approach: kept. sound',
    ]);
    expect(answer.notes).toEqual(['rename the helper']);
  });

  it('lists the small notes of the LAST weighing only', () => {
    const weigh = (round: number, line: string) => ({
      generation: 2,
      round,
      at: round,
      by: null,
      weighing: {
        sha: SHA,
        places: [{ place: 'note' as const, finding: 'fnd-1', why: 'x', line }],
        earlier: [],
        keep: [],
      },
    });
    const book: Book = { ...EMPTY_BOOK, weighings: [weigh(1, 'old one'), weigh(2, 'new one')] };
    expect(read({ book }).notes).toEqual(['new one']);
  });
});
