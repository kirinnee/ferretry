import { describe, expect, it } from 'bun:test';
import { type Book, DEFAULT_REBUILD, EMPTY_BOOK, type RoundRunRow } from '../../contract/index.ts';
import { resultsWiring } from '../../daemon/lib/rebuild/pass-results-wiring.ts';
import type { ResultRecordOut } from '../../daemon/lib/rebuild/results.ts';

const SHA = 'c'.repeat(40);
/** The short plan a tiny task writes for itself. */
const PLAN = `# Tiny make spec

## Goal

Add the switch.

## Done when

- G1: the switch is there

## Built check

- run: bun test (proves G1)
`;
const run = {
  task: 'F1',
  project: 'unfiled',
  lead: 'lead-1',
  state: 'passed',
  config: { folder: '/w', runtimes: { builder: 'b', reviewers: ['r'] } },
  generation: 1,
} as unknown as RoundRunRow;
const book: Book = {
  ...EMPTY_BOOK,
  tries: [{ generation: 1, round: 1, at: 4_000, base: 'a'.repeat(40), sha: SHA, sentBack: 0 }],
  weighings: [
    {
      generation: 1,
      round: 1,
      at: 4_500,
      by: 'f',
      weighing: {
        sha: SHA,
        places: [{ place: 'note', finding: 'fnd-1', why: 'x', line: 'one unused import' }],
        earlier: [],
        keep: [],
      },
    },
  ],
};

const rig = (work: unknown, isBookLocked = false) => {
  const jobs: { id: string }[] = [];
  const kicked: string[] = [];
  const warned: string[] = [];
  const wiring = resultsWiring({
    kernel: {
      jobs: { add: (job: { id: string }) => void jobs.push(job), kick: (id: string) => void kicked.push(id) },
    } as never,
    board: () => (work === undefined ? undefined : ({ work } as never)),
    parts: {
      runs: { get: async () => run },
      board: {
        facts: async () => ({
          task: 'F1',
          title: 'Add the switch',
          project: 'unfiled',
          size: 'tiny',
          specMarkdown: PLAN,
          specDigest: 'd1',
          specApproved: true,
        }),
      },
    } as never,
    books: {
      read: async () => book,
      beginRepair: async (_task: string, row: unknown) =>
        isBookLocked ? await Promise.reject(new Error('the book is locked')) : row,
      changeRepair: async () => undefined,
    } as never,
    seats: { finishedSince: async () => [], tellAfter: async () => undefined } as never,
    tries: {} as never,
    ferrets: {} as never,
    commands: {} as never,
    nowMs: () => 9_000,
    settings: () => DEFAULT_REBUILD,
    warn: what => void warned.push(what),
  });
  return { wiring, jobs, kicked, warned };
};

describe('the result wiring of the rebuild loop', () => {
  it('hands the Board the pass with its own time, plain words, the checks and the notes', async () => {
    const handed: { task: string; record: ResultRecordOut }[] = [];
    const { wiring } = rig({
      loopResult: async (task: string, record: ResultRecordOut) => {
        handed.push({ task, record });
        return { ok: true };
      },
    });
    await wiring.results.passed(run, SHA);
    expect(handed).toEqual([
      {
        task: 'F1',
        record: {
          at: 4_500,
          words: 'The loop passed it after one round, and other ferrets reviewed it.',
          checks: ['bun test'],
          notes: ['one unused import'],
        },
      },
    ]);
  });

  it('does nothing, quietly, on a Board that has no such call, or none at all', async () => {
    const bare = rig({});
    await bare.wiring.results.passed(run, SHA);
    const off = rig(undefined);
    await off.wiring.results.passed(run, SHA);
    expect(bare.warned.concat(off.warned)).toEqual([]);
  });

  it('says so when the Board refuses, and throws when the Board is not ready, so the pass is told again', async () => {
    const refusing = rig({ loopResult: async () => ({ ok: false, error: 'not the owner’s task' }) });
    await refusing.wiring.results.passed(run, SHA);
    expect(refusing.warned).toHaveLength(1);
    const notReady = rig({
      loopResult: async () => {
        throw new Error('the result item is not ready yet');
      },
    });
    await expect(notReady.wiring.results.passed(run, SHA)).rejects.toThrow('not ready');
  });

  it('registers one small job that finishes repairs, answers an old press in words, and throws only for one that was not written down', async () => {
    const { wiring, jobs, kicked } = rig({});
    expect(jobs.map(job => job.id)).toEqual(['loops-repair-results']);
    expect(await wiring.repair.repair('F1', 1)).toMatchObject({
      kind: 'nothing',
      why: 'a newer result has replaced this one',
    });
    // Written down: an answer at once, whatever else is broken here, and the job is asked to go on with it.
    expect(await wiring.repair.repair('F1', 4_500)).toMatchObject({ kind: 'waits' });
    expect(kicked).toEqual(['loops-repair-results']);
    await expect(rig({}, true).wiring.repair.repair('F1', 4_500)).rejects.toThrow('the book is locked');
  });
});
