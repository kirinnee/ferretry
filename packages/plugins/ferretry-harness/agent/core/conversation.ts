/**
 * What a session's journal adds up to: the model's view of the conversation and which tool calls are still open. The same
 * `apply` runs for a live event and for every event a resume replays, so a resumed session cannot differ from the one that
 * was running. Mutable by design (one per session; a copy per event would make a long session quadratic).
 */
import type { EventBody, JournalEvent } from './events.ts';
import { type AppRef, AppRefSchema, type ModelMessage, type ToolKind, type Usage } from '../../contract/index.ts';

/** What a session has spent, as its provider reported it (never estimated). */
export interface SpendTotals {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  costUsd: number;
}

/** One tool call the model made. `id` is the core's own (unique per session; a provider's id is kept when it is unused). */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  /** Why the provider says this call must not run (its arguments never parsed). */
  readonly invalid?: string;
}

type CallPhase = 'unannounced' | 'announced' | 'started';

export interface OpenCall {
  readonly call: ToolCall;
  phase: CallPhase;
  /** The kind the chat was told, when it was announced. */
  toolKind?: ToolKind;
}

export const INTERRUPTED_RESULT = 'interrupted — result unknown';
export const NOT_RUN_RESULT = 'not run — the session was interrupted before this tool started';

export class Conversation {
  #messages: ModelMessage[] = [];
  readonly #ids = new Set<string>();
  readonly #open = new Map<string, OpenCall>();
  /** The MCP Apps this session's tool results named, by the SHA-256 of their HTML (rebuilt from the journal on a resume). */
  readonly #apps = new Map<string, AppRef>();
  #turns = 0;
  #started = 0;
  #lastUsage: Usage | undefined;
  readonly #totals: SpendTotals = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0 };
  #turnOpen = false;
  #lastSeq = 0;

  apply(event: JournalEvent): void {
    this.#lastSeq = event.seq;
    switch (event.kind) {
      case 'user':
        this.#messages.push({ role: 'user', content: event.text });
        return;
      case 'assistant': {
        this.#messages.push({ role: 'assistant', parts: structuredClone(event.parts) as never });
        for (const part of event.parts) {
          if (part.type !== 'tool-call') continue;
          this.#ids.add(part.id);
          this.#open.set(part.id, { call: { id: part.id, name: part.name, input: part.input }, phase: 'unannounced' });
        }
        return;
      }
      case 'tool-call': {
        const entry = this.#open.get(event.id);
        if (entry !== undefined) {
          entry.phase = 'announced';
          entry.toolKind = event.toolKind;
        }
        return;
      }
      case 'tool-start': {
        const entry = this.#open.get(event.id);
        if (entry !== undefined) entry.phase = 'started';
        return;
      }
      case 'tool-result': {
        const entry = this.#open.get(event.id);
        if (entry === undefined) return;
        this.#open.delete(event.id);
        const app = AppRefSchema.safeParse(event.app);
        if (app.success) this.#apps.set(app.data.sha256, app.data);
        this.#messages.push({
          role: 'tool',
          callId: event.id,
          text: event.text,
          ...(event.ok ? {} : { isError: true }),
        });
        return;
      }
      case 'history':
        this.#messages = [...this.#messages.slice(0, event.keep), ...(structuredClone(event.append) as never[])];
        return;
      case 'usage': {
        this.#lastUsage = {
          input: event.inputTokens,
          output: event.outputTokens,
          cacheRead: event.cacheRead ?? 0,
          cacheWrite: event.cacheWrite ?? 0,
          ...(event.costUsd === undefined ? {} : { costUsd: event.costUsd }),
        };
        this.#totals.inputTokens += event.inputTokens;
        this.#totals.outputTokens += event.outputTokens;
        this.#totals.cachedInputTokens += event.cacheRead ?? 0;
        this.#totals.costUsd += event.costUsd ?? 0;
        return;
      }
      case 'turn':
        if (event.state === 'started') {
          this.#turnOpen = true;
          this.#started += 1;
        } else {
          this.#turnOpen = false;
          this.#turns += 1;
        }
        return;
      default:
        return;
    }
  }

  /** The app this session showed under that hash, or `undefined`: what binds an app's call to the session (and its permission mode) that made it. */
  appOf(sha256: string): AppRef | undefined {
    return this.#apps.get(sha256);
  }

  get lastSeq(): number {
    return this.#lastSeq;
  }

  /** 1-based count of the turns begun so far (the one running, while one is). */
  get turn(): number {
    return this.#started;
  }

  /** The last model call's usage, and the size of its context (the whole prompt the provider counted). */
  get lastUsage(): Usage | undefined {
    return this.#lastUsage;
  }

  get totals(): Readonly<SpendTotals> {
    return this.#totals;
  }

  get turnOpen(): boolean {
    return this.#turnOpen;
  }

  /** The model's view now. */
  get messages(): readonly ModelMessage[] {
    return this.#messages;
  }

  /** Whether a call of this session already has this id (a provider may reuse its own). */
  hasCallId(id: string): boolean {
    return this.#ids.has(id);
  }

  /** Every call whose result is not yet in the journal, in the order the model made them. */
  unfinished(): readonly OpenCall[] {
    return [...this.#open.values()];
  }

  /**
   * What a resume must append so nothing stays open: a started tool is closed `interrupted — result unknown` and a tool that never
   * started `not run`. NEVER by running it. A turn left open is ended `cancelled`, marked interrupted.
   */
  closing(titleOf: (call: ToolCall) => string): readonly EventBody[] {
    const bodies: EventBody[] = [];
    for (const entry of this.#open.values()) {
      const { call } = entry;
      if (entry.phase === 'unannounced')
        bodies.push({
          kind: 'tool-call',
          id: call.id,
          name: call.name,
          toolKind: 'other',
          title: titleOf(call),
          input: call.input,
        });
      bodies.push({
        kind: 'tool-result',
        id: call.id,
        ok: false,
        text: entry.phase === 'started' ? INTERRUPTED_RESULT : NOT_RUN_RESULT,
        interrupted: true,
      });
    }
    if (this.#turnOpen) bodies.push({ kind: 'turn', state: 'ended', stopReason: 'cancelled', interrupted: true });
    return bodies;
  }
}
