/**
 * THE READS of the "From ask to merge" section: only routes that already exist, each answering under its own access check. A
 * refusal (401/403) is `denied`, anything else that went wrong is `failed`; neither is ever turned into an empty answer.
 * Nothing here is polled: the section reads once, when it is opened. Every list is bounded (the newest are kept) and what the
 * bound left out is said.
 */
import { AskFullSchema, AskRowSchema } from '@ferretry/core-asks/contract/v2';
import { FerretSummarySchema } from '@ferretry/core-ferrets/contract';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { HistoryPageSchema, readTask, type TaskEvent } from '@ferretry/plugin-board/contract';
import { type CiRun, CiRunSchema, newestPerCheck, repoSegment } from '@ferretry/plugin-pulls/contract';
import { z } from 'zod';
import { LoopsEndpoints } from '@ferretry/plugin-loops/contract';
import { assignedSpans } from './lanes.ts';
import type { CheckFact, Facts, FerretFact, Got, PrFact, SpanFact } from './model.ts';

type Client = Pick<PluginClient, 'call'>;

/** At most this many history pages (50 events each), rounds, questions and ferrets are read; the section says when more exist. */
const MAX_PAGES = 10;
const MAX_ROUNDS = 10;
const MAX_ASKS = 20;
const MAX_FERRETS = 10;

const attempt = async <T>(read: () => Promise<T>): Promise<Got<T>> => {
  try {
    return { state: 'ok', value: await read() };
  } catch (reason) {
    const status = (reason as { readonly status?: unknown } | null)?.status;
    return status === 401 || status === 403 ? { state: 'denied' } : { state: 'failed' };
  }
};

const ms = (instant: string | null | undefined): number | null => {
  const parsed = instant === null || instant === undefined ? Number.NaN : Date.parse(instant);
  return Number.isFinite(parsed) ? parsed : null;
};

const Summary = FerretSummarySchema.pick({
  name: true,
  state: true,
  createdAt: true,
  stateAt: true,
  finishedAt: true,
}).loose();

const ferretFact = async (client: Client, id: string): Promise<FerretFact> => {
  const got = await attempt(async () =>
    Summary.parse(await client.call('GET /v1/ferrets/:ferretId', { params: { ferretId: id }, quiet: true })),
  );
  if (got.state !== 'ok') return { id, name: null, startedAt: null, endedAt: null };
  const { name, state, createdAt, stateAt, finishedAt } = got.value;
  return { id, name, startedAt: ms(createdAt), endedAt: ms(finishedAt) ?? (state === 'stopped' ? ms(stateAt) : null) };
};

const readHistory = async (client: Client, taskId: string): Promise<{ events: TaskEvent[]; complete: boolean }> => {
  const events: TaskEvent[] = [];
  let before: number | null | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = HistoryPageSchema.parse(
      await client.call('GET /v1/board/tasks/:taskId/history', {
        params: { taskId },
        query: before === undefined ? {} : { before: String(before) },
        quiet: true,
      }),
    );
    events.push(...answer.events);
    if (answer.before === null) return { events, complete: true };
    before = answer.before;
  }
  return { events, complete: false };
};

const noRounds = (reason: unknown): boolean => (reason as { readonly status?: unknown } | null)?.status === 404;

/** The newest rounds, each read with the long lists skipped (`end`): only the times are wanted. */
const readRounds = async (client: Client, task: string, older: string[]): Promise<readonly SpanFact[]> => {
  const api = endpointsClient(LoopsEndpoints, client);
  const skip = { findingsAfter: 'end', rulingsAfter: 'end' };
  let first: Awaited<ReturnType<typeof api.round>>;
  try {
    first = await api.round({ params: { task }, query: skip, quiet: true });
  } catch (reason) {
    if (noRounds(reason)) return [];
    throw reason;
  }
  const numbers = [...first.rounds].sort((a, b) => a - b);
  if (numbers.length > MAX_ROUNDS)
    older.push(`${String(numbers.length - MAX_ROUNDS)} older review rounds are not shown.`);
  const out: SpanFact[] = [];
  for (const n of numbers.slice(-MAX_ROUNDS)) {
    const answer =
      n === first.round?.n
        ? first
        : await api.round({ params: { task }, query: { ...skip, round: String(n) }, quiet: true });
    const row = answer.round;
    if (row !== null)
      out.push({
        key: `round:${String(row.n)}`,
        label: `Round ${String(row.n)}`,
        from: row.startedAt,
        to: row.endedAt,
      });
  }
  return out;
};

/** Only what is drawn: the Agenda's list says more on a row than Asks does (`noticeAs`), and may say more again. */
const Asked = AskRowSchema.pick({ ref: true, id: true, type: true, title: true, state: true, at: true }).loose();
const AskPage = z.looseObject({ rows: z.array(Asked), next: z.string().nullable().optional() });

/** The newest questions about the task; a closed one is read once more for the time it closed (not known when that read fails). */
const readAsks = async (client: Client, task: string, now: number, older: string[]): Promise<readonly SpanFact[]> => {
  const page = AskPage.parse(
    await client.call('GET /v1/agenda/asks', {
      query: { in: `task:${task}`, state: 'open,answered,dismissed,archived', sort: '-at', limit: String(MAX_ASKS) },
      quiet: true,
    }),
  );
  if (page.next !== null && page.next !== undefined) older.push('Older questions are not shown.');
  return await Promise.all(
    page.rows
      .filter(row => row.type !== 'notice')
      .map(async (row): Promise<SpanFact> => {
        const from = ms(row.at) ?? now;
        const base = { key: `ask:${row.ref}`, label: row.title, from };
        if (row.state === 'open') return { ...base, to: null };
        const full = await attempt(async () =>
          AskFullSchema.parse(await client.call('GET /v1/agenda/asks/:ask', { params: { ask: row.id }, quiet: true })),
        );
        const closed = full.state === 'ok' ? ms(full.value.closedAt) : null;
        // A closed question whose end was not read is NOT drawn as still open.
        return { ...base, to: closed, ...(closed === null ? { endUnknown: true as const } : {}) };
      }),
  );
};

/** The checks of the newest head, as bars: a check that never started has no time and is left out. */
const checksOf = (runs: readonly CiRun[], now: number): readonly CheckFact[] =>
  newestPerCheck(runs, now).flatMap(check => {
    const from = ms(check.start);
    return from === null
      ? []
      : [{ name: check.name, from, to: ms(check.end) ?? now, failed: check.status === 'failed' }];
  });

/** Everything the section shows, read once. `now` is what the caller says the time is. */
export async function readFacts(client: Client, taskId: string, now: number): Promise<Got<Facts>> {
  const task = await attempt(
    async () => readTask(await client.call('GET /v1/board/tasks/:taskId', { params: { taskId }, quiet: true })).card,
  );
  if (task.state !== 'ok') return task;
  const view = task.value;
  const prs: readonly PrFact[] = view.links.prs.map(pr => ({
    number: pr.number,
    openedAt: ms(pr.createdAt),
    mergedAt: ms(pr.mergedAt),
    state: pr.state,
  }));
  // CI is the last version of the newest PR (the route answers the runs of its head commit).
  const newest = [...view.links.prs].sort((a, b) => (ms(b.createdAt) ?? 0) - (ms(a.createdAt) ?? 0))[0];
  const older: string[] = [];
  const [history, rounds, asks, ci] = await Promise.all([
    attempt(() => readHistory(client, taskId)),
    attempt(() => readRounds(client, taskId, older)),
    attempt(() => readAsks(client, taskId, now, older)),
    newest === undefined
      ? Promise.resolve<Got<readonly CheckFact[]>>({ state: 'ok', value: [] })
      : attempt(async () => {
          const [owner = '', name = ''] = newest.repo.split('/');
          const runs = z.array(CiRunSchema).parse(
            await client.call('GET /v1/pulls/:project/:repo/runs', {
              params: { project: view.projectId, repo: repoSegment({ owner, name }) },
              query: { pr: String(newest.number) },
              quiet: true,
            }),
          );
          return checksOf(runs, now);
        }),
  ]);
  let ferrets: Got<readonly FerretFact[]>;
  if (history.state === 'ok') {
    const held = [...new Set(assignedSpans(history.value.events, view.assignee).map(span => span.ferret))];
    if (held.length > MAX_FERRETS) older.push(`${String(held.length - MAX_FERRETS)} older ferrets are not shown.`);
    ferrets = { state: 'ok', value: await Promise.all(held.slice(-MAX_FERRETS).map(id => ferretFact(client, id))) };
  } else ferrets = history;
  return {
    state: 'ok',
    value: {
      now,
      createdAt: ms(view.createdAt) ?? now,
      laneId: view.lane,
      assignee: view.assignee,
      history,
      ferrets,
      prs,
      ci,
      rounds,
      asks,
      older,
    },
  };
}
