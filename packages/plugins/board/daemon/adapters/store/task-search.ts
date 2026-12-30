/**
 * Searching the board's tasks (Work wiring E22): indexed reads of `tasks_fts` on the board's database worker.
 *
 * - **The index holds MASKED text** (masked under the DURABLE saved values: the vault's saved secrets and the Accounts logins; a typed value is masked in the answer, not here). A task's text enters `tasks_fts` only after the vault masked the whole of each field, written by
 *   a background JOB (below). A search therefore judges nothing: the hits, their count and their excerpts come from masked indexed
 *   text, so a search is no way to ask the vault a secret one character at a time.
 * - **Indexed.** Every query names the FTS table (`MATCH`) and so costs the tasks that match, never the tasks there are. A
 *   topic filter seeks the topic's key with an equality on `tasks_topic` and walks the tree under it by `tasks_parent`.
 * - **One ranking.** The window is the best {@link MAX_TASK_CANDIDATES} by BM25, then the newest id (ids only grow):
 *   the same set and the same order for every page of a search.
 * - **Bounded.** Every read carries ONE deadline the whole search shares. A read that answers late or finds the worker busy keeps
 *   what the earlier reads gave and says `partial`, never an error and never a wait. A statement already inside SQLite cannot be
 *   stopped (the worker's declared gap), which is why the window, not the clock, is what keeps one query small.
 * - **The job** ({@link TaskSearch.kick}) keeps the index current in short batches bounded by WORK (`indexBatchOf`), one transaction each,
 *   the worker given back between them. No search or read ever runs it or waits for it. A trigger only marks a task as changed; the
 *   job masks and writes it. When the vault's saved secrets move (their durable `version`), the job marks every task stale; until none is
 *   left a search answers empty, `partial` and `building` (its other store's hits kept), and the first search starts the job.
 * - **A candidate finder.** Rows carry only the columns the answer needs; the page's excerpts are read from the masked index
 *   ({@link TaskSearch.excerpts}) once the service has chosen the page.
 */
import {
  ALIKE_ASK_CHARS,
  aboutOf,
  type Deadline,
  excerptSql,
  ftsMatch,
  indexBatchOf,
  maskForIndex,
  milliseconds,
  readBudgetMs,
  readSliced,
  savedVersionOf,
  searchTerms,
} from '@ferretry/std';
import type { IndexMask } from '@ferretry/std';
import type { Clock } from '@ferretry/kernel/contract';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import { TOPIC_ASK_SQL } from './board-db-schema.ts';
import type { BoardDb } from './lazy-db.ts';
import {
  type IndexStatement,
  type TaskMasked,
  type TaskRaw,
  TASK_INDEX_VERSION,
  dirtyPage,
  RESEED_PAGE,
  reseedChunk,
  versionStatement,
  taskIndexStatements,
  TASK_TEXTS,
  taskRawRows,
} from './task-search-schema.ts';
import { BoardUnavailableError } from '../../lib/board/index.ts';

/** The most candidates one search judges, whatever the page. */
export const MAX_TASK_CANDIDATES = 300;
/** The tasks of one topic the filter walks at most. */
const TOPIC_TREE_CAP = 5000;
/** The candidates one read takes at first: a read that comes back too large for the worker's page is halved until it fits. */
const READ_AT_FIRST = 50;

export interface TaskSearchRequest {
  readonly q: string;
  readonly state: 'open' | 'closed' | 'all';
  /** Closed work last touched before this instant is left out of the window. */
  readonly closedSince?: string;
  /** The other side of the window: ONLY closed work last touched before `closedSince`. */
  readonly olderOnly?: boolean;
  /** An exact task id: found whatever its age, the window never applies. */
  readonly named?: string;
  readonly project?: string;
  /** An agenda item by its qualified key (`lead/A12`) or its bare id (`A12`, whatever ferret's key a task names it under): its top tasks and every task under them. */
  readonly topic?: string;
  /** Candidates wanted, best first. */
  readonly limit: number;
  readonly deadline: Deadline;
}

/** A task as the search reads it: the columns the answer needs. Its text is never here: the index's excerpts are read for the page. */
export interface TaskCandidate {
  readonly id: string;
  readonly project: string;
  readonly lane: string;
  readonly category: string | null;
  readonly dropped: 0 | 1;
  readonly owner: string;
  readonly title: string;
  readonly summary: string;
  readonly updated_at: string;
}

/** The excerpts of one task, cut from the MASKED index: what a hit shows of the fields that matched. */
export interface TaskExcerpts {
  readonly id: string;
  readonly ftitle: string;
  readonly fsummary: string;
  readonly fbody: string;
  readonly fnotes: string;
}

/** A candidate with how the index ranked it. */
export interface TaskHit extends TaskCandidate {
  /** The index's own rank, higher is better (BM25 of the words, title above summary above body above notes). 0 for a task an exact id named. */
  readonly relevance: number;
  /** The task is the one an exact id named: it ranks above any text. */
  readonly named?: true;
}

export interface TaskHits {
  /** The best matches first. */
  readonly rows: readonly TaskHit[];
  /** More tasks match than the window holds. */
  readonly more: boolean;
  /** A read ran out of the search's time, or found the worker busy: `rows` is what was read before. */
  readonly partial: boolean;
  /** The index is still being filled (it was never built for the tasks already there): `rows` is empty, and a later search answers. */
  readonly building?: true;
}

const NONE: TaskHits = { rows: [], more: false, partial: false };

interface Statement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** The statements of a search: the window of best candidates, and the one task a query names by id (no window). Every one names `tasks_fts`'s `MATCH`. */
export const taskSearchPlans = (request: TaskSearchRequest, match: string): { page: Statement; named?: Statement } => {
  const where = ['tasks_fts MATCH ?'];
  const params: unknown[] = [match];
  if (request.state === 'open') where.push('open = 1');
  else if (request.state === 'closed') where.push('open = 0');
  if (request.project !== undefined) {
    where.push('project = ?');
    params.push(request.project);
  }
  // A qualified key seeks `tasks_topic` by equality; a bare id seeks `tasks_topic_ask` (the ask id alone, whichever ferret's key the
  // task names the topic under), the same lookup the topic's running count uses.
  const seed =
    request.topic?.includes('/') === false
      ? `INDEXED BY tasks_topic_ask WHERE ${TOPIC_ASK_SQL} = ? AND topic IS NOT NULL`
      : 'WHERE topic = ?';
  const cte =
    request.topic === undefined
      ? ''
      : `WITH RECURSIVE tree(id) AS (
      SELECT id FROM tasks ${seed}
      UNION SELECT c.id FROM tasks c JOIN tree ON c.parent = tree.id LIMIT ${TOPIC_TREE_CAP}) `;
  const lead = request.topic === undefined ? [] : [request.topic];
  if (request.topic !== undefined) where.push('task_id IN (SELECT id FROM tree)');
  const fixed = [...lead, ...params];
  const window: string[] = [];
  if (request.closedSince !== undefined) {
    window.push(request.olderOnly === true ? '(open = 0 AND updated < ?)' : '(open = 1 OR updated >= ?)');
    params.push(request.closedSince);
  }
  const from = (conditions: readonly string[]): string => `FROM tasks_fts WHERE ${conditions.join(' AND ')}`;
  return {
    page: {
      sql: `${cte}SELECT task_id AS id, bm25(tasks_fts, 20, 10, 6, 3, 1.5, 0, 0, 0, 0, 0) AS rank ${from([...where, ...window])} ORDER BY rank, rowid DESC LIMIT ?`,
      params: [...lead, ...params, request.limit + 1],
    },
    ...(request.named === undefined
      ? {}
      : {
          // The window never applies to an id: it names one task, whatever its age.
          named: {
            sql: `${cte}SELECT task_id AS id, 0 AS rank ${from([...where, 'rowid = (SELECT n.id FROM tasks_fts_ids n WHERE n.task_id = ?)'])} LIMIT 1`,
            params: [...fixed, request.named],
          },
        }),
  };
};

/** The most tasks one look for a like one judges, best first. */
const MAX_ALIKE_CANDIDATES = 50;
/** The most words of a new task the index is asked for. */
const MAX_ALIKE_TERMS = 12;

export interface TaskAlikeRequest {
  readonly title: string;
  readonly project: string;
  readonly deadline: Deadline;
}

/** An open task that shares a word with a new one, its texts as the index holds them (masked). */
export interface TaskAlike {
  readonly id: string;
  readonly title: string;
  readonly ask: string;
  readonly owner: string;
  readonly assignee: string | null;
}

/**
 * The open tasks of a project that have a word of a new one's TITLE, best first ({@link aboutOf}: "fences" asks `"fenc"*` and finds "fence" and "fencing"). A task with none of them
 * never looks alike (`alikeTo`: each title gives its share), so the words of the ask are not asked for. `undefined` when it is about nothing. The rank
 * is made of the matches alone; the texts are read for the best {@link MAX_ALIKE_CANDIDATES} only. A part of a task is not looked at.
 */
export const taskAlikePlan = (request: Omit<TaskAlikeRequest, 'deadline'>): Statement | undefined => {
  // "berry" is "berries" too: the index begins at the part both have.
  const terms = aboutOf(request.title)
    .slice(0, MAX_ALIKE_TERMS)
    .map(stem => `"${stem.replace(/(?<=..)y$/u, '')}"*`);
  if (terms.length === 0) return undefined;
  return {
    sql: `SELECT t.id AS id, f.title AS title, substr(f.body, 1, ${ALIKE_ASK_CHARS}) AS ask, t.owner AS owner, t.assignee AS assignee
  FROM (SELECT rowid AS num, bm25(tasks_fts, 0, 10, 0, 3, 0, 0, 0, 0, 0, 0) AS rank FROM tasks_fts
    WHERE tasks_fts MATCH ? AND open = 1 AND project = ? ORDER BY rank, rowid DESC LIMIT ${String(MAX_ALIKE_CANDIDATES)}) best
  CROSS JOIN tasks_fts f ON f.rowid = best.num
  CROSS JOIN tasks t ON t.id = f.task_id
  WHERE t.parent IS NULL AND t.archived_at IS NULL ORDER BY best.rank LIMIT ${String(MAX_ALIKE_CANDIDATES)}`,
    params: [`{title body}: (${terms.join(' OR ')})`, request.project],
  };
};

/** The task rows of these ids (by primary key): no text, no history, no event windows. */
const candidatesOf = (ids: readonly string[]): Statement => ({
  sql: `SELECT id, project, lane, category, dropped, owner, title, summary, updated_at
  FROM tasks WHERE id IN (${ids.map(() => '?').join(', ')}) LIMIT ${ids.length}`,
  params: ids,
});

/** The columns of `tasks_fts`, in order: ident 0, title 1, summary 2, body 3, notes 4. */
const TITLE_COLUMN = 1;
const SUMMARY_COLUMN = 2;
const BODY_COLUMN = 3;
const NOTES_COLUMN = 4;

/** The excerpts of these task ids, cut from the masked index by SQLite around the words (the statement MATCHes, so `snippet` reads the index row). */
const excerptsOf = (ids: readonly string[], match: string): Statement => ({
  sql: `SELECT task_id AS id, ${excerptSql('tasks_fts', TITLE_COLUMN)} AS ftitle, ${excerptSql('tasks_fts', SUMMARY_COLUMN)} AS fsummary, ${excerptSql('tasks_fts', BODY_COLUMN)} AS fbody, ${excerptSql('tasks_fts', NOTES_COLUMN)} AS fnotes
  FROM tasks_fts WHERE tasks_fts MATCH ? AND rowid IN (SELECT n.id FROM tasks_fts_ids n WHERE n.task_id IN (SELECT value FROM json_each(?))) LIMIT ${ids.length}`,
  params: [match, JSON.stringify(ids)],
});

/** One match of the window: the task id and the index's BM25 rank (lower is better). */
interface Ranked {
  readonly id: string;
  readonly rank: number;
}

type Read<T> = { readonly ok: true; readonly value: readonly T[] } | { readonly ok: false; readonly kind: string };

/** How long after a job failed it starts again by itself (a failing job is not restarted by every write or search). */
const RETRY_JOB_MS = 30_000;

export interface TaskSearchOptions {
  /** Said when the job fails (the job, not a search, is what failed). */
  readonly warn?: (message: string) => void;
  /** The kernel's clock: the retry delay of a failed job, and the turn of the event loop that gives the worker back between batches. */
  readonly clock: Pick<Clock, 'nowMs' | 'sleep'>;
  /** The vault's redaction over its SAVED secrets: the job masks the whole text of every field with it, and a search reads their durable version from it. */
  readonly mask: IndexMask;
}

/** What the index says of itself: the saved-secrets version it was made under, and what is behind it. */
interface IndexState {
  readonly fp: string | null;
  readonly stale: 0 | 1;
  readonly dirty: 0 | 1;
}

const INDEX_STATE: Statement = {
  sql: `SELECT (SELECT value FROM tasks_fts_state WHERE name = ?) AS fp,
       EXISTS (SELECT 1 FROM tasks_fts_dirty WHERE stale = 1) AS stale, EXISTS (SELECT 1 FROM tasks_fts_dirty) AS dirty LIMIT 1`,
  params: [TASK_INDEX_VERSION],
};

export class TaskSearch {
  /** The job in flight: one at a time, however many searches find the index behind. */
  #job: Promise<void> | undefined;
  /** True while a failed job waits for its one retry (the back-off): its end is a timer, and a kick only leaves a note. */
  #retry: AbortController | undefined;
  /** A kick that arrived while a job ran or backed off: the job that ends (or the retry) starts again, so no write is left unindexed. */
  #pending = false;
  #closed = false;

  constructor(
    private readonly db: Pick<BoardDb, 'page' | 'mutate'>,
    private readonly options: TaskSearchOptions,
  ) {}

  async find(request: TaskSearchRequest): Promise<TaskHits> {
    const match = ftsMatch(searchTerms(request.q));
    if (match === undefined) return NONE;
    // The index is trusted only when it was made under the saved secrets the vault holds NOW and no task is waiting to be masked again.
    const [state, version] = await Promise.all([
      this.#read<IndexState>(INDEX_STATE, request.deadline),
      this.#version(),
    ]);
    const at = state.ok ? state.value[0] : undefined;
    if (at === undefined) return { rows: [], more: false, partial: true };
    if (at.fp === null || at.stale === 1 || at.fp !== version) return this.#building();
    // A task written a moment ago is masked by the job, started now, and keeps its last masked text meanwhile.
    // While a job runs or backs off it cannot be trusted to have this task yet: the answer says `partial`, never a definitive miss.
    const behind = at.dirty === 1 && this.#behind();
    if (at.dirty === 1) this.kick();
    const plans = taskSearchPlans(request, match);
    const [page, named] = await Promise.all([
      this.#read<Ranked>(plans.page, request.deadline),
      plans.named === undefined
        ? Promise.resolve<Read<Ranked>>({ ok: true, value: [] })
        : this.#read<Ranked>(plans.named, request.deadline),
    ]);
    const late = !page.ok || !named.ok;
    const found = page.ok ? page.value : [];
    const more = found.length > request.limit;
    const namedIds = new Set((named.ok ? named.value : []).map(row => row.id));
    const ranked = new Map<string, Ranked>();
    for (const row of [...(named.ok ? named.value : []), ...found.slice(0, request.limit)])
      if (!ranked.has(row.id)) ranked.set(row.id, row);
    const read =
      ranked.size === 0
        ? { rows: new Map<string, TaskCandidate>(), late: false }
        : await this.#candidates([...ranked.keys()], request.deadline);
    // The saved secrets are named AFTER the reads: what the index matched was masked under the secrets it was made under, and is shown only
    // if those are still the saved secrets now. A secret saved while this search ran makes it `building`, never a hit. A vault that cannot
    // name them is handled by the service's deadline, which bounds this whole store call.
    const current = await this.#version();
    if (current !== at.fp) return this.#building();
    // The window's own order, the named task first: the same for every page.
    const rows = [...ranked.values()].flatMap(({ id, rank }): TaskHit[] => {
      const candidate = read.rows.get(id);
      return candidate === undefined
        ? []
        : [{ ...candidate, relevance: Math.max(0, -rank), ...(namedIds.has(id) ? { named: true as const } : {}) }];
    });
    return { rows, more: more && rows.length > 0, partial: late || read.late || behind };
  }

  /**
   * The excerpts of these tasks, cut from the MASKED index around the words, for the answer's page: at most the page's rows, so it
   * costs the page and nothing else. A read that is late or comes back too large leaves the task out (its hit then shows its title):
   * an excerpt is a convenience and never decides what is a hit.
   */
  async excerpts(ids: readonly string[], q: string, deadline: Deadline): Promise<ReadonlyMap<string, TaskExcerpts>> {
    const found = new Map<string, TaskExcerpts>();
    const match = ftsMatch(searchTerms(q));
    if (match === undefined || ids.length === 0) return found;
    const read = await this.#read<TaskExcerpts>(excerptsOf(ids, match), deadline);
    if (read.ok) for (const row of read.value) found.set(row.id, row);
    return found;
  }

  /**
   * The open tasks a new one may repeat. The same trust as {@link find}: an index made under other saved secrets, one still being filled
   * and a read that is late all answer none, for the new task is made then as if nobody had looked.
   */
  async alike(request: TaskAlikeRequest): Promise<readonly TaskAlike[]> {
    const plan = taskAlikePlan(request);
    if (plan === undefined) return [];
    const [state, version] = await Promise.all([
      this.#read<IndexState>(INDEX_STATE, request.deadline),
      this.#version(),
    ]);
    const at = state.ok ? state.value[0] : undefined;
    if (at === undefined || at.fp === null || at.stale === 1 || at.fp !== version) return [];
    const found = await this.#read<TaskAlike>(plan, request.deadline);
    return found.ok && (await this.#version()) === at.fp ? found.value : [];
  }

  /** What a search that cannot trust the index answers: nothing, partial, and why. The job is started. */
  #building(): TaskHits {
    this.kick();
    return { rows: [], more: false, partial: true, building: true };
  }

  /**
   * The durable version of the vault's saved secrets. The service bounds the whole store call; a vault that cannot name it
   * fails the search closed.
   */
  async #version(): Promise<string | undefined> {
    try {
      return await savedVersionOf(this.options.mask);
    } catch {
      // The index cannot prove its masks are current. Its job reports the unavailable source and retries; reads stay building.
      return undefined;
    }
  }

  /** Waits for the job in flight, if one is. For an orderly shutdown and for tests. */
  async settled(): Promise<void> {
    while (this.#job !== undefined) await this.#job;
  }

  /** Stops the retry timer and starts nothing more; the job in flight is waited for. For an orderly shutdown. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#retry?.abort();
    this.#retry = undefined;
    await this.settled();
  }

  #behind(): boolean {
    return this.#job !== undefined || this.#retry !== undefined;
  }

  /**
   * Starts the index job (never waited for). A kick that arrives while a job runs or during the back-off is NOT dropped: it is
   * remembered, and the job that ends starts again (a failed one is retried once, `RETRY_JOB_MS` later, by a timer of its own). A job
   * never rejects: a failure is said and retried by that timer. Called by a search that finds the index behind, by the board after every
   * write that landed (its change publication, a ferret's archive and a task's archive), and once when the plugin starts for the marks
   * a restart left.
   */
  kick(): void {
    if (this.#closed) return;
    if (this.#behind()) {
      this.#pending = true;
      return;
    }
    this.#start();
  }

  #start(): void {
    this.#pending = false;
    this.#job = this.#run()
      .then(
        () => true,
        (error: unknown) => {
          this.options.warn?.(
            `the task search index could not be kept current: ${error instanceof Error ? error.message : String(error)}`,
          );
          return false;
        },
      )
      .then(ok => {
        this.#job = undefined;
        if (this.#closed) return;
        if (!ok) this.#backOff();
        else if (this.#pending) this.#start();
      });
  }

  /** The one retry of a failed job: the clock's sleep, cancelled by `close`; nothing else starts the job during it. */
  #backOff(): void {
    const stop = new AbortController();
    this.#retry = stop;
    void this.options.clock.sleep(milliseconds(RETRY_JOB_MS), stop.signal).then(
      () => {
        if (this.#retry !== stop) return;
        this.#retry = undefined;
        this.#start();
      },
      () => undefined,
    );
  }

  /**
   * Marks every task stale for the values now known, one batch of ids per write (a short transaction, then the worker is given back), and
   * records the version LAST: a search says `building` for as long as it is the old one, and a crash starts the reseed again.
   */
  async #reseed(version: string): Promise<void> {
    let after = '';
    for (;;) {
      const page = await this.#rows<{ id: string }>(RESEED_PAGE, [after]);
      const first = page[0];
      const last = page[page.length - 1];
      if (first === undefined || last === undefined) break;
      await this.#write(`task-index-reseed:${crypto.randomUUID()}`, reseedChunk(first.id, last.id));
      after = last.id;
      await this.options.clock.sleep(milliseconds(0));
    }
    await this.#write(`task-index-reseed:${crypto.randomUUID()}`, [versionStatement(version)]);
  }

  /**
   * Until nothing is behind: take the next marked tasks (stale ones first) that fit ONE batch (`indexBatchOf`, bounded by the text
   * they index), read them UNMASKED, have the vault mask the WHOLE text of every field inside one read-scoped redaction, and write the
   * masked text in ONE short transaction; then give the worker back. When the vault's saved-secrets version is not the one the index was made
   * under, nothing is written: every task is marked stale instead and the batches start over. A read queued behind the job waits for
   * one bounded batch, never for the board, however long the briefs are.
   */
  async #run(): Promise<void> {
    for (;;) {
      const stored = (
        await this.#rows<{ value: string }>('SELECT value FROM tasks_fts_state WHERE name = ? LIMIT 1', [
          TASK_INDEX_VERSION,
        ])
      )[0]?.value;
      // The version is read BEFORE the masks open: a secret saved in between only makes the next pass see a newer version and start over.
      const version = await savedVersionOf(this.options.mask);
      if (version !== stored) {
        await this.#reseed(version);
        continue;
      }
      const page = await this.#rows<{ id: string; ver: number; weight: number }>(dirtyPage().sql, []);
      const taken = indexBatchOf(page);
      if (taken.length === 0) return;
      const raw = await this.#raw(taken.map(row => row.id));
      const done = new Map<string, TaskMasked>();
      await this.options.mask.read(async scope => {
        for (const row of raw.values())
          if (row.indexable === 1)
            done.set(row.id, {
              title: await maskForIndex(scope, row.title),
              summary: await maskForIndex(scope, row.summary),
              body: await maskForIndex(scope, row.body),
              notes: await maskForIndex(scope, row.notes),
            });
      });
      await this.#write(
        `task-index:${crypto.randomUUID()}`,
        taken.flatMap(({ id, ver }) =>
          taskIndexStatements(
            raw.get(id) ?? {
              id,
              title: '',
              summary: '',
              body: '',
              notes: '',
              project: '',
              topic: null,
              open: 0,
              updated: '',
              indexable: 0,
            },
            ver,
            done.get(id),
          ),
        ),
      );
      await this.options.clock.sleep(milliseconds(0));
    }
  }

  /**
   * The unmasked rows of these tasks, read in halves while one read comes back too large for the worker's page. A task that does not fit
   * a page ALONE (the contract's bounds allow it in a script of three-byte characters) is read in slices and put together here, so its
   * whole text is masked as a whole and is indexed: it is never skipped and never cut.
   */
  async #raw(ids: readonly string[]): Promise<ReadonlyMap<string, TaskRaw>> {
    const rows = new Map<string, TaskRaw>();
    const take = async (chunk: readonly string[]): Promise<void> => {
      const result = await this.db.page<TaskRaw>(taskRawRows(chunk.length, true), chunk);
      if (result.ok) {
        for (const row of result.value) rows.set(row.id, row);
      } else if (result.error.kind === 'too-large' && chunk.length > 1) {
        const half = Math.ceil(chunk.length / 2);
        await take(chunk.slice(0, half));
        await take(chunk.slice(half));
      } else if (result.error.kind === 'too-large') {
        const id = chunk[0] ?? '';
        const meta = (await this.#rows<TaskRaw>(taskRawRows(1, false), [id]))[0];
        if (meta === undefined) return;
        const read = async (sql: string, params: readonly unknown[]) =>
          await this.#rows<{ part: string | null }>(sql, params);
        const from = 'FROM tasks r WHERE r.id = ?';
        rows.set(id, {
          ...meta,
          title: await readSliced(read, TASK_TEXTS.title, from, [id]),
          summary: await readSliced(read, TASK_TEXTS.summary, from, [id]),
          body: await readSliced(read, TASK_TEXTS.body, from, [id]),
          notes: await readSliced(read, TASK_TEXTS.notes, from, [id]),
        });
      } else throw new Error(`the task search index could not read its tasks: ${result.error.kind}`);
    };
    await take(ids);
    return rows;
  }

  /** One transaction of the job; a failure ends the job. */
  async #write(key: string, statements: readonly IndexStatement[]): Promise<void> {
    const done = await this.db.mutate({
      request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
      statements,
    });
    if (!done.ok) throw new Error(`a batch of the task search index failed: ${done.error.kind}`);
  }

  /** A read of the job's own, with no search deadline (the worker's own applies); a failure ends the job. */
  async #rows<T>(sql: string, params: readonly unknown[]): Promise<readonly T[]> {
    const result = await this.db.page<T>(sql, params);
    if (!result.ok) throw new Error(`the task search index could not be read: ${result.error.kind}`);
    return result.value;
  }

  /** One statement, with what is left of the search's time; a late or busy worker is a value, never an error. */
  async #read<T>(statement: Statement, deadline: Deadline): Promise<Read<T>> {
    const left = readBudgetMs(deadline);
    if (left <= 0) return { ok: false, kind: 'timeout' };
    const result = await this.db.page<T>(statement.sql, statement.params, { deadlineMs: left });
    if (result.ok) return { ok: true, value: result.value };
    if (result.error.kind === 'timeout' || result.error.kind === 'busy' || result.error.kind === 'too-large')
      return { ok: false, kind: result.error.kind };
    throw BoardUnavailableError.fromFailure(result.error, 'the task search could not read the board');
  }

  /** The candidates, by id, in parallel chunks that are halved while one comes back too large; a chunk that is late is skipped. */
  async #candidates(
    ids: readonly string[],
    deadline: Deadline,
  ): Promise<{ readonly rows: ReadonlyMap<string, TaskCandidate>; readonly late: boolean }> {
    const rows = new Map<string, TaskCandidate>();
    let late = false;
    const take = async (chunk: readonly string[]): Promise<void> => {
      const read = await this.#read<TaskCandidate>(candidatesOf(chunk), deadline);
      if (read.ok) {
        for (const row of read.value) rows.set(row.id, row);
      } else if (read.kind === 'too-large' && chunk.length > 1) {
        const half = Math.ceil(chunk.length / 2);
        await Promise.all([take(chunk.slice(0, half)), take(chunk.slice(half))]);
      } else late = true;
    };
    const chunks: string[][] = [];
    for (let at = 0; at < ids.length; at += READ_AT_FIRST) chunks.push(ids.slice(at, at + READ_AT_FIRST));
    await Promise.all(chunks.map(take));
    return { rows, late };
  }
}
