import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AskSearch } from '../../../../../core/asks/daemon/find/search.ts';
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
 * answers, judged again on masked text and ranked in one order. The gate is a p99 of 50 ms per query over a MIX that includes a
 * deep legal page (`offset=250&limit=50`), a topic filter, an exact id and a query that matches every item.
 *
 *   nice -n 10 bun test --config=bunfig.perf.toml --timeout 600000 packages/plugins/board/tests/perf/work/work-search.perf.test.ts
 */
const TASKS = 5_000;
const AGENDAS = 2_000;
const P99_MS = 50;
const CALLS = 200;
const WARMUP = 30;
const WORDS = Array.from({ length: 400 }, (_, n) => `word${n}`);
const KINDS = ['B', 'F', 'I', 'C'] as const;
const NOW_MS = Date.parse('2030-01-01T00:00:00.000Z');

let home = '';
let board: BoardDbRig;
let asks: AsksRig;
let service: WorkSearchService;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-work-search-'));
  board = await boardDbRig(home);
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
      db.run(INSERT_TASK_SQL, cardParams(cardRow(task, n % 3 === 0 ? 'closed' : 'active', () => true)) as never);
    }
  })();
  db.close();
  board = await boardDbRig(home);

  asks = await asksRig();
  const api = asks.service().view('plugin-a');
  for (let n = 1; n <= AGENDAS; n += 1) {
    const pick = (offset: number): string => WORDS[(n * 7 + offset * 13) % WORDS.length] as string;
    // One in four stands on a ferret's board (sixty ferrets, a few dozen asks each), so a ferret's search has asks to judge.
    const ferret = n % 4 === 0 ? `f${Math.floor(n / 4) % 60}` : undefined;
    await (ferret === undefined ? api : asks.service().view(ferret)).raise(
      {
        kind: 'yesno',
        title: `Agenda ${pick(0)} ${pick(1)} number${n}`,
        why: `why ${pick(2)} ${pick(3)} ${pick(4)} and some more words to make it a real body`.repeat(5),
        ...(ferret === undefined ? { raisedBy: 'daemon' } : { raisedBy: 'agent', from: ferret }),
        tabs: [
          { name: 'Plan', body: `the plan ${pick(5)} ${pick(6)} `.repeat(40) },
          { name: 'Notes', body: `notes ${pick(7)} `.repeat(40) },
        ],
      },
      { requestId: `perf-${n}` },
    );
  }
  const askSearch = new AskSearch({
    store: asks.store(),
    clock: { now: () => '2030-01-01T00:00:00.000Z' },
    redaction: vaultLikeRedaction(['sk-live-0123456789abcdef']),
    reach: {
      mayTouch: async (caller: string, target: string) => caller === target,
      startedByWarden: async () => false,
    },
  });
  const taskSearch = new TaskSearch(board.db);
  const redaction = new FakeRedaction();
  redaction.values = ['sk-live-0123456789abcdef'];
  service = new WorkSearchService({
    sources: [
      asksSource({
        ...asks.service().view('plugin-a'),
        search: (q: never, o?: never) => askSearch.search(q, o),
      } as never),
      new BoardWorkSource(
        { snapshot: async () => ({ cards: [], laneSets: new Map() }) },
        {
          find: async request => await taskSearch.find(request),
          laneSets: async () => new Map(),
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

const p99Of = (samples: readonly number[]): number =>
  [...samples].sort((a, b) => a - b)[Math.min(samples.length - 1, Math.floor(samples.length * 0.99))] as number;
const ask = (q: string, rest: Record<string, unknown> = {}) => WorkSearchQuerySchema.parse({ q, ...rest });

describe('the whole search at 5,000 tasks and 2,000 agenda items', () => {
  test('answers a mix of words, prefixes, filters, an exact id, a topic and a deep legal page at p99 <= 50 ms', async () => {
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
    // A ferret asking: only the asks on its own board read, so most candidates of a common word are judged and left out.
    const asFerret = [
      { query: ask('numb'), ferret: 'f4' },
      { query: ask('word12 word33'), ferret: 'f8' },
    ];
    const mix = [...queries.map(query => ({ query, ferret: undefined as string | undefined })), ...asFerret];
    const samples: number[] = [];
    for (let n = 0; n < WARMUP + CALLS; n += 1) {
      const started = performance.now();
      const probe = mix[n % mix.length] as (typeof mix)[number];
      await service.search(probe.query as never, probe.ferret === undefined ? {} : { ferret: probe.ferret });
      if (n >= WARMUP) samples.push(performance.now() - started);
    }
    const p99 = p99Of(samples);
    console.log(`GATE combined search p99: ${p99.toFixed(2)} ms (limit ${String(P99_MS)})`);
    expect(p99).toBeLessThanOrEqual(P99_MS);
  });

  test('the deep legal page is a full page, and the topic filter finds only the topic’s tasks', async () => {
    const deep = await service.search(ask('numb', { offset: 250, limit: 50 }));
    expect(deep.hits).toHaveLength(50);
    const topic = await service.search(ask('number', { topic: 'lead/A5', limit: 50 }));
    expect(topic.hits.length).toBeGreaterThan(0);
    expect(topic.hits.every(hit => hit.kind === 'card' && Number(hit.id.slice(1)) % 20 === 0)).toBe(true);
  });
});
