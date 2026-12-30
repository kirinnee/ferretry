import { systemClock } from '@ferretry/kernel/host';
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { Glob } from 'bun';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deadlineIn } from '@ferretry/std';
import { callProblems, describeCalls } from '@ferretry/std/testing/gaps';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { vaultLikeRedaction } from '../../../../../core/asks/tests/support/daemon/vault-like-scope.ts';
import { WorkSearchQuerySchema } from '../../../../conversation/contract/index.ts';
import { asksSource } from '../../../../conversation/daemon/search/adapters/asks-source.ts';
import { WorkSearchService } from '../../../../conversation/daemon/search/lib/service.ts';
import { FakeRedaction } from '../../../../conversation/tests/support/work.ts';
import { INSERT_TASK_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
import { TaskSearch } from '../../../daemon/adapters/store/task-search.ts';
import { BoardWorkSource } from '../../../daemon/adapters/work-source.ts';
import { boardDbRig, type BoardDbRig } from '../../support/board-db-rig.ts';
import { boardTask } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

/**
 * THE COMBINED SEARCH BENCH (Work wiring E22): the WHOLE query a person asks. 5,000 tasks in the REAL `board.sqlite` and 2,000
 * agenda items in the REAL `asks.sqlite`, each on its REAL worker thread, searched through the production sources
 * (`BoardWorkSource`, `asksSource`, `AskSearch`) and the REAL `WorkSearchService`: candidates read, masked, hydrated into
 * answers, judged again on masked text and ranked in one order.
 * The gate is the shared verdict on timed calls (`@ferretry/std/testing/gaps`): a p90 within 50 ms and no call at 10x it,
 * for EACH kind of query by itself (a kind that is slow every time must not hide among the others), and no answer is `partial`:
 * a search gives up at 400 ms, so its time alone would never show a stall, over a MIX that includes a deep legal page (`offset=250&limit=50`), a topic filter, an exact id and a query that matches every item.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/plugins/board/tests/perf/work/work-search.perf.test.ts
 */
const TASKS = 5_000;
const AGENDAS = 2_000;
const BUDGET_MS = 50;
/** A loaded runner reports what it measured: bun's own 5 s per-test default would end a test before its 230 timed queries do. */
setDefaultTimeout(120_000);
/** 15 timed calls for each of the 14 kinds of the mix: the shared verdict asks for 11. */
const CALLS = 210;
const WARMUP = 30;
const WORDS = Array.from({ length: 400 }, (_, n) => `word${n}`);
const KINDS = ['B', 'F', 'I', 'C'] as const;
const NOW_MS = Date.parse('2030-01-01T00:00:00.000Z');
/** A ferret id as the daemon's schema allows one to be long: a 36-character UUID, so the bench models the widest ordinary id. */
const ferretId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let home = '';
let board: BoardDbRig;
let asks: AsksRig;
let service: WorkSearchService;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-work-search-'));
  board = await boardDbRig(home, { realTime: true });
  const opened = await board.db.read('SELECT count(*) AS n FROM tasks');
  if (!opened.ok) throw new Error('the board file did not open');
  let path = '';
  for await (const found of new Glob('**/board.sqlite').scan({ cwd: home, absolute: true })) path = found;
  await board.dispose();
  const db = new Database(path);
  db.run('PRAGMA busy_timeout = 30000');
  db.transaction(() => {
    for (let n = 1; n <= TASKS; n += 1) {
      const pick = (offset: number): string => WORDS[(n * 7 + offset * 13) % WORDS.length] as string;
      const id = `${KINDS[n % 4] as string}${n}` as never;
      const fields = {
        id,
        title: `Task ${pick(0)} ${pick(1)} number${n}`,
        summary: `summary ${pick(2)}`,
        brief: `the brief ${pick(3)} ${pick(4)} and more words to make a real body `.repeat(8),
      };
      // One in twenty is a top task of the topic `lead/A5`, the rest stand alone.
      const task =
        n % 20 === 0 ? workTask({ stage: 'spec', topic: { ferret: 'lead', id: 'A5' } }, fields) : boardTask(fields);
      db.run(INSERT_TASK_SQL, cardParams(cardRow(task, () => true)) as never);
    }
  })();
  db.close();
  board = await boardDbRig(home, { realTime: true });

  asks = await asksRig({
    secrets: ['sk-live-0123456789abcdef'],
    reach: {
      // The seeding service owns the ONLY Asks indexer, with the same vault and audience as the measured searches.
      mayTouch: async (caller: string, target: string) => caller === target || caller === 'lead',
      startedByWarden: async () => false,
    },
  });
  for (let n = 1; n <= AGENDAS; n += 1) {
    const pick = (offset: number): string => WORDS[(n * 7 + offset * 13) % WORDS.length] as string;
    // The NORMAL case: agenda items are raised by ferrets, so every ask stands on SOME ferret's board (200 ferrets, ten asks each) and
    // the machine-ask pruning of a ferret's search removes nothing. Only what the caller may read can be left out.
    const ferret = ferretId(n % 200);
    await asks
      .service()
      .view(ferret)
      .raise(
        {
          kind: 'yesno',
          title: `Agenda ${pick(0)} ${pick(1)} number${n}`,
          why: `why ${pick(2)} ${pick(3)} ${pick(4)} and some more words to make it a real body`.repeat(5),
          raisedBy: 'agent',
          from: ferret,
          tabs: [
            { name: 'Plan', body: `the plan ${pick(5)} ${pick(6)} `.repeat(40) },
            { name: 'Notes', body: `notes ${pick(7)} `.repeat(40) },
          ],
        },
        { requestId: `perf-${n}` },
      );
  }
  const taskSearch = new TaskSearch(board.db, { clock: systemClock(), mask: vaultLikeRedaction(asks.secrets).saved });
  // Both indexes are made before a search is timed: a search never runs or waits for the job.
  taskSearch.kick();
  await Promise.all([asks.service().settled(), taskSearch.settled()]);
  // Setup is part of the gate: timing a building index would measure an empty response and hide fixture races.
  const askPort = asks.service().view('plugin-a');
  if (askPort.search === undefined) throw new Error('the seeding service has no search');
  const ready = await Promise.all([
    askPort.search({ q: 'numb', limit: 1 }),
    taskSearch.find({ q: 'numb', state: 'all', limit: 1, deadline: deadlineIn(1_000) }),
  ]);
  for (const answer of ready) {
    expect(answer).not.toHaveProperty('building');
    expect(answer.partial).toBe(false);
  }
  expect(
    (await asks.store().rows<{ n: number }>({ sql: 'SELECT count(*) AS n FROM asks_fts_dirty LIMIT 1', params: [] }))[0]
      ?.n,
  ).toBe(0);
  const boardDirty = await board.db.page<{ n: number }>('SELECT count(*) AS n FROM tasks_fts_dirty LIMIT 1', []);
  expect(boardDirty.ok && boardDirty.value[0]?.n).toBe(0);
  const redaction = new FakeRedaction();
  redaction.values = asks.secrets;
  service = new WorkSearchService({
    sources: [
      asksSource(askPort),
      new BoardWorkSource(
        { snapshot: async () => ({ cards: [] }) },
        {
          find: async request => await taskSearch.find(request),
          excerpts: async (ids, q, deadline) => await taskSearch.excerpts(ids, q, deadline),
        },
      ),
    ],
    redaction,
    now: () => NOW_MS,
    warn: () => undefined,
  });
}, 600_000);
afterAll(async () => {
  await board.dispose();
  await asks.dispose();
});

const ask = (q: string, rest: Record<string, unknown> = {}) => WorkSearchQuerySchema.parse({ q, ...rest });

describe('the whole search at 5,000 tasks and 2,000 agenda items', () => {
  test('answers a mix of words, prefixes, filters, an exact id, a topic and a deep legal page at p90 <= 50 ms', async () => {
    const queries = [
      ask('word12'),
      ask('word12 word33'),
      ask('numb'),
      ask('brief word5', { state: 'open' }),
      ask('summary', { all: true }),
      ask('numb', { offset: 250, limit: 50 }),
      ask('word7', { topic: 'lead/A5' }),
      ask('F1000'),
      ask('notes', { kind: 'ask', all: false }),
    ];
    // A ferret asking: only the asks on its own board read, so most matches of a common word are judged on their boards and left out.
    const asFerret = [
      { query: ask('numb'), ferret: ferretId(4) },
      { query: ask('why'), ferret: ferretId(4) },
      { query: ask('numb', { kind: 'ask' }), ferret: ferretId(4) },
      { query: ask('word12 word33'), ferret: ferretId(8) },
      { query: ask('numb', { kind: 'ask' }), ferret: 'lead' },
    ];
    const mix = [...queries.map(query => ({ query, ferret: undefined as string | undefined })), ...asFerret];
    const samples = mix.map((): number[] => []);
    let partial = 0;
    for (let n = 0; n < WARMUP + CALLS; n += 1) {
      const started = performance.now();
      const probe = mix[n % mix.length] as (typeof mix)[number];
      const answer = await service.search(
        probe.query as never,
        probe.ferret === undefined ? {} : { ferret: probe.ferret },
      );
      if (n >= WARMUP) samples[n % mix.length]?.push(performance.now() - started);
      if (answer.partial === true) partial += 1;
    }
    const name = (at: number): string => `${mix[at]?.ferret ?? 'owner'} ${JSON.stringify(mix[at]?.query)}`;
    for (const [at, kind] of samples.entries())
      console.log(
        `GATE combined search p90, ${name(at)}: ${describeCalls(kind, BUDGET_MS)} (budget ${String(BUDGET_MS)} ms)`,
      );
    expect(samples.flatMap((kind, at) => callProblems(kind, BUDGET_MS).map(why => `${name(at)}: ${why}`))).toEqual([]);
    expect(partial).toBe(0);
  });

  for (const [label, ferret] of [
    ['owner', undefined],
    ['ferret', ferretId(4)],
    ['lead of all 200 boards', 'lead'],
    ['stranger', 'nobody'],
  ] as const)
    test(`${label} on an agenda where every ask stands on a ferret board (p90 <= 50 ms)`, async () => {
      // The common word matches every agenda item: the owner reads 300 of them, a ferret reads the ten on its own board (and
      // judges the other 1,990 on their board columns, never reading their text).
      const samples: number[] = [];
      let partial = 0;
      for (let n = 0; n < WARMUP + CALLS; n += 1) {
        const started = performance.now();
        const answer = await service.search(
          ask('numb', { kind: 'ask' }) as never,
          ferret === undefined ? {} : { ferret },
        );
        if (n >= WARMUP) samples.push(performance.now() - started);
        if (answer.partial === true) partial += 1;
        if (n === 0)
          expect(answer.hits.length).toBe(
            ferret === ferretId(4) ? 10 : ferret === undefined || ferret === 'lead' ? 20 : 0,
          );
      }
      console.log(
        `GATE ${label} agenda search p90: ${describeCalls(samples, BUDGET_MS)} (budget ${String(BUDGET_MS)} ms)`,
      );
      expect(callProblems(samples, BUDGET_MS)).toEqual([]);
      expect(partial).toBe(0);
    });

  test('the deep legal page is a full page, and the topic filter finds only the topic’s tasks', async () => {
    const deep = await service.search(ask('numb', { offset: 250, limit: 50 }));
    expect(deep.hits).toHaveLength(50);
    const topic = await service.search(ask('number', { topic: 'lead/A5', limit: 50 }));
    expect(topic.hits.length).toBeGreaterThan(0);
    expect(topic.hits.every(hit => hit.kind === 'card' && Number(hit.id.slice(1)) % 20 === 0)).toBe(true);
  });
});
