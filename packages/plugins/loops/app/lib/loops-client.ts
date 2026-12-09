/**
 * HOW THE LOOPS SCREENS REACH THE DAEMON: the one place that calls a route. The client is the shell's generated one (the base
 * URL and the credential are its, never ours); every answer is PARSED with the contract's schema, and a refusal is a VALUE
 * (`Reply`), never a throw, so a screen says "waits for your OK" or "the runner is not built yet" without a try/catch. Nothing
 * here writes a YAML file: every write is a route the daemon judges (default-deny loosening included).
 *
 * The three reads the manifest marks `keep: true` (the list, one loop, a project's limits) are HELD on this device: `peek*`
 * answers from what was held last, with no request, and the read after it confirms or replaces it with an etag (a 304 when
 * nothing moved).
 */
import { heldRead, type HeldReadInit, peekHeld, type PluginClient } from '@ferretry/kernel/manifest';
import { err, ok, type Result } from '@ferretry/std';
import { type ZodType, z } from 'zod';
import {
  type LoopEditRequest,
  type LoopHaltAnswer,
  LoopHaltAnswerSchema,
  type LoopListAnswer,
  LoopListAnswerSchema,
  type LoopNewRequest,
  type LoopRow,
  LoopRowSchema,
  LoopRunNowAnswerSchema,
  type LoopSettingsAnswer,
  type LoopSettingsPatch,
  LoopSettingsAnswerSchema,
  type LoopWriteAnswer,
  LoopWriteAnswerSchema,
  type Page,
  type RunRow,
  RunRowSchema,
} from '../../contract/index.ts';

export type LoopsCall = Pick<PluginClient, 'call' | 'conditional' | 'heldStore' | 'keeps'>;

/** A daemon refusal (or a call that never got an answer: status 0). */
export interface Refusal {
  readonly status: number;
  readonly code: string | undefined;
  readonly message: string;
}
export type Reply<T> = Result<T, Refusal>;

export const LIST_PAGE = 25;
const REQUEST_ID = 'x-fy-request-id';

const refusalOf = (failure: unknown): Refusal => {
  const fields = typeof failure === 'object' && failure !== null ? (failure as Record<string, unknown>) : {};
  return {
    status: typeof fields.status === 'number' ? fields.status : 0,
    code: typeof fields.code === 'string' ? fields.code : undefined,
    message: failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not answer.',
  };
};

const parsed = <T>(schema: ZodType<T>, body: unknown): Reply<T> => {
  const result = schema.safeParse(body);
  return result.success
    ? ok(result.data)
    : err({ status: 0, code: 'unreadable', message: 'The machine answered something this screen cannot read.' });
};

/** Whether a refusal is the network or a busy machine (the same request may be sent again), not a verdict on the request. */
export const isRetryable = (refusal: Refusal): boolean => [0, 408, 429, 502, 503, 504].includes(refusal.status);

const PageSchema = z.strictObject({ rows: z.array(RunRowSchema), nextCursor: z.string().nullable() });
/** Pause, Resume and Stop answer what the config writer did; Run now answers the run it queued (once L2 builds the runner). */
const LoopActAnswerSchema = z.union([LoopWriteAnswerSchema, LoopRunNowAnswerSchema]);

export class LoopsClient {
  constructor(private readonly client: LoopsCall) {}

  private async read<T>(route: string, schema: ZodType<T>, init: HeldReadInit = {}): Promise<Reply<T>> {
    try {
      return parsed(schema, (await heldRead(this.client, route, init)).body);
    } catch (failure) {
      return err(refusalOf(failure));
    }
  }

  private async plain<T>(
    route: string,
    schema: ZodType<T>,
    init: Parameters<PluginClient['call']>[1] = {},
  ): Promise<Reply<T>> {
    try {
      return parsed(schema, await this.client.call(route, init));
    } catch (failure) {
      return err(refusalOf(failure));
    }
  }

  private async peek<T>(route: string, schema: ZodType<T>, init: HeldReadInit): Promise<T | undefined> {
    const held = await peekHeld(this.client, route, init);
    const result = held === undefined ? undefined : schema.safeParse(held.body);
    return result?.success ? result.data : undefined;
  }

  // ── reads ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The first screen: a page of loops with their summaries, in ONE request. `dayStart` is the viewer's midnight. */
  private listInit = (dayStart: string, cursor?: string) => ({
    query: { limit: String(LIST_PAGE), dayStart, ...(cursor === undefined ? {} : { cursor }) },
  });
  peekList = (dayStart: string) => this.peek('GET /v1/loops', LoopListAnswerSchema, this.listInit(dayStart));
  list = (dayStart: string, cursor?: string): Promise<Reply<LoopListAnswer>> =>
    this.read('GET /v1/loops', LoopListAnswerSchema, this.listInit(dayStart, cursor));

  peekLoop = (id: string) => this.peek('GET /v1/loops/:loopId', LoopRowSchema, { params: { loopId: id } });
  loop = (id: string): Promise<Reply<LoopRow>> =>
    this.read('GET /v1/loops/:loopId', LoopRowSchema, { params: { loopId: id } });

  /** A loop's runs, newest first, without reports (never held: a report can say anything). */
  async runs(id: string, cursor?: string, limit = 25): Promise<Reply<Page<RunRow>>> {
    const answer = await this.plain('GET /v1/loops/:loopId/runs', PageSchema, {
      params: { loopId: id },
      query: { limit: String(limit), ...(cursor === undefined ? {} : { cursor }) },
    });
    return answer;
  }

  /** One run with its report. */
  run = (id: string, runId: string): Promise<Reply<RunRow>> =>
    this.plain('GET /v1/loops/:loopId/runs/:runId', RunRowSchema, { params: { loopId: id, runId } });

  peekSettings = (scope: string) =>
    this.peek('GET /v1/loop-settings/:scope', LoopSettingsAnswerSchema, { params: { scope } });
  settings = (scope: string): Promise<Reply<LoopSettingsAnswer>> =>
    this.read('GET /v1/loop-settings/:scope', LoopSettingsAnswerSchema, { params: { scope } });

  // ── writes ─────────────────────────────────────────────────────────────────────────────────────────────────────

  private write<T>(
    route: string,
    schema: ZodType<T>,
    init: NonNullable<Parameters<PluginClient['call']>[1]>,
    requestId: string,
  ) {
    return this.plain(route, schema, { ...init, headers: { [REQUEST_ID]: requestId } });
  }

  create = (request: LoopNewRequest, requestId: string): Promise<Reply<LoopWriteAnswer>> =>
    this.write('POST /v1/loops', LoopWriteAnswerSchema, { body: request }, requestId);
  edit = (id: string, request: LoopEditRequest, requestId: string): Promise<Reply<LoopWriteAnswer>> =>
    this.write(
      'POST /v1/loops/:loopId/edit',
      LoopWriteAnswerSchema,
      { params: { loopId: id }, body: request },
      requestId,
    );
  patchSettings = (scope: string, patch: LoopSettingsPatch, requestId: string): Promise<Reply<LoopSettingsAnswer>> =>
    this.write(
      'PATCH /v1/loop-settings/:scope',
      LoopSettingsAnswerSchema,
      { params: { scope }, body: patch },
      requestId,
    );
  halt = (action: 'halt' | 'clear', requestId: string): Promise<Reply<LoopHaltAnswer>> =>
    this.write('POST /v1/loop-halt', LoopHaltAnswerSchema, { body: { action } }, requestId);

  /** Run now, Pause, Resume or Stop: `held` is true when the daemon says the act waits for the owner. */
  async act(
    id: string,
    act: 'run' | 'pause' | 'resume' | 'stop',
    requestId: string,
  ): Promise<Reply<{ readonly held: boolean }>> {
    const answer = await this.write(
      `POST /v1/loops/:loopId/${act}`,
      LoopActAnswerSchema,
      { params: { loopId: id } },
      requestId,
    );
    return answer.ok ? ok({ held: 'outcome' in answer.value && answer.value.outcome === 'held' }) : answer;
  }
}
