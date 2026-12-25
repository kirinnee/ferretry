/**
 * The `/v1/loops`, `/v1/rounds`, `/v1/loop-settings` and `/v1/watches` routes: thin. The kernel reads each row of
 * `LoopsEndpoints` (a typo in a body is a 400, a path that does not decode is a 400), and each handler names the caller from the
 * credential (never the body) and hands both to the service, which owns who may do what. A write's request id comes from
 * `x-fy-request-id` (the CLI mints one per invocation and reuses it on a retry); a caller that sends none gets a fresh one, which is
 * "no retry protection". A reviewer's words arrive here and nowhere else.
 */
import { CardIdSchema } from '@ferretry/plugin-board/contract';
import { ApiError, type CallContext, headerValue, queryValue } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import {
  type LoopId,
  LoopListQuerySchema,
  LoopsEndpoints,
  type Page,
  parseLoopRef,
  RoundQuerySchema,
  type RoundRunRow,
  type RunRow,
} from '../contract/index.ts';
import type { Brake } from './lib/brake.ts';
import { type AnswerPorts, answerReceipt, takeCheckpoint, takeRedesign, takeWeighing } from './lib/rebuild/answers.ts';
import { loopCaller } from './lib/caller.ts';
import type { RoundsService } from './lib/rounds-service.ts';
import type { LoopReadService } from './lib/rebuild/loop-read-service.ts';
import type { RoundDetailService } from './lib/rounds/detail-service.ts';
import type { RunsService } from './lib/rounds/runs-service.ts';
import type { LoopsService } from './lib/service.ts';
import type { RebuildWiring } from './lib/rebuild/wiring.ts';
import type { LoopSettings } from './lib/settings.ts';
import { LoopsStoreError } from './lib/store.ts';
import type { Asker } from './lib/watch/approval.ts';
import type { WatchService } from './lib/watch/service.ts';

const REQUEST_ID_HEADER = 'x-fy-request-id';

export interface LoopRouteDeps {
  readonly service: LoopsService;
  readonly settings: LoopSettings;
  readonly brake: Brake;
  readonly runs: (id: LoopId, cursor: string | undefined, limit: number | undefined) => Promise<Page<RunRow>>;
  readonly rounds: RoundsService;
  readonly roundRuns: RunsService;
  readonly detail: RoundDetailService;
  readonly loopRead: LoopReadService;
  readonly watches: WatchService;
  /** The rebuild loop: which runs it starts, its seats and book, and a look right after an answer. */
  readonly rebuild?: Pick<RebuildWiring, 'start' | 'answers' | 'stopWords' | 'kick'>;
}

const requestId = (call: Pick<CallContext, 'request'>): string =>
  headerValue(call.request, REQUEST_ID_HEADER) ?? crypto.randomUUID();

/** A database that cannot answer is a 503 the caller retries with the same request id; anything else is the defect it is. */
const restate = (error: unknown): unknown =>
  error instanceof LoopsStoreError ? new ApiError(503, error.message, 'unavailable') : error;

/** What a query names, or `undefined` for an absent or empty one. */
const queried = (call: Pick<CallContext, 'request'>, name: string): string | undefined => {
  const value = queryValue(call.request, name);
  return value === undefined || value === '' ? undefined : value;
};

const listQuery = (call: Pick<CallContext, 'request'>) => {
  const input: Record<string, unknown> = {};
  for (const field of ['project', 'cursor'] as const) {
    const value = queried(call, field);
    if (value !== undefined) input[field] = value;
  }
  const limit = queried(call, 'limit');
  if (limit !== undefined) input.limit = /^[0-9]+$/u.test(limit) ? Number(limit) : limit;
  const parsed = LoopListQuerySchema.safeParse(input);
  if (!parsed.success)
    throw new ApiError(400, `the loop list query is not usable: ${parsed.error.issues[0]?.message ?? ''}`, 'invalid');
  return parsed.data;
};

/** The task a watch is on, read from the path. */
const cardOf = (raw: string): string => {
  const parsed = CardIdSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
  return parsed.data;
};

/** The caller from the credential and the grants the owner gave them: what `mayApprove` reads. */
const askerOf = (call: Pick<CallContext, 'actor' | 'credential' | 'governance'>): Asker => ({
  caller: loopCaller(call),
  governance: call.governance,
});

export function loopRoutes(deps: LoopRouteDeps) {
  const { service, settings, brake, rounds, roundRuns, watches } = deps;
  /** A rebuild run is told by its own words: the stored reason of a stop is a code, and today's sentence for it would say the wrong thing. */
  const told = async (run: RoundRunRow | undefined): Promise<string | undefined> =>
    run?.config.loop === 'rebuild' && run.state !== 'active' ? await deps.rebuild?.stopWords(run) : undefined;
  const answering = (): AnswerPorts => {
    if (deps.rebuild === undefined) throw new ApiError(404, 'the rebuild loop is not on in this machine', 'not-found');
    return deps.rebuild.answers;
  };
  return serveEndpoints(
    LoopsEndpoints,
    {
      listLoops: async ({ call }) => {
        const page = await service.list(listQuery(call));
        return { rows: [...page.rows], nextCursor: page.nextCursor, halted: (await brake.state()).halted };
      },
      showLoop: async ({ params }) => {
        const row = await service.show(params.loopId);
        if (row === undefined)
          throw new ApiError(404, `no loop ${params.loopId}, or it waits for the owner to switch it on`, 'not-found');
        return row;
      },
      loopRuns: async ({ call, params }) => {
        const limit = queried(call, 'limit');
        if (limit !== undefined && !/^[0-9]+$/u.test(limit))
          throw new ApiError(400, 'the limit is a whole number', 'invalid');
        const id = parseLoopRef(params.loopId);
        if (!id.ok) throw new ApiError(400, 'the loop id in the path is not usable', 'invalid');
        const page = await deps.runs(
          id.value,
          queryValue(call.request, 'cursor'),
          limit === undefined ? undefined : Number(limit),
        );
        return { rows: [...page.rows], nextCursor: page.nextCursor };
      },
      newLoop: async ({ call, body }) => await service.create(loopCaller(call), requestId(call), body),
      editLoop: async ({ call, params, body }) => await service.edit(loopCaller(call), params.loopId, body),
      tightenLoop: async ({ call, params, body }) => await service.tighten(loopCaller(call), params.loopId, body),
      pauseLoop: async ({ call, params }) => await service.pause(loopCaller(call), requestId(call), params.loopId),
      resumeLoop: async ({ call, params }) => await service.resume(loopCaller(call), requestId(call), params.loopId),
      stopLoop: async ({ call, params }) => await service.stop(loopCaller(call), requestId(call), params.loopId),
      loopSettings: async ({ params }) => settings.read(params.scope),
      changeLoopSettings: async ({ call, params, body }) => await settings.write(loopCaller(call), params.scope, body),
      haltLoops: async ({ call, body }) =>
        body.action === 'halt'
          ? await brake.pull(loopCaller(call), requestId(call))
          : await brake.clear(loopCaller(call), requestId(call)),

      round: async ({ call, params }) => {
        const query = RoundQuerySchema.safeParse({
          ...(queried(call, 'round') === undefined ? {} : { round: queried(call, 'round') }),
          ...(queried(call, 'findingsAfter') === undefined ? {} : { findingsAfter: queried(call, 'findingsAfter') }),
          ...(queried(call, 'rulingsAfter') === undefined ? {} : { rulingsAfter: queried(call, 'rulingsAfter') }),
        });
        if (!query.success)
          throw new ApiError(
            400,
            'the round is a whole number from 1; findingsAfter and rulingsAfter are the cursors an answer gave, or end',
            'invalid',
          );
        return await rounds.show(params.task, query.data);
      },
      submitFindings: async ({ call, params, body }) =>
        await rounds.submitFindings(loopCaller(call), requestId(call), params.task, body),
      submitVerdict: async ({ call, params, body }) => {
        const answer = await rounds.submitVerdict(loopCaller(call), requestId(call), params.task, body);
        deps.rebuild?.kick();
        return answer;
      },
      submitDesign: async ({ call, params, body }) =>
        await rounds.submitDesign(loopCaller(call), requestId(call), params.task, body),
      weigh: async ({ call, params, body }) =>
        answerReceipt(params.task, await takeWeighing(answering(), loopCaller(call), params.task, body)),
      checkpoint: async ({ call, params, body }) =>
        answerReceipt(params.task, await takeCheckpoint(answering(), loopCaller(call), params.task, body)),
      redesign: async ({ call, params, body }) =>
        answerReceipt(params.task, await takeRedesign(answering(), loopCaller(call), params.task, body)),
      rule: async ({ call, params, body }) =>
        await roundRuns.rule(loopCaller(call), requestId(call), params.task, body),
      startRounds: async ({ call, params, body }) => {
        const start = (await deps.rebuild?.start.wanted(params.task)) === true ? deps.rebuild?.start : undefined;
        return await (start ?? roundRuns).start(loopCaller(call), requestId(call), params.task, body);
      },
      stopRounds: async ({ call, params, body }) => await roundRuns.stop(loopCaller(call), params.task, body),
      roundRun: async ({ params }) => {
        const row = await roundRuns.show(params.task);
        const words = await told(row);
        return words === undefined ? row : { ...row, reason: words };
      },
      roundDetail: async ({ params }) => {
        const detail = await deps.detail.show(params.task);
        const words =
          detail.run === null ? undefined : await told(await roundRuns.show(params.task).catch(() => undefined));
        return words === undefined || detail.run === null
          ? detail
          : { ...detail, run: { ...detail.run, reason: words } };
      },
      roundLoop: async ({ params }) => await deps.loopRead.show(params.task),

      watch: async ({ params }) => await watches.show(cardOf(params.task)),
      startWatch: async ({ call, params, body }) =>
        await watches.start(askerOf(call), requestId(call), cardOf(params.task), body),
      approveWatch: async ({ call, params, body }) =>
        await watches.approve(askerOf(call), requestId(call), cardOf(params.task), body),
      stopWatch: async ({ call, params, body }) =>
        await watches.stop(loopCaller(call), cardOf(params.task), body.digest),
    },
    restate,
  );
}
