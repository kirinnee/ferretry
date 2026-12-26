import type { RunnerRequestAnswer, RunnerRequestOutcome } from '@ferretry/core-ferrets/contract';
import type { Log } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import { EXTENSION_ASK_PREFIX } from './extension.ts';
import { PermissionParamsSchema, type PermissionParams } from '../../contract/index.ts';
import type { SavedAsk } from '../../contract/run.ts';
import { type AskLine, askLine, fitsRun } from './ask-line.ts';
import { allowOnce, choiceOf, type HeldRequest, outcomeOf } from './permission.ts';
import type { SessionEvent } from './session.ts';

/**
 * THE DESK OF QUESTIONS: what an ACP runner does with the agent's `session/request_permission` while a person has not answered.
 * It holds the {@link AskLine} of one ferret, and every act on it is the same short story:
 *
 *  - the line changes in memory at once (so a second answer can never be taken for the first);
 *  - what must outlive a restart goes through `step` (the records of the event AND the new line, as ONE step; the runner's journal);
 *  - only then is the agent told, so a crash between the two is found again at the join and never answered twice.
 *
 * EVERY request line closes the message still merging (the event of its step flushes it), whether it is answered, refused,
 * cancelled, allowed by the launch mode or only joins the line: so the place moves behind the line and a request once handled is never
 * read again. It decides nothing about rights: "allow once" is the launch's own word, read when the request comes, never saved.
 */
export interface AskDeskPorts {
  /**
   * One step: the records `event` makes and the new line, together (`undefined` event: only the line changed). Resolves when they are
   * on the disk; on the old way, when the record is made. A rejection means nothing was committed.
   */
  readonly step: (event: SessionEvent | undefined, line: AskLine) => Promise<void>;
  /** The agent's own answer to its request `rpcId` (a no-op when the agent is gone). */
  readonly respond: (rpcId: string | number, result: JsonValue) => void;
  readonly respondError: (rpcId: string | number, code: number, message: string) => void;
  /** The held request as the card shows it, masked: the runner's `holdRequest` inside its masker. */
  readonly hold: (rpcId: string | number, params: PermissionParams) => Promise<HeldRequest>;
  /** What the runner knows of this agent now. */
  readonly now: () => {
    readonly at: string;
    readonly starting: boolean;
    readonly exited: boolean;
    readonly sessionId: string | undefined;
    readonly permissions: 'ask' | 'allow-once';
    /** How many extension requests (an MCP App's call) wait for the agent now. */
    readonly extensionsInFlight: number;
  };
  /** A yes nobody gave: one line in the security log (names and ids only). */
  readonly audit: (detail: { readonly requestId: string }) => void;
  readonly log: Log;
}

/** The sentence said in the chat when the agent goes on with a question nobody answered. */
export const WENT_ON_WITHOUT_YES = 'The agent went on without a yes from Ferretry.';

/** Said on a card whose answer was on its way when the daemon was away: nothing is sent again by itself. */
export const NOT_SURE_ARRIVED = 'Not sure your answer arrived: answer again.';

/** The tool states that mean a tool is running or done: the agent has gone on with it. `pending` is it still waiting. */
const GONE_ON: ReadonlySet<string> = new Set(['in_progress', 'completed', 'failed']);

const CANCELLED: JsonValue = { outcome: { outcome: 'cancelled' } };

export class AskDesk {
  #line: AskLine;
  #tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly ports: AskDeskPorts,
    saved: readonly SavedAsk[] = [],
  ) {
    this.#line = askLine(saved);
  }

  /** The question the person sees now, or none. */
  get head(): HeldRequest | undefined {
    return this.#line.head?.request;
  }

  /** The open questions in order (the run file). */
  all(): readonly SavedAsk[] {
    return this.#line.all();
  }

  /** After a join: whether the head's answer was on its way (the card says "not sure your answer arrived"), then answerable again. */
  reopen(): boolean {
    const unsure = this.#line.head?.answering === true;
    this.#line = this.#line.reopen(NOT_SURE_ARRIVED);
    return unsure;
  }

  /** Resolves when everything handed to `step` so far is committed. */
  settled(): Promise<void> {
    return this.#tail;
  }

  #commit(event: SessionEvent | undefined, line: AskLine): Promise<void> {
    const done = this.#tail.then(() => this.ports.step(event, line));
    this.#tail = done.catch(() => undefined);
    return done;
  }

  /** One request of the agent to its client. The sync part decides nothing on the disk; everything after it is chained in order. Resolves when it is handled and on the disk: a reader that moves its place behind the request line waits for it. */
  request(id: string | number, method: string, params: unknown): Promise<void> {
    if (method !== 'session/request_permission') {
      this.ports.respondError(id, -32601, 'method not found');
      return Promise.resolve();
    }
    const parsed = PermissionParamsSchema.safeParse(params);
    const state = this.ports.now();
    // Not while the handshake is open: the session id is set early (so a resumed agent's re-sends are placed), but nothing can be asked
    // of the person yet. The agent is told no and goes on to answer the handshake.
    if (state.starting || !parsed.success || parsed.data.sessionId !== state.sessionId) {
      this.ports.respondError(id, -32602, 'invalid params');
      return this.#commit({ t: 'closed', at: state.at }, this.#line).catch(() => undefined);
    }
    return this.#handle(id, parsed.data).catch(error => {
      this.ports.log.warn('an ACP permission request could not be handled', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
    });
  }

  async #handle(id: string | number, params: PermissionParams): Promise<void> {
    const { at, permissions } = this.ports.now();
    const toolTitle = params.toolCall.title ?? params.toolCall.kind ?? 'tool call';
    const chosen = permissions === 'allow-once' ? allowOnce(params) : undefined;
    if (chosen !== undefined) {
      // The agent's one-time allow, taken because the launch said so: never an `always`, and written down that it was.
      const option = params.options.find(candidate => candidate.optionId === chosen);
      await this.#commit({ t: 'chose', at, tool: toolTitle, label: option?.name ?? chosen, auto: true }, this.#line);
      this.ports.respond(id, { outcome: { outcome: 'selected', optionId: chosen } });
      this.ports.log.info('an ACP request was allowed once by the launch mode');
      return;
    }
    // An ask the agent makes FOR an extension request (an MCP App's call) carries the extension prefix on its tool call id.
    const forExtension = params.toolCall.toolCallId.startsWith(EXTENSION_ASK_PREFIX);
    const held = await this.ports.hold(id, params);
    const now = this.ports.now();
    if (now.exited) return;
    if (forExtension && now.extensionsInFlight === 0) {
      // The request this ask belonged to already ended: nobody is waiting for the answer, so nobody is asked.
      await this.#commit({ t: 'closed', at: now.at }, this.#line);
      this.ports.respond(id, CANCELLED);
      return;
    }
    if (!fitsRun(held)) {
      // A question the run file could not keep is refused here, never held: a run that does not fit would wait for ever.
      this.ports.log.warn('an ACP permission request was refused: it does not fit what a run keeps');
      await this.#commit({ t: 'closed', at: now.at }, this.#line);
      this.ports.respondError(id, -32602, 'invalid params');
      return;
    }
    const next = this.#line.add({ request: held, forExtension, answering: false });
    if (next === 'known') {
      await this.#commit({ t: 'closed', at: now.at }, this.#line);
      return;
    }
    if (next === 'full') {
      // Sixteen wait already: this one gets the answer a malformed one does, never silence.
      await this.#commit({ t: 'closed', at: now.at }, this.#line);
      this.ports.respondError(id, -32602, 'invalid params');
      return;
    }
    this.#line = next;
    await this.#commit(
      { t: 'asked', at: now.at, tool: held.toolTitle, labels: held.choices.map(choice => choice.label) },
      next,
    );
  }

  /** A person's answer to the card `requestId`. Only the head can be answered, once; the answer goes out only after "an answer is on its way" is saved. */
  async answer(requestId: string, answer: RunnerRequestAnswer): Promise<RunnerRequestOutcome> {
    const head = this.#line.head?.request;
    if (head === undefined || head.requestId !== requestId) return 'gone';
    const choice = choiceOf(head, answer);
    if (choice === 'invalid_choice') return 'invalid_choice';
    const before = this.#line;
    const marked = before.answering(requestId);
    if (marked === 'gone') return 'gone';
    this.#line = marked;
    try {
      await this.#commit(undefined, marked);
    } catch (error) {
      // Nothing is saved, so nothing is sent: the card stays and can be answered again.
      if (this.#line === marked) this.#line = before;
      throw error;
    }
    this.ports.respond(head.rpcId, outcomeOf(choice));
    const after = this.#line.settle(requestId);
    this.#line = after;
    await this.#commit(
      { t: 'chose', at: this.ports.now().at, tool: head.toolTitle, label: choice.label, auto: false },
      after,
    );
    return 'answered';
  }

  /** Stop and interrupt: every open question is answered cancelled, in order, and the line is empty. The answers go out now. */
  cancelAll(): void {
    const open = this.#line.all();
    if (open.length === 0) return;
    for (const ask of open) this.ports.respond(ask.request.rpcId, CANCELLED);
    this.#line = this.#line.clear();
    void this.#commit({ t: 'closed', at: this.ports.now().at }, this.#line).catch(() => undefined);
  }

  /** The end of the prompt or of the agent: nobody is left to answer, so every question leaves the line, unanswered. */
  closeAll(): void {
    if (this.#line.length === 0) return;
    this.#line = this.#line.clear();
    void this.#commit(undefined, this.#line).catch(() => undefined);
  }

  /** The last extension request ended: the questions it caused are answered cancelled and leave the line. */
  extensionEnded(): void {
    const mine = this.#line.all().filter(ask => ask.forExtension);
    if (mine.length === 0 || this.ports.now().extensionsInFlight > 0) return;
    for (const ask of mine) {
      this.ports.respond(ask.request.rpcId, CANCELLED);
      this.#line = this.#line.settle(ask.request.requestId);
    }
    void this.#commit(undefined, this.#line).catch(() => undefined);
  }

  /**
   * A word of a tool (`toolKey`, the ferret's own opaque id) with its state. When a question about that tool is still open and no answer
   * of ours is on its way, the agent went on without a yes from Ferretry (a yes written into its input by something else): one line in
   * the security log, one in the chat, and the card closes. When our answer WAS on its way (this life or the one before), this is the
   * agent going on after it, and nothing is said.
   */
  wentOn(toolKey: string, status: string | undefined): void {
    if (status === undefined || !GONE_ON.has(status)) return;
    const ask = this.#line.all().find(open => open.request.toolKey === toolKey);
    if (ask === undefined) return;
    this.#line = this.#line.settle(ask.request.requestId);
    if (ask.answering) {
      void this.#commit(undefined, this.#line).catch(() => undefined);
      return;
    }
    this.ports.audit({ requestId: ask.request.requestId });
    this.ports.log.warn('an ACP agent went on without a yes from Ferretry');
    void this.#commit({ t: 'error', at: this.ports.now().at, message: WENT_ON_WITHOUT_YES }, this.#line).catch(
      () => undefined,
    );
  }
}
