/**
 * THE READS of the "Ask to merged" section: only routes that already exist, each answering under its own access check. A
 * refusal (401/403) is `denied`, anything else that went wrong is `failed`; neither is ever turned into an empty answer.
 * Nothing here is polled: the section reads once, when it is opened.
 */
import { AskFullSchema, AskRowSchema } from '@ferretry/core-asks/contract/v2';
import { FerretSummarySchema } from '@ferretry/core-ferrets/contract';
import { type PluginClient, endpointsClient } from '@ferretry/kernel/manifest';
import { HistoryPageSchema, type TaskEvent, readTask } from '@ferretry/plugin-board/contract';
import { type CiRun, CiRunSchema, newestPerCheck, repoSegment } from '@ferretry/plugin-pulls/contract';
import { z } from 'zod';
import { LoopsEndpoints } from '../../../contract/index.ts';
import type { CheckFact, FerretFact, Facts, Got, PrFact, SpanFact } from './model.ts';

type Client = Pick<PluginClient, 'call'>;

/** At most this many history pages (50 events each), rounds, questions and ferrets are read; the section says when more exist. */
export const MAX_PAGES = 10;
const MAX_ROUNDS = 10;
const MAX_ASKS = 20;
export const MAX_FERRETS = 10;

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

const ferretFact = async (client: Client, id: string): Promise<FerretFact> => {
  const got = await attempt(async () =>
    FerretSummarySchema.pick({ name: true, state: true, stateAt: true, finishedAt: true }).parse(
      await client.call('GET /v1/ferrets/:ferretId', { params: { ferretId: id }, quiet: true }),
    ),
  );
  if (got.state !== 'ok') return { id, name: null, endedAt: null };
  const { name, state, stateAt, finishedAt } = got.value;
  return { id, name, endedAt: ms(finishedAt) ?? (state === 'stopped' ? ms(stateAt) : null) };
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

const readRounds = async (client: Client, taskId: string): Promise<readonly SpanFact[]> => {
  const api = endpointsClient(LoopsEndpoints, client);
  const first = await api.round({ params: { task: taskId }, quiet: true });
  const out: SpanFact[] = [];
  for (const n of first.rounds.slice(0, MAX_ROUNDS)) {
    const answer =
      n === first.round?.n
        ? first
        : await api.round({ params: { task: taskId }, query: { round: String(n) }, quiet: true });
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

const AskPage = z.looseObject({ rows: z.array(AskRowSchema) });

const readAsks = async (client: Client, taskId: string, now: number): Promise<readonly SpanFact[]> => {
  const page = AskPage.parse(
    await client.call('GET /v1/agenda/asks', {
      query: { in: `task:${taskId}`, state: 'open,answered,dismissed,archived', sort: 'at', limit: String(MAX_ASKS) },
      quiet: true,
    }),
  );
  const asked = page.rows.filter(row => row.type !== 'notice');
  return await Promise.all(
    asked.map(async (row): Promise<SpanFact> => {
      const from = ms(row.at) ?? now;
      if (row.state === 'open') return { key: `ask:${row.ref}`, label: row.title, from, to: null };
      const full = await attempt(async () =>
        AskFullSchema.parse(await client.call('GET /v1/agenda/asks/:ask', { params: { ask: row.id }, quiet: true })),
      );
      return {
        key: `ask:${row.ref}`,
        label: row.title,
        from,
        to: full.state === 'ok' ? ms(full.value.closedAt) : null,
      };
    }),
  );
};

/** Everything the section shows, read once. `refresh` is what the caller says "now" is. */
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
  const [history, rounds, asks, ci] = await Promise.all([
    attempt(() => readHistory(client, taskId)),
    attempt(() => readRounds(client, taskId)),
    attempt(() => readAsks(client, taskId, now)),
    newest === undefined
      ? Promise.resolve<Got<readonly CheckFact[]>>({ state: 'ok', value: [] })
      : attempt(async () => {
          const parts = newest.repo.split('/');
          const runs = z.array(CiRunSchema).parse(
            await client.call('GET /v1/pulls/:project/:repo/runs', {
              params: { project: view.projectId, repo: repoSegment({ owner: parts[0] ?? '', name: parts[1] ?? '' }) },
              query: { pr: String(newest.number) },
              quiet: true,
            }),
          );
          return checksOf(runs, now);
        }),
  ]);
  const assigned =
    history.state === 'ok'
      ? history.value.events.flatMap(event => (event.type === 'assigned' && event.to !== null ? [event.to] : []))
      : [];
  const ids = [...new Set(assigned)].slice(0, MAX_FERRETS);
  const ferrets: Got<readonly FerretFact[]> =
    history.state === 'ok'
      ? { state: 'ok', value: await Promise.all(ids.map(id => ferretFact(client, id))) }
      : history.state === 'denied'
        ? { state: 'denied' }
        : { state: 'failed' };
  return { state: 'ok', value: { now, createdAt: ms(view.createdAt) ?? now, history, ferrets, prs, ci, rounds, asks } };
}

/** The checks of the newest head, as bars: a check that never started has no time and is left out. */
const checksOf = (runs: readonly CiRun[], now: number): readonly CheckFact[] =>
  newestPerCheck(runs, now).flatMap(check => {
    const from = ms(check.start);
    if (from === null) return [];
    return [{ name: check.name, from, to: ms(check.end) ?? now, failed: check.status === 'failed' }];
  });
