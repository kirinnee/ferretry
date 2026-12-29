/**
 * One prompt, start to stop: ask the model, run the tools it names, ask again, until it answers, is cancelled, or a limit is
 * reached. The loop talks only to its seams (a `ModeDriver`, a `ProviderAdapter`, a `ToolHost`) and to the session's log, so it
 * is tested with fakes and never knows which mode or provider it is running.
 *
 * Per tool: announce (`tool-call`) → ask the person when its kind can change something → `tool-start` (fsync) → run →
 * `tool-result` (fsync). A crash after `tool-start` leaves the tool's effect unknown; a resume says so and never runs it again.
 */
import type { AutoLook } from '../auto/index.ts';
import { withoutPictures } from './handoff.ts';
import { historyBody } from './history-diff.ts';
import { allowed, needsAsk, titleOf } from './permission.ts';
import { boundInput } from './updates.ts';
import type { ToolCall } from './conversation.ts';
import type { EventBody } from './events.ts';
import type { RpcAnswer } from './rpc.ts';
import { RpcError, INTERNAL } from './rpc.ts';
import type { SessionLog } from './session-log.ts';
import type {
  AssistantPart,
  Effort,
  ModeDriver,
  ModelEvent,
  ModelMessage,
  ModelRequest,
  PrepareCallInput,
  ProviderAdapter,
  ProviderError,
  SessionEnv,
  StopReason as ModelStop,
  ToolHost,
  ToolKind,
  ToolOutcome,
  Usage,
  AutoMeta,
} from '../../contract/index.ts';
import { AUTO_RULES, AUTO_SENDS_BACK, metaOf, readMeta, RefusedMetaSchema } from '../../contract/index.ts';

type StopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';

export interface TurnLimits {
  /** Model calls one prompt may make. */
  readonly maxSteps: number;
  /** Spend one prompt may reach (provider-reported), when set. */
  readonly maxCostUsd?: number;
}

export interface TurnDeps {
  readonly log: SessionLog;
  readonly env: SessionEnv;
  readonly driver: ModeDriver;
  readonly provider: ProviderAdapter;
  /** Already wrapped by the mode: the tools THIS model may use. */
  readonly tools: ToolHost;
  readonly limits: TurnLimits;
  /** `session/request_permission` for one call; resolves `cancelled` when `signal` aborts. */
  readonly ask: (toolCall: Record<string, unknown>, signal: AbortSignal) => Promise<RpcAnswer | 'cancelled'>;
  /** Auto's look at a call, sent beside its question: the runner decides by the setting of now. */
  readonly auto?: AutoLook;
  /** How long a run of text waits for more before it is sent (ms). */
  readonly flushMs?: number;
  /** The clock, epoch ms (the elapsed time a mode's status line shows). */
  readonly now: () => number;
}

export interface TurnResult {
  readonly stopReason: StopReason;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
}

const FLUSH_MS = 100;
const TOOL_CANCELLED = 'cancelled before it ran';
const TURN_CANCELLED = 'not run — the turn was cancelled first';
const REJECTED = 'the person did not allow this tool call';
/** What the model reads after a no: why the person had no other choice, else the sentence of Auto's rule, so it can go on another way. */
const rejected = (result: unknown, auto: AutoMeta['auto'] | undefined): string => {
  const refused = readMeta((result as { _meta?: unknown } | null | undefined)?._meta, RefusedMetaSchema)?.refused;
  // Auto sent it back by itself: no person said no.
  if (refused === AUTO_RULES[AUTO_SENDS_BACK]) return `not run. ${refused}`;
  const why = refused ?? (auto !== undefined && 'asks' in auto ? AUTO_RULES[auto.asks] : undefined);
  return why === undefined ? REJECTED : `${REJECTED}. ${why}`;
};

/** `opened` is what the model is given instead of `prompt` (`openHandoff`); the chat and the runner's record keep the prompt as sent. */
export async function runTurn(
  deps: TurnDeps,
  prompt: string,
  signal: AbortSignal,
  opened?: ModelMessage,
): Promise<TurnResult> {
  const { log, driver, limits } = deps;
  const totals = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const startedAt = deps.now();
  const result = async (stopReason: StopReason): Promise<TurnResult> => {
    log.emit({ kind: 'turn', state: 'ended', stopReason }, true);
    // The mode's own end-of-turn work (free mode's status line). The turn is over either way: a failure here is not the turn's.
    await Promise.resolve(driver.afterTurn?.({ ...counts(log), elapsedMs: Math.max(0, deps.now() - startedAt) })).catch(
      () => undefined,
    );
    return { stopReason, usage: { inputTokens: totals.inputTokens, outputTokens: totals.outputTokens } };
  };
  log.emit({ kind: 'turn', state: 'started' }, false);
  // The person's words are durable before anything else happens.
  log.emit({ kind: 'user', text: prompt }, true);
  if (opened !== undefined)
    log.emit({ kind: 'history', keep: log.conversation.messages.length - 1, append: [opened as never] }, true);
  const emergency = { compacted: false };

  for (let step = 1; step <= limits.maxSteps; step += 1) {
    if (signal.aborted) return await result('cancelled');
    const outcome = await modelStep(deps, step, signal, totals, emergency);
    if (outcome.cancelled) return await endCancelled(log, outcome.text, result);
    const { parts, calls, stop } = outcome;
    log.emit({ kind: 'assistant', parts: structuredClone(parts) as never, stop }, true);

    if (calls.length === 0)
      return await result(
        stop === 'refusal' ? 'refusal' : stop === 'length' || stop === 'context-full' ? 'max_tokens' : 'end_turn',
      );

    for (const [index, call] of calls.entries()) {
      if (signal.aborted) {
        skip(log, calls.slice(index), TURN_CANCELLED);
        return await result('cancelled');
      }
      await runTool(deps, call, signal);
    }
    if (signal.aborted) return await result('cancelled');
    if (limits.maxCostUsd !== undefined && totals.costUsd >= limits.maxCostUsd) {
      log.emit({
        kind: 'text',
        text: `\n[stopped] this turn reached its cost limit ($${limits.maxCostUsd.toFixed(2)}).\n`,
      });
      return await result('max_tokens');
    }
  }
  log.emit({ kind: 'text', text: `\n[stopped] this turn reached its limit of ${limits.maxSteps} model calls.\n` });
  return await result('max_turn_requests');
}

type ModelStepOutcome =
  | { readonly cancelled: true; readonly text: string }
  | {
      readonly cancelled: false;
      readonly text: string;
      readonly parts: readonly AssistantPart[];
      readonly calls: readonly ToolCall[];
      readonly stop: ModelStop;
    };

/**
 * One model call. The mode prepares the history first and the history it RETURNS replaces ours (free mode's adopted edit, strict
 * mode's pruned or compacted view); a changed history is journaled whole so a resume sees what the model saw. A provider error is
 * offered to the mode ONCE per call (`onProviderError`, for `bad-request`) and, once per turn, to its emergency compaction
 * (`compactNow`, for `context-length`); either retries the call only when nothing of the failed attempt reached the chat.
 */
async function modelStep(
  deps: TurnDeps,
  step: number,
  signal: AbortSignal,
  totals: { inputTokens: number; outputTokens: number; costUsd: number },
  emergency: { compacted: boolean },
): Promise<ModelStepOutcome> {
  const { log, driver, provider } = deps;
  let offered = false;
  /** The refused request again, its pictures taken out. The history loses them only when THIS call is accepted. */
  let bare: ModelRequest | undefined;
  for (;;) {
    const input = log.conversation.messages;
    const buffer = new ChunkBuffer(log, deps.flushMs ?? FLUSH_MS);
    const seen = new Seen();
    let stopped: { readonly reason: ModelStop; readonly message: readonly AssistantPart[] } | undefined;
    let text = '';
    let startedAt = log.nextSeq;
    let asked = bare;
    try {
      // A mode that throws here ends the turn like a provider failure does: journaled `ended`, with its sentence.
      if (asked === undefined) {
        const prepared = await driver.prepareCall({
          messages: input,
          step,
          maxSteps: deps.limits.maxSteps,
          signal,
          ...counts(log),
        });
        // Only what CHANGED is journaled: a mode hands back a fresh array every call, and writing it whole each step is quadratic.
        const changed = historyBody(input, prepared.messages, prepared.compaction);
        if (changed !== undefined) log.emit(changed, true);
        // A retry is allowed only while nothing of THIS attempt reached the chat: the history line above is not part of it.
        startedAt = log.nextSeq;
        asked = {
          system: prepared.system ?? (await driver.system(deps.env)),
          // A snapshot: the live view grows as the turn goes on, and a request already handed to a provider must not.
          messages: [...log.conversation.messages],
          tools: deps.tools.list(),
          model: deps.env.model,
          sessionId: deps.env.sessionId,
          ...(prepared.toolChoice === undefined ? {} : { toolChoice: prepared.toolChoice }),
          ...(deps.env.effort === undefined ? {} : { effort: deps.env.effort as Effort }),
        };
      }
      for await (const event of provider.stream(asked, signal)) {
        if (signal.aborted) break;
        const done = absorb(event, buffer, seen, startedAt, log, deps.env, totals);
        if (done !== undefined) stopped = done;
        if (event.type === 'text') text += event.delta;
      }
    } catch (error) {
      buffer.flush();
      if (signal.aborted) return { cancelled: true, text };
      // Only an attempt that put nothing in the chat may be run again: a retry after text would say it twice.
      if (log.nextSeq === startedAt && bare === undefined) {
        const kind = (error as { kind?: unknown } | null)?.kind;
        if (kind === 'bad-request' && !offered && driver.onProviderError !== undefined) {
          offered = true;
          if ((await driver.onProviderError(error as ProviderError)) === 'retry') continue;
        } else if (kind === 'context-length' && !emergency.compacted) {
          emergency.compacted = true;
          // A compaction that itself fails is the original failure, said once.
          const compacted = await driver.compactNow(signal).catch(() => undefined);
          if (compacted !== undefined) {
            log.emit(
              historyBody(log.conversation.messages, compacted.messages, compacted.compaction) as EventBody,
              true,
            );
            continue;
          }
        }
        // The mode had no answer. A model that takes no pictures, or a request they make too large, is refused whole: ask once without them.
        const plain =
          asked !== undefined && (kind === 'bad-request' || kind === 'not-found' || kind === 'context-length')
            ? withoutPictures(asked.messages)
            : undefined;
        if (asked !== undefined && plain !== undefined) {
          bare = { ...asked, messages: plain };
          continue;
        }
      }
      const sentence = oneSentence(error);
      log.emit({ kind: 'text', text: `\n[error] ${sentence}\n` }, false);
      log.emit({ kind: 'turn', state: 'ended', stopReason: 'error' }, true);
      throw new RpcError(INTERNAL, sentence);
    }
    buffer.flush();
    if (signal.aborted) return { cancelled: true, text };
    // Accepted without the pictures: every later request would be refused with them, so now they leave the history.
    const kept = bare === undefined ? undefined : historyBody(log.conversation.messages, bare.messages, undefined);
    if (kept !== undefined) log.emit(kept, true);
    const { parts, calls } = seen.settle(stopped?.message, text);
    return { cancelled: false, text, parts, calls, stop: stopped?.reason ?? (calls.length > 0 ? 'tool-use' : 'end') };
  }
}

/**
 * What one model response has said so far: its calls (given the core's ids as they arrive) and nothing else the chat needs. A
 * provider's own call id is kept when no call of this session has it; a reused or empty one gets a fresh id, in the call AND in the
 * message the provider will be sent back, so the two never part.
 */
class Seen {
  readonly calls: ToolCall[] = [];
  /** The provider's id → ours, for rewriting the final message. */
  readonly #renamed = new Map<string, string>();
  readonly #used = new Set<string>();

  add(event: Extract<ModelEvent, { type: 'tool-call' }>, firstSeq: number, taken: (id: string) => boolean): void {
    let id = event.id;
    if (id === '' || taken(id) || this.#used.has(id)) {
      // A made-up id is checked too: a provider whose ids are model-written could spell `call_<seq>_<n>` ahead of time, and two
      // calls that share an id would be one call to everything that pairs by it.
      let next = this.calls.length;
      id = `call_${firstSeq}_${next}`;
      while (taken(id) || this.#used.has(id)) {
        next += 1;
        id = `call_${firstSeq}_${next}`;
      }
    }
    this.#used.add(id);
    this.#renamed.set(event.id, id);
    this.calls.push({
      id,
      name: event.name,
      input: event.input,
      ...(event.invalid === undefined ? {} : { invalid: event.invalid }),
    });
  }

  /** The assistant message to journal (the provider's, with our call ids; or one built from what streamed) and the calls it makes. */
  settle(
    message: readonly AssistantPart[] | undefined,
    text: string,
  ): { readonly parts: readonly AssistantPart[]; readonly calls: readonly ToolCall[] } {
    if (message === undefined) {
      const parts: AssistantPart[] = [
        ...(text === '' ? [] : [{ type: 'text', text } as const]),
        ...this.calls.map(call => ({ type: 'tool-call', id: call.id, name: call.name, input: call.input }) as const),
      ];
      return { parts, calls: this.calls };
    }
    let next = 0;
    const parts = message.map(part => {
      if (part.type !== 'tool-call') return part;
      const mine = this.calls[next];
      next += 1;
      return { ...part, id: mine?.id ?? this.#renamed.get(part.id) ?? part.id };
    });
    return { parts, calls: this.calls };
  }
}

async function endCancelled(
  log: SessionLog,
  text: string,
  result: (reason: StopReason) => Promise<TurnResult>,
): Promise<TurnResult> {
  // What the model said before the cancel stays in its view; calls it had begun to name were never made.
  if (text !== '') log.emit({ kind: 'assistant', parts: [{ type: 'text', text }], stop: 'cancelled' }, true);
  return await result('cancelled');
}

/** Folds one model event into the turn. Returns the stop when the event is one. */
function absorb(
  event: ModelEvent,
  buffer: ChunkBuffer,
  seen: Seen,
  firstSeq: number,
  log: SessionLog,
  env: SessionEnv,
  totals: { inputTokens: number; outputTokens: number; costUsd: number },
): { readonly reason: ModelStop; readonly message: readonly AssistantPart[] } | undefined {
  switch (event.type) {
    case 'text':
      buffer.push('text', event.delta);
      return undefined;
    case 'thought':
      buffer.push('thought', event.delta);
      return undefined;
    case 'tool-call':
      seen.add(event, firstSeq, id => log.conversation.hasCallId(id));
      return undefined;
    case 'usage':
      totals.inputTokens += event.usage.input;
      totals.outputTokens += event.usage.output;
      totals.costUsd += event.usage.costUsd ?? 0;
      buffer.flush();
      log.emit(usageBody(event.usage, env));
      return undefined;
    case 'stop':
      return { reason: event.reason, message: event.message };
    default:
      return undefined;
  }
}

/** The journal line for one call's usage. `used` is the whole prompt the provider counted; the window is only ever one it said. */
function usageBody(usage: Usage, env: SessionEnv): EventBody {
  return {
    kind: 'usage',
    inputTokens: usage.input,
    outputTokens: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    ...(env.windowTokens === undefined ? {} : { used: usage.input, size: env.windowTokens }),
    ...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
  };
}

/**
 * What the modes are told before a model call and after a turn: counts that come ONLY from the provider's usage (the session's
 * totals, the last call's usage and the size of the context it counted), never estimated.
 */
function counts(log: SessionLog): Pick<PrepareCallInput, 'turn' | 'contextTokens' | 'lastUsage' | 'totals'> {
  const { conversation } = log;
  const { lastUsage, totals } = conversation;
  return {
    turn: conversation.turn,
    ...(lastUsage === undefined ? {} : { contextTokens: lastUsage.input, lastUsage }),
    totals: { ...totals },
  };
}

/** Runs the deltas of a response together into chunks: one journal line and one update per chunk, never per token. */
class ChunkBuffer {
  #kind: 'text' | 'thought' | undefined;
  #text = '';
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly log: SessionLog,
    private readonly waitMs: number,
  ) {}

  push(kind: 'text' | 'thought', text: string): void {
    if (this.#kind !== undefined && this.#kind !== kind) this.flush();
    this.#kind = kind;
    this.#text += text;
    if (this.#text.length >= 2048) this.flush();
    else this.#timer ??= setTimeout(() => this.flush(), this.waitMs);
  }

  flush(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#kind === undefined || this.#text === '') return;
    const kind = this.#kind;
    const text = this.#text;
    this.#kind = undefined;
    this.#text = '';
    this.log.emit({ kind, text }, false);
  }
}

async function runTool(deps: TurnDeps, call: ToolCall, signal: AbortSignal): Promise<void> {
  const { log, tools } = deps;
  const spec = tools.list().find(candidate => candidate.name === call.name);
  const toolKind: ToolKind = spec?.kind ?? 'other';
  log.emit({
    kind: 'tool-call',
    id: call.id,
    name: call.name,
    toolKind,
    title: titleOf(call.name, call.input),
    input: call.input,
  });
  const finish = (ok: boolean, text: string, app?: unknown): void => {
    log.emit({ kind: 'tool-result', id: call.id, ok, text, ...(app === undefined ? {} : { app }) }, true);
  };
  if (spec === undefined) return finish(false, `there is no tool called "${call.name}"`);
  if (call.invalid !== undefined) return finish(false, `the call was not made: ${call.invalid}`);
  if (signal.aborted) return finish(false, TOOL_CANCELLED);
  // A look that fails says nothing it could go by.
  const looked = { name: call.name, kind: toolKind, input: call.input };
  const auto = await deps.auto?.(looked).catch((): AutoMeta['auto'] => ({ asks: 'unread' }));
  if (signal.aborted) return finish(false, TOOL_CANCELLED);
  if (needsAsk(spec) || (auto !== undefined && 'asks' in auto)) {
    const answer = await deps.ask(
      {
        toolCallId: call.id,
        title: titleOf(call.name, call.input),
        kind: toolKind,
        rawInput: boundInput(call.input),
        ...(auto === undefined ? {} : { _meta: metaOf({ auto }) }),
      },
      signal,
    );
    if (answer === 'cancelled' || signal.aborted) return finish(false, TOOL_CANCELLED);
    if (answer.error !== undefined || !allowed(answer.result)) return finish(false, rejected(answer.result, auto));
    // What it remembers of a yes is a help: without it the next question comes, and nothing is lost.
    if (auto !== undefined && 'asks' in auto) await deps.auto?.allowed?.(looked).catch(() => undefined);
    if (signal.aborted) return finish(false, TOOL_CANCELLED);
  }
  // From here on the tool may have an effect: this line is on disk before it runs.
  log.emit({ kind: 'tool-start', id: call.id }, true);
  let outcome: ToolOutcome;
  try {
    outcome = await tools.call(call.name, call.input, signal);
  } catch (error) {
    outcome = { ok: false, text: signal.aborted ? TOOL_CANCELLED : `the tool failed: ${oneSentence(error)}` };
  }
  await deps.auto?.ended?.().catch(() => undefined);
  finish(outcome.ok, outcome.text, outcome.ok ? outcome.app : undefined);
}

/** Closes calls that will not run, so the model's view never has a call without a result. */
function skip(log: SessionLog, calls: readonly ToolCall[], text: string): void {
  for (const call of calls) {
    log.emit({
      kind: 'tool-call',
      id: call.id,
      name: call.name,
      toolKind: 'other',
      title: titleOf(call.name, call.input),
      input: call.input,
    });
    log.emit({ kind: 'tool-result', id: call.id, ok: false, text }, true);
  }
}

/** A failure as ONE short sentence: never a stack, never more than a line. */
function oneSentence(error: unknown): string {
  // A provider failure carries its own one-sentence text (`ProviderError.sentence`); anything else is its message, first line only.
  const sentence = (error as { sentence?: unknown } | null)?.sentence;
  const text = typeof sentence === 'string' ? sentence : error instanceof Error ? error.message : String(error);
  const line = (text.split('\n')[0] ?? '').trim();
  const bounded = line.length > 300 ? `${line.slice(0, 297)}...` : line;
  return bounded === '' ? 'it failed' : bounded;
}
