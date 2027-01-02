import { createHash, randomUUID } from 'node:crypto';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { BypassAskAnswerSchema } from '@ferretry/kernel/contract/bypass';
import { type CauseRecord, CausesAnswerSchema } from '../../contract/causes.ts';
import { z } from 'zod';
import {
  type FerretLiveRead,
  FerretLiveReadSchema,
  type FerretSummary,
  FerretSummarySchema,
  type FerretResultRead,
  FerretResultReadSchema,
  type FyEvent,
  FyEventListSchema,
  SubtreeViewSchema,
  type SubtreeView,
  type RestartCancelResult,
  type RestartRequest,
  type RestartResult,
  type RestartStatus,
  SPEAKS_AS_HEADER,
  startFingerprintText,
  TERMINAL_OF_FERRET_CODE,
  TERMINAL_QUERY,
  WAITED_ROUTE,
  type WaitedAnswer,
  WaitedAnswerSchema,
} from '../../contract/index.ts';
import { EVENT_PAGE } from './events/ports.ts';
import type { IRestartGateway } from './restart/ports.ts';
import type { ListedFerret } from './session/display.ts';
import type { PinnedView, ISessionPinGateway } from './session/pin-agent.ts';
import type {
  AutoPreviewAnswer,
  FerretPromptRead,
  ISessionApi,
  RenameChange,
  ITagApi,
  TagChange,
  SignalAnswer,
  SignalKind,
  SignalOptions,
  StartAnswer,
  StartBody,
} from './session/ports.ts';
import type { ISessionSubtree } from './session/subtree-controller.ts';
import type { CredentialRevoked, ISessionCredentialGateway } from './session/revoke-credential.ts';
import type { IStopSessionGateway } from './stop/types.ts';
import { HeldFleetList } from './session/held-list.ts';
import { type SpendRead, SpendReadSchema } from './session/spend.ts';

/**
 * Every Ferrets route the `fy` verbs call, by its manifest key (route paths: `/v1/ferrets/…`, today's elsewhere).
 * A key another branch of this port has not declared yet is refused by the shell, unsent, with "no plugin declares
 * the route".
 */
export const FERRET_ROUTES = {
  list: 'GET /v1/ferrets',
  subtree: 'GET /v1/ferrets/:ferretId/subtree',
  /** The STORED last screen (`FerretsApi.lastSnapshot`): gated, and masked again on every read. */
  lastScreen: 'GET /v1/ferrets/:ferretId/last-screen',
  /** What a finished ferret reported (`signal done`): masked and bounded by the daemon. */
  result: 'GET /v1/ferrets/:ferretId/result',
  /** A wait renews its lease and reads "over without done" (`WAITED_ROUTE`). */
  waited: WAITED_ROUTE,
  get: 'GET /v1/ferrets/:ferretId',
  events: 'GET /v1/ferrets/:ferretId/events',
  live: 'GET /v1/ferrets/:ferretId/live',
  /** Who started, stopped and revived a ferret and why. */
  causes: 'GET /v1/ferrets/:ferretId/causes',
  start: 'POST /v1/ferrets',
  /** What `--auto` would use, said before it starts (reads only). */
  autoPreview: 'POST /v1/ferrets/auto-preview',
  recoverStart: 'GET /v1/ferrets/by-request/:requestId',
  stop: 'POST /v1/ferrets/:ferretId/stop',
  resume: 'POST /v1/ferrets/:ferretId/resume',
  rename: 'POST /v1/ferrets/:ferretId/rename',
  revoke: 'POST /v1/ferrets/:ferretId/revoke-credential',
  names: 'GET /v1/names',
  signal: 'POST /v1/ferrets/:ferretId/signal',
  pin: 'POST /v1/ferrets/:ferretId/pin',
  unpin: 'POST /v1/ferrets/:ferretId/unpin',
  restarts: 'GET /v1/restarts',
  restart: 'POST /v1/restarts',
  cancelRestarts: 'DELETE /v1/restarts',
} as const;

const ListedSchema = FerretSummarySchema.array();
const LastScreenSchema = z.object({ screen: z.string() });
const at = (reference: string) => ({ params: { ferretId: reference } });

/** Only a transport failure retries a start; HTTP refusals and local guard errors are final (S54). */
function lostStartAnswer(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || 'status' in error || 'exitCode' in error) return false;
  if (error instanceof TypeError && /fetch failed|network|load failed/iu.test(error.message)) return true;
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  if (
    'code' in error &&
    typeof error.code === 'string' &&
    [
      'ConnectionRefused',
      'FailedToOpenSocket',
      'ECONNREFUSED',
      'ENOENT',
      'ECONNRESET',
      'ConnectionClosed',
      'EPIPE',
      'UND_ERR_SOCKET',
      'UND_ERR_CLOSED',
    ].includes(error.code)
  )
    return true;
  return 'cause' in error && error.cause !== error && lostStartAnswer(error.cause);
}

/** The call's answer, or an `AbortError` as soon as `signal` aborts; the call's own late outcome is dropped. */
function abandonOnAbort<T>(call: Promise<T>, signal: AbortSignal): Promise<T> {
  call.catch(() => undefined);
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    call.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
const abortError = (): Error =>
  Object.assign(new Error('the read was abandoned at the deadline'), { name: 'AbortError' });

/** The terminal or job a `fy` outside every ferret was typed in, and where a line for the person goes. */
export interface TypedIn {
  readonly terminal: string;
  readonly say: (line: string) => void;
}

/** The answer that started nothing because the terminal is a ferret's: what to say, and the ferret to start again as. */
const FerretsTerminalSchema = z.looseObject({
  code: z.literal(TERMINAL_OF_FERRET_CODE),
  error: z.string(),
  ferret: z.string().min(1),
});

/**
 * The ferret verbs' daemon side, over the shell's guarded client. Every method is one route and a parse of its answer
 * against the contract's schema where the contract has one; the decisions live in the controllers.
 */
export class ClientSessionApi
  implements ISessionApi, ISessionSubtree, IStopSessionGateway, ISessionPinGateway, ISessionCredentialGateway, ITagApi
{
  /** R502: the one last list this connection holds, read conditionally while the shell can (the held list's reader). */
  readonly #held: HeldFleetList | undefined;

  /** The ferret whose terminal this is, once a start was answered so: what starts here from then on is made as it. */
  #speaksAs: string | undefined;

  constructor(
    private readonly client: PluginClient,
    private readonly typedIn?: TypedIn,
    /** What `fy` says of where it runs (`sentFrom`): whose the words are that a resume carries. */
    private readonly from: Readonly<Record<string, string>> = {},
  ) {
    const conditional = client.conditional?.bind(client);
    this.#held =
      conditional === undefined
        ? undefined
        : new HeldFleetList(async headers => {
            const tag = headers['if-none-match'];
            const answer = await conditional(FERRET_ROUTES.list, {}, tag === undefined ? {} : { ifNoneMatch: tag });
            return {
              status: answer.status,
              ...(answer.etag === undefined ? {} : { etag: answer.etag }),
              body: answer.status === 200 ? JSON.stringify(answer.body) : '',
            };
          });
  }

  async list(): Promise<readonly ListedFerret[]> {
    if (this.#held !== undefined) return await this.#held.list();
    return ListedSchema.parse(await this.client.call<unknown>(FERRET_ROUTES.list));
  }

  /**
   * `signal` ends the wait for the answer when it aborts (a `--timeout` deadline, today's gateway.get): the client
   * call takes no signal, so a read still in flight is abandoned and its late answer or failure is dropped.
   */
  async get(reference: string, signal?: AbortSignal): Promise<FerretSummary> {
    const call = this.client.call<unknown>(FERRET_ROUTES.get, at(reference));
    return FerretSummarySchema.parse(signal === undefined ? await call : await abandonOnAbort(call, signal));
  }

  /**
   * The journal events after sequence `after`, paged to the end (the daemon holds a page to 1,000). `signal` ends the
   * wait for an answer as `get` does.
   */
  async eventsAfter(reference: string, after: number, signal?: AbortSignal): Promise<readonly FyEvent[]> {
    const events: FyEvent[] = [];
    let cursor = after;
    for (;;) {
      const page = await this.eventsPage(reference, cursor, EVENT_PAGE, signal);
      events.push(...page);
      const last = page.at(-1);
      if (last === undefined || page.length < EVENT_PAGE) return events;
      cursor = last.sequence;
    }
  }

  /** ONE page of the journal: the events after sequence `after`, at most `limit` (the daemon holds a page to 1,000). */
  async eventsPage(reference: string, after: number, limit: number, signal?: AbortSignal): Promise<readonly FyEvent[]> {
    const call = this.client.call<unknown>(FERRET_ROUTES.events, {
      ...at(reference),
      query: { after: String(after), limit: String(limit) },
      quiet: true,
    });
    return FyEventListSchema.parse(signal === undefined ? await call : await abandonOnAbort(call, signal));
  }

  /**
   * The ferret's STORED last screen, through the gated and re-masked read (`live=false`), or `undefined` when there is
   * none, the caller may not read it or the route is not there: a ferret's last words are a courtesy, never a failure.
   */
  async lastScreen(reference: string): Promise<string | undefined> {
    const answer = await this.client
      .call<unknown>(FERRET_ROUTES.lastScreen, { ...at(reference), quiet: true })
      .catch(() => undefined);
    const parsed = LastScreenSchema.safeParse(answer);
    return parsed.success ? parsed.data.screen : undefined;
  }

  /** The ferret's latest causes, or `undefined` when the daemon cannot say: a detail line is never a failure. */
  async causes(reference: string): Promise<readonly CauseRecord[] | undefined> {
    const answer = await this.client
      .call<unknown>(FERRET_ROUTES.causes, { ...at(reference), quiet: true })
      .catch(() => undefined);
    const parsed = CausesAnswerSchema.safeParse(answer);
    return parsed.success ? parsed.data.causes : undefined;
  }

  /** The ferret's stored prompt (the read the chat's card is filled from), or `undefined` when the daemon cannot say: a detail line is never a failure. */
  async prompt(reference: string): Promise<FerretPromptRead | undefined> {
    const answer = await this.client
      .call<unknown>('GET /v1/ferrets/:ferretId/prompt', { ...at(reference), quiet: true })
      .catch(() => undefined);
    const parsed = z
      .looseObject({ turnState: z.string().optional(), turnStateAt: z.string().optional() })
      .safeParse(answer);
    return parsed.success ? parsed.data : undefined;
  }

  /** The ferret's turns and context fill, or `undefined` when the daemon cannot say: a detail line is never a failure. */
  async live(reference: string): Promise<FerretLiveRead | undefined> {
    const answer = await this.client
      .call<unknown>(FERRET_ROUTES.live, { ...at(reference), quiet: true })
      .catch(() => undefined);
    const parsed = FerretLiveReadSchema.safeParse(answer);
    return parsed.success ? parsed.data : undefined;
  }

  /** Usage's rolling spend of a ferret and its helpers; a detail line, so a daemon that cannot say gives `undefined`. */
  async spend(reference: string): Promise<SpendRead | undefined> {
    const answer = await this.client
      .call<unknown>('GET /v1/usage/cost', { query: { under: reference }, quiet: true })
      .catch(() => undefined);
    const parsed = SpendReadSchema.safeParse(answer);
    return parsed.success ? parsed.data : undefined;
  }

  async subtree(reference: string): Promise<SubtreeView> {
    return SubtreeViewSchema.parse(await this.client.call<unknown>(FERRET_ROUTES.subtree, at(reference)));
  }

  /** What a finished ferret reported, read once at the end of a wait. Rejects when the daemon cannot say. */
  async result(reference: string, signal?: AbortSignal): Promise<FerretResultRead> {
    const call = this.client.call<unknown>(FERRET_ROUTES.result, { ...at(reference), quiet: true });
    return FerretResultReadSchema.parse(signal === undefined ? await call : await abandonOnAbort(call, signal));
  }

  /** Renews this wait’s lease and reads the word "over without done". */
  async waited(reference: string, forSeconds: number, signal?: AbortSignal): Promise<WaitedAnswer> {
    const call = this.client.call<unknown>(FERRET_ROUTES.waited, {
      ...at(reference),
      body: { forSeconds },
      quiet: true,
    });
    return WaitedAnswerSchema.parse(signal === undefined ? await call : await abandonOnAbort(call, signal));
  }

  async suggestNames(count: number): Promise<string[]> {
    const answer = await this.client.call<unknown>(FERRET_ROUTES.names, { query: { count: String(count) } });
    return Array.isArray(answer) ? answer.filter((name): name is string => typeof name === 'string') : [];
  }

  async autoPreview(body: {
    readonly model?: string;
    readonly harness?: string;
    readonly effort?: string;
  }): Promise<AutoPreviewAnswer> {
    return await this.client.call<AutoPreviewAnswer>(FERRET_ROUTES.autoPreview, { body });
  }

  async start(body: StartBody, given?: string): Promise<StartAnswer> {
    try {
      return await this.startOnce(body, given);
    } catch (error) {
      const held = FerretsTerminalSchema.safeParse((error as { readonly body?: unknown } | undefined)?.body);
      if (this.typedIn === undefined || this.#speaksAs !== undefined || !held.success) throw error;
      this.typedIn.say(held.data.error);
      this.#speaksAs = held.data.ferret;
      return await this.startOnce(body, given);
    }
  }

  /** Who a start is made as: nobody else by default. */
  private asFerret(): { readonly [SPEAKS_AS_HEADER]?: string } {
    return this.#speaksAs === undefined ? {} : { [SPEAKS_AS_HEADER]: this.#speaksAs };
  }

  private async startOnce(body: StartBody, given?: string): Promise<StartAnswer> {
    // Today's protocol start: one id and one body snapshot, reused by both POSTs and the recovery read. A caller's
    // `--request-id` is that id, so a later run with the same key answers the ferret this one started.
    const requestId = given ?? randomUUID();
    const payload = JSON.stringify(body);
    const captured: unknown = JSON.parse(payload);
    const headers = Object.freeze({ 'x-fy-request-id': requestId, ...this.asFerret() });
    const init = Object.freeze({
      body: captured,
      // The shell forwards these headers (PluginCallHeaders); a start without its id is refused.
      headers,
      ...(this.typedIn === undefined || this.#speaksAs !== undefined
        ? {}
        : { query: { [TERMINAL_QUERY]: this.typedIn.terminal } }),
    });
    let originalError: unknown;
    try {
      return await this.client.call<StartAnswer>(FERRET_ROUTES.start, init);
    } catch (error) {
      if (!lostStartAnswer(error)) throw error;
      originalError = error;
    }
    try {
      return await this.client.call<StartAnswer>(FERRET_ROUTES.start, init);
    } catch (error) {
      if (!lostStartAnswer(error)) throw error;
    }
    const recovered = await this.client
      .call<{ id: string }>(FERRET_ROUTES.recoverStart, {
        params: { requestId },
        headers: this.asFerret(),
        query: { payload: createHash('sha256').update(startFingerprintText(payload), 'utf8').digest('hex') },
      })
      .catch(() => undefined);
    if (recovered === undefined) throw originalError;
    return recovered;
  }

  async askOwner(code: string, why: string): Promise<string> {
    return BypassAskAnswerSchema.parse(await this.client.call<unknown>('POST /v1/bypass', { body: { code, why } }))
      .told;
  }

  async stop(
    reference: string,
    reason?: string,
    how?: 'now' | 'polite',
  ): Promise<{ readonly id: string; readonly state?: string }> {
    return await this.client.call<{ id: string; state?: string }>(FERRET_ROUTES.stop, {
      ...at(reference),
      ...(how === undefined ? {} : { query: { how } }),
      ...(reason === undefined ? {} : { body: { reason } }),
    });
  }

  async resume(reference: string, message?: string): Promise<StartAnswer> {
    return await this.client.call<StartAnswer>(FERRET_ROUTES.resume, {
      ...at(reference),
      ...(message === undefined ? {} : { body: { message } }),
      ...(message === undefined || Object.keys(this.from).length === 0 ? {} : { query: this.from }),
    });
  }

  async rename(reference: string, change: RenameChange): Promise<FerretSummary> {
    return FerretSummarySchema.parse(
      await this.client.call<unknown>(FERRET_ROUTES.rename, { ...at(reference), body: change }),
    );
  }

  async tag(reference: string, change: TagChange): Promise<FerretSummary> {
    return FerretSummarySchema.parse(
      await this.client.call<unknown>(FERRET_ROUTES.rename, { ...at(reference), body: { tags: change } }),
    );
  }

  async signal(
    reference: string,
    kind: SignalKind,
    message?: string,
    options: SignalOptions = {},
  ): Promise<SignalAnswer> {
    return await this.client.call<SignalAnswer>(FERRET_ROUTES.signal, {
      ...at(reference),
      body: { kind, ...(message === undefined ? {} : { message }), ...options },
    });
  }

  async pin(reference: string): Promise<PinnedView> {
    return await this.client.call<PinnedView>(FERRET_ROUTES.pin, at(reference));
  }

  async unpin(reference: string): Promise<PinnedView> {
    return await this.client.call<PinnedView>(FERRET_ROUTES.unpin, at(reference));
  }

  async revoke(reference: string): Promise<CredentialRevoked> {
    return await this.client.call<CredentialRevoked>(FERRET_ROUTES.revoke, at(reference));
  }

  async state(reference: string): Promise<string> {
    return (await this.get(reference)).state;
  }
}

/** The restart calls over the shell's client. */
export class ClientRestartGateway implements IRestartGateway {
  constructor(private readonly client: PluginClient) {}

  async restart(request: RestartRequest, requestId?: string): Promise<RestartResult> {
    return await this.client.call<RestartResult>(FERRET_ROUTES.restart, {
      body: request,
      ...(requestId === undefined ? {} : { headers: { 'x-fy-request-id': requestId } }),
    });
  }

  async restartStatus(): Promise<RestartStatus> {
    return await this.client.call<RestartStatus>(FERRET_ROUTES.restarts);
  }

  async cancelRestarts(): Promise<RestartCancelResult> {
    return await this.client.call<RestartCancelResult>(FERRET_ROUTES.cancelRestarts);
  }
}
