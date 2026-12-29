import type { RunnerRequestAnswer, RunnerRequestOutcome } from '@ferretry/core-ferrets/contract';
import type { Log } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import { EXTENSION_ASK_PREFIX } from './extension.ts';
import {
  type AskMode,
  type AutoSays,
  type ChatYes,
  PermissionParamsSchema,
  type PermissionParams,
} from '../../contract/index.ts';
import { MAX_CHAT_YESES, type SavedAsk, type SavedYes } from '../../contract/run.ts';
import { type AskLine, askLine, fitsRun } from './ask-line.ts';
import { allowOnce, answerTo, choiceOf, type HeldRequest, refusal, rejectOnce } from './permission.ts';
import type { SessionEvent } from './session.ts';

/**
 * THE DESK OF QUESTIONS: what an ACP runner does with the agent's `session/request_permission` while a person has not answered.
 * It holds the {@link AskLine} of one ferret, and every act on it is the same short story:
 *
 *  - the line changes in memory at once (so a second answer can never be taken for the first);
 *  - what must outlive a restart goes through `step` (the records of the event AND the new line, as ONE step; the runner's journal);
 *  - only then is the agent told, and only if what was decided still stands: while a step waits, a Stop, the end of the prompt or of
 *    the agent may have taken the question away, and then NOTHING more goes out for it (never a yes after a cancel).
 *
 * EVERY request line closes the message still merging (the event of its step flushes it), whether it is answered, refused,
 * cancelled, allowed by the launch mode or only joins the line: so the place moves behind the line and a request once handled is never
 * read again. It decides nothing about rights: "allow once" is the launch's own word, read when the request comes, never saved.
 */
export interface AskDeskPorts {
  /**
   * One step: the records `event` makes and the new line, together (`undefined` event: only the line changed). Resolves when they are
   * on the disk; on the old way, when the record is made. A rejection means nothing was committed. `own` is true only for a commit made for
   * the agent's line in hand itself (its request, or a tool's word): the place behind that line goes with it. A commit made from outside
   * (a person's tap, Stop, the end of a prompt or of an app call) says nothing, and the place is then the port's to judge.
   */
  readonly step: (event: SessionEvent | undefined, line: AskLine, own?: boolean) => Promise<void>;
  /**
   * The agent's own answer to its request `rpcId`. `true` only when it was WRITTEN to the agent: after a detach or when the agent is gone
   * nothing is written and it says `false`, and then nothing is committed that says the answer was given.
   */
  readonly respond: (rpcId: string | number, result: JsonValue) => boolean;
  readonly respondError: (rpcId: string | number, code: number, message: string) => boolean;
  /** The held request as the card shows it, masked: the runner's `holdRequest` inside its masker. */
  readonly hold: (
    rpcId: string | number,
    params: PermissionParams,
    because?: string,
    offered?: ChatYes,
  ) => Promise<HeldRequest>;
  /** Under `auto`: whether this call goes, or the sentence that says why it asks or is sent back. At once when it can be. */
  readonly auto: (toolCall: PermissionParams['toolCall']) => AutoSays | Promise<AutoSays>;
  /** What the runner knows of this agent now. */
  readonly now: () => {
    readonly at: string;
    readonly starting: boolean;
    readonly exited: boolean;
    readonly sessionId: string | undefined;
    readonly permissions: AskMode;
    /** How many extension requests (an MCP App's call) wait for the agent now. */
    readonly extensionsInFlight: number;
  };
  /** A yes nobody gave: one line in the security log (names and ids only). */
  readonly audit: (detail: { readonly requestId: string }) => void;
  /** A longer yes was given or taken back: one line in the security log (its id only, never the folder). */
  readonly auditYes: (what: 'given' | 'taken-back', id: string) => void;
  readonly newId: () => string;
  readonly log: Log;
}

/**
 * What `request()` REJECTS with when its answer to the agent was not written (a restart is letting go, or the writer is gone): nothing was
 * committed, so whoever reads the agent's lines must not move its place behind this one; the line is read again at the join.
 */
export class AnswerNotWritten extends Error {
  constructor() {
    super('The answer to an agent request was not written');
    this.name = 'AnswerNotWritten';
  }
}

/** Said when the harness's own look at a call failed. */
export const AUTO_CANNOT_SAY = 'Auto could not look at this call.';

/** The sentence said in the chat when the agent goes on with a question nobody answered. */
export const WENT_ON_WITHOUT_YES = 'The agent went on without a yes from Ferretry.';

/** Said on a card whose answer was on its way when the daemon was away: nothing is sent again by itself. */
export const NOT_SURE_ARRIVED = 'Not sure your answer arrived: answer again.';

/** How many running tools the desk remembers: a bound, never one a real turn comes near. */
const MAX_TOOLS_SEEN = 256;

const CANCELLED: JsonValue = { outcome: { outcome: 'cancelled' } };

const firstLine = (label: string): string => label.split('\n')[0] ?? label;
const isSame = (a: ChatYes, b: ChatYes): boolean => a.folder === b.folder && a.mark === b.mark;

export class AskDesk {
  #line: AskLine;
  /** The projects a person let this agent write in. They end with the agent. */
  #yeses: readonly SavedYes[];
  #tail: Promise<void> = Promise.resolve();
  /** Steps handed to the port and not yet finished. */
  #inFlight = 0;
  /** Bumped by every Stop and every end of a prompt or agent: an act that began before it must not go out after it. */
  #epoch = 0;
  /** The tools (the ferret's opaque ids) the agent has said are running: a second word of the same state is no news. */
  readonly #running = new Set<string>();
  /** The tools whose first `in_progress` came while a question about them was open: the agent may have gone on without a yes. */
  readonly #noted = new Set<string>();
  /** The tools whose card had an answer on its way when the daemon came back (this life only). */
  readonly #unsure = new Set<string>();
  /** A tool that finished while no question about it was open, with when (a counter): a question still being made may have lost the race. */
  readonly #finished = new Map<string, { readonly at: number; readonly status: 'completed' | 'failed' }>();
  #clock = 0;

  constructor(
    private readonly ports: AskDeskPorts,
    saved: readonly SavedAsk[] = [],
    yeses: readonly SavedYes[] = [],
  ) {
    this.#line = askLine(saved);
    this.#yeses = yeses;
  }

  /** The question the person sees now, or none. */
  get head(): HeldRequest | undefined {
    return this.#line.head?.request;
  }

  /** The open questions in order (the run file). */
  all(): readonly SavedAsk[] {
    return this.#line.all();
  }

  /** The longer yeses that count now (the run file, and the place where they are taken back). None while the setting is not Auto. */
  get yeses(): readonly SavedYes[] {
    return this.#yeses;
  }

  /** The person takes one back: what waits is still asked, what already runs goes on, and the next command asks again. */
  async takeBack(id: string): Promise<boolean> {
    const left = this.#yeses.filter(each => each.id !== id);
    if (left.length === this.#yeses.length) return false;
    // At once, before it is saved: a command that comes meanwhile asks.
    this.#yeses = left;
    this.ports.auditYes('taken-back', id);
    await this.#commit(undefined, this.#line);
    return true;
  }

  /** The setting is not Auto any more: a longer yes was one to Auto, and does not come back with it. */
  dropYeses(): void {
    if (this.#yeses.length === 0) return;
    for (const { id } of this.#yeses) this.ports.auditYes('taken-back', id);
    this.#yeses = [];
    this.#later(undefined, this.#line);
  }

  /**
   * After a join: whether the head's answer was on its way (the card says "not sure your answer arrived"), then answerable again.
   * The tool of that card is remembered: when it goes on, that is the agent going on after OUR answer, never a yes nobody gave.
   * A question an MCP App's call caused leaves the line (answered cancelled): that call ended with the daemon it was made to.
   */
  reopen(): boolean {
    const head = this.#line.head;
    const unsure = head?.answering === true;
    if (unsure && head !== undefined) this.#unsure.add(head.request.toolKey);
    // After a join nobody knows which tools ran before: a repeated `in_progress` of an open card's tool is no news, so it is not noted.
    for (const open of this.#line.all())
      if (this.#running.size < MAX_TOOLS_SEEN) this.#running.add(open.request.toolKey);
    this.#line = this.#line.reopen(NOT_SURE_ARRIVED);
    // The app call that caused a question died with the old daemon: nobody waits for that card any more.
    this.extensionEnded();
    return unsure;
  }

  /** Resolves when everything handed to `step` so far is committed. */
  settled(): Promise<void> {
    return this.#tail;
  }

  /** An answer to the agent that was not written is not an answer: the request rejects, nothing is committed behind it. */
  #written(ok: boolean): void {
    if (!ok) throw new AnswerNotWritten();
  }

  /**
   * One step, in order. With nothing in flight the port is called AT ONCE, inside the call that changed the line: whoever gathers the
   * steps of one line of the agent's output (the journal's one commit per line) then has this change with the line's own records, and a
   * word that closes a card never lands a commit behind the place that was saved for its line.
   */
  #commit(event: SessionEvent | undefined, line: AskLine, own = false): Promise<void> {
    let done: Promise<void>;
    if (this.#inFlight === 0) {
      try {
        done = this.ports.step(event, line, own);
      } catch (error) {
        done = Promise.reject(error);
      }
    } else done = this.#tail.then(() => this.ports.step(event, line, own));
    this.#inFlight += 1;
    const finished = (): void => {
      this.#inFlight -= 1;
    };
    this.#tail = done.then(finished, finished);
    return done;
  }

  /** A step nobody waits for: a failure is the journal's to say, never the agent's. */
  #later(event: SessionEvent | undefined, line: AskLine, own = false): void {
    void this.#commit(event, line, own).catch(() => undefined);
  }

  /**
   * One request of the agent to its client. The sync part decides nothing on the disk; everything after it is chained in order. The
   * promise resolves when the request is handled and its step is saved: a reader that moves its place behind a question line waits for it.
   * It rejects ONLY with {@link AnswerNotWritten}: the answer was not written, nothing was committed, and that line must be read again.
   */
  request(id: string | number, method: string, params: unknown): Promise<void> {
    if (method !== 'session/request_permission') {
      if (!this.ports.respondError(id, -32601, 'method not found')) return Promise.reject(new AnswerNotWritten());
      return Promise.resolve();
    }
    const parsed = PermissionParamsSchema.safeParse(params);
    const state = this.ports.now();
    // Not while the handshake is open: the session id is set early (so a resumed agent's re-sends are placed), but nothing can be asked
    // of the person yet. The agent is told no and goes on to answer the handshake.
    if (state.starting || !parsed.success || parsed.data.sessionId !== state.sessionId) {
      // Written first; not written (a restart is letting go) = nothing is committed, so the line is read again after the join.
      if (!this.ports.respondError(id, -32602, 'invalid params')) return Promise.reject(new AnswerNotWritten());
      return this.#commit({ t: 'closed', at: state.at }, this.#line, true).catch(() => undefined);
    }
    return this.#handle(id, parsed.data).catch(error => {
      if (error instanceof AnswerNotWritten) throw error;
      this.ports.log.warn('an ACP permission request could not be handled', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
    });
  }

  async #handle(id: string | number, params: PermissionParams): Promise<void> {
    const epoch = this.#epoch;
    const arrived = this.#clock;
    const { at, permissions } = this.ports.now();
    const toolTitle = params.toolCall.title ?? params.toolCall.kind ?? 'tool call';
    // An ask the agent makes FOR an extension request (an MCP App's call) carries the extension prefix on its tool call id: the person said
    // yes to a sheet, not the ferret, so Auto has no word in it.
    const forExtension = params.toolCall.toolCallId.startsWith(EXTENSION_ASK_PREFIX);
    if (permissions !== 'auto') this.dropYeses();
    const looked = permissions === 'auto' && !forExtension ? this.#look(params) : undefined;
    const says = looked instanceof Promise ? await looked : looked;
    const chat = says !== undefined && 'asks' in says ? says.chat : undefined;
    // Compared with what the daemon itself saw there just now; read after the look, so one taken back meanwhile counts no more.
    const isLet = chat !== undefined && this.#yeses.some(each => isSame(each, chat));
    const goes = permissions === 'allow-once' || isLet || (says !== undefined && 'goes' in says);
    const why = says !== undefined && 'refuses' in says ? says.refuses : undefined;
    const no = why === undefined ? undefined : rejectOnce(params);
    if (looked instanceof Promise && (goes || no !== undefined) && (await this.#over(id, epoch))) return;
    if (why !== undefined && no !== undefined) {
      // Nothing here is for a person to decide: the ferret is told how to go on, and that sentence stands with the call in the chat.
      this.#written(this.ports.respond(id, refusal(no, why)));
      this.ports.log.info('an ACP request was sent back to its ferret by Auto');
      await this.#commit({ t: 'closed', at }, this.#line, true);
      return;
    }
    const chosen = goes ? allowOnce(params) : undefined;
    if (chosen !== undefined) {
      // The agent's one-time allow, taken because the launch said so: never an `always`, and written down that it was.
      const option = params.options.find(candidate => candidate.optionId === chosen);
      // The answer goes first and at once (nothing can come between the request and it: no Stop), and only a WRITTEN answer is recorded:
      // not written (a restart is letting go) = no commit, so the line is read again after the join and allowed then.
      this.#written(this.ports.respond(id, { outcome: { outcome: 'selected', optionId: chosen } }));
      this.ports.log.info(
        permissions === 'auto'
          ? 'an ACP request was allowed once by Auto'
          : 'an ACP request was allowed once by the launch mode',
      );
      await this.#commit(
        { t: 'chose', at, tool: toolTitle, label: option?.name ?? chosen, auto: true },
        this.#line,
        true,
      );
      return;
    }
    const held = await this.ports.hold(
      id,
      params,
      says !== undefined && 'asks' in says ? says.asks : why,
      this.#yeses.length < MAX_CHAT_YESES ? chat : undefined,
    );
    const now = this.ports.now();
    if (now.exited) return;
    if (this.#epoch !== epoch || (forExtension && now.extensionsInFlight === 0)) {
      // A Stop came while the card was being made, or the request this ask belonged to already ended: nobody is asked.
      this.#written(this.ports.respond(id, CANCELLED));
      await this.#commit({ t: 'closed', at: now.at }, this.#line, true);
      return;
    }
    const early = this.#finished.get(held.toolKey);
    if (early !== undefined && early.at > arrived) {
      // The tool finished while the card was still being made: the agent went on before it could be asked, so nobody is asked now.
      this.#written(this.ports.respond(id, CANCELLED));
      if (early.status === 'completed') {
        this.ports.audit({ requestId: held.requestId });
        this.ports.log.warn('an ACP agent went on without a yes from Ferretry');
        await this.#commit({ t: 'error', at: now.at, message: WENT_ON_WITHOUT_YES }, this.#line, true);
      } else await this.#commit({ t: 'closed', at: now.at }, this.#line, true);
      return;
    }
    if (!fitsRun(held)) {
      // A question the run file could not keep is refused here, never held: a run that does not fit would wait for ever.
      this.ports.log.warn('an ACP permission request was refused: it does not fit what a run keeps');
      this.#written(this.ports.respondError(id, -32602, 'invalid params'));
      await this.#commit({ t: 'closed', at: now.at }, this.#line, true);
      return;
    }
    const next = this.#line.add({ request: held, forExtension, answering: false });
    if (next === 'known') {
      await this.#commit({ t: 'closed', at: now.at }, this.#line, true);
      return;
    }
    if (next === 'full') {
      // Sixteen wait already: this one gets the answer a malformed one does, never silence.
      this.#written(this.ports.respondError(id, -32602, 'invalid params'));
      await this.#commit({ t: 'closed', at: now.at }, this.#line, true);
      return;
    }
    this.#line = next;
    await this.#commit(
      { t: 'asked', at: now.at, tool: held.toolTitle, labels: held.choices.map(choice => firstLine(choice.label)) },
      next,
      true,
    );
  }

  /** What Auto says of the call; a look that fails asks. */
  #look(params: PermissionParams): AutoSays | Promise<AutoSays> {
    const failed = (): AutoSays => ({ asks: AUTO_CANNOT_SAY });
    try {
      const says = this.ports.auto(params.toolCall);
      return says instanceof Promise ? says.catch(failed) : says;
    } catch {
      return failed();
    }
  }

  /** Whether the question is over since it came (the agent is gone, or a Stop came): then nobody says yes to it any more. */
  async #over(id: string | number, epoch: number): Promise<boolean> {
    const now = this.ports.now();
    if (now.exited) return true;
    if (this.#epoch === epoch) return false;
    this.#written(this.ports.respond(id, CANCELLED));
    await this.#commit({ t: 'closed', at: now.at }, this.#line, true);
    return true;
  }

  /**
   * A person's answer to the card `requestId`. Only the head can be answered, once; the answer goes out only after "an answer is on its
   * way" is saved, and only if the card is still there and still marked after the save: a Stop, the end of the extension request that
   * caused it, the end of the prompt or of the agent, or a word of the tool may have taken it away meanwhile, and then nothing is sent
   * and nothing is recorded (`gone`).
   */
  async answer(requestId: string, answer: RunnerRequestAnswer): Promise<RunnerRequestOutcome> {
    const head = this.#line.head?.request;
    if (head === undefined || head.requestId !== requestId) return 'gone';
    const choice = choiceOf(head, answer);
    if (choice === 'invalid_choice') return 'invalid_choice';
    const marked = this.#line.answering(requestId);
    if (marked === 'gone') return 'gone';
    this.#line = marked;
    try {
      await this.#commit(undefined, marked);
    } catch (error) {
      // Nothing is saved, so nothing is sent: the card stays and can be answered again, whatever joined the line meanwhile.
      if (this.#line.head?.request.requestId === requestId) this.#line = this.#line.reopen();
      throw error;
    }
    const still = this.#line.head;
    if (still === undefined || still.request.requestId !== requestId || !still.answering) return 'gone';
    // Only a WRITTEN answer settles the card: after a detach nothing was written, so "answering" stays saved and the join says "not sure".
    if (!this.ports.respond(head.rpcId, answerTo(head, choice))) {
      // Surely not written (the agent is gone or the daemon is letting go): in memory the card can be tapped again; what is saved still
      // says "answering", so a join says "not sure your answer arrived".
      if (this.#line.head?.request.requestId === requestId) this.#line = this.#line.reopen();
      return 'gone';
    }
    this.#unsure.delete(head.toolKey);
    const after = this.#line.settle(requestId);
    this.#line = after;
    if (choice.kind === 'option' && choice.chat === true && head.chat !== undefined) this.#give(head.chat);
    await this.#commit(
      // One line in the chat: a longer yes is written there without the folder under it.
      {
        t: 'chose',
        at: this.ports.now().at,
        tool: head.toolTitle,
        label: firstLine(choice.label),
        auto: false,
      },
      after,
    );
    if (choice.kind === 'option' && choice.chat === true && head.chat !== undefined) await this.#answerSame(head.chat);
    return 'answered';
  }

  #give(chat: ChatYes): void {
    if (this.#yeses.length >= MAX_CHAT_YESES || this.#yeses.some(each => isSame(each, chat))) return;
    const id = this.ports.newId();
    this.#yeses = [...this.#yeses, { ...chat, id }];
    this.ports.auditYes('given', id);
  }

  /** What waits for this very yes is answered by it too, so its card goes on every device. */
  async #answerSame(chat: ChatYes): Promise<void> {
    for (const { request, answering } of this.#line.all()) {
      if (answering || request.chat === undefined || !isSame(request.chat, chat)) continue;
      if (!this.#yeses.some(each => isSame(each, chat))) return;
      const once = request.choices.find(choice => choice.kind === 'option' && choice.mapped === 'allow');
      if (once === undefined || !this.ports.respond(request.rpcId, answerTo(request, once))) continue;
      this.#line = this.#line.settle(request.requestId);
      await this.#commit(
        { t: 'chose', at: this.ports.now().at, tool: request.toolTitle, label: once.label, auto: true },
        this.#line,
      );
    }
  }

  /** Stop and interrupt: every open question is answered cancelled, in order, and the line is empty. The answers go out now. */
  cancelAll(): void {
    this.#epoch += 1;
    this.#unsure.clear();
    const open = this.#line.all();
    if (open.length === 0) return;
    for (const ask of open) this.ports.respond(ask.request.rpcId, CANCELLED);
    this.#line = this.#line.clear();
    this.#later({ t: 'closed', at: this.ports.now().at }, this.#line);
  }

  /** The end of the prompt or of the agent: nobody is left to answer, so every question leaves the line, unanswered. */
  closeAll(): void {
    this.#epoch += 1;
    this.#running.clear();
    this.#noted.clear();
    this.#unsure.clear();
    this.#finished.clear();
    if (this.#line.length === 0) return;
    this.#line = this.#line.clear();
    this.#later(undefined, this.#line);
  }

  /** The last extension request ended: the questions it caused are answered cancelled and leave the line. */
  extensionEnded(): void {
    const mine = this.#line.all().filter(ask => ask.forExtension);
    if (mine.length === 0 || this.ports.now().extensionsInFlight > 0) return;
    for (const ask of mine) {
      this.ports.respond(ask.request.rpcId, CANCELLED);
      this.#line = this.#line.settle(ask.request.requestId);
    }
    this.#later(undefined, this.#line);
  }

  /**
   * A word of a tool (`toolKey`, the ferret's own opaque id) with its state.
   *
   *  - `in_progress` closes NOTHING: an agent may say it before it asks and again while it waits. Only the first one that comes while a
   *    question about the tool is open is noted (the agent may have gone on without a yes).
   *  - `completed` with the question still open: the agent went on without a yes from Ferretry (a yes written into its input by
   *    something else): one line in the security log, one in the chat, the card closes.
   *  - `failed`: the card closes; the alarm only when `in_progress` was noted first, else the agent gave up by itself and nothing is said.
   *  - When OUR answer was on its way before a restart (`reopen`), the tool going on is the agent going on after it: the card closes
   *    quietly and nothing is sent. Any other card that closes this way is answered cancelled, never a yes, so nobody waits for ever.
   */
  wentOn(toolKey: string, status: string | undefined): void {
    const ask = this.#line.all().find(open => open.request.toolKey === toolKey);
    if (status === 'in_progress') {
      if (ask !== undefined && !this.#running.has(toolKey)) this.#noted.add(toolKey);
      if (this.#running.size < MAX_TOOLS_SEEN) this.#running.add(toolKey);
      return;
    }
    if (status !== 'completed' && status !== 'failed') return;
    if (ask === undefined) {
      this.#clock += 1;
      if (this.#finished.size >= MAX_TOOLS_SEEN) this.#finished.clear();
      this.#finished.set(toolKey, { at: this.#clock, status });
      return;
    }
    this.#line = this.#line.settle(ask.request.requestId);
    // An answer that is only SAVED has not gone out yet (it goes after the save, and only if the card is still there): a tool that goes
    // on meanwhile was not given our yes. Only a card whose answer was on its way when the daemon came back may have had it.
    const ours = this.#unsure.delete(toolKey);
    if (!ours) this.ports.respond(ask.request.rpcId, CANCELLED);
    const forged = !ours && (status === 'completed' || this.#noted.has(toolKey));
    this.#noted.delete(toolKey);
    if (!forged) {
      this.#later(undefined, this.#line, true);
      return;
    }
    this.ports.audit({ requestId: ask.request.requestId });
    this.ports.log.warn('an ACP agent went on without a yes from Ferretry');
    this.#later({ t: 'error', at: this.ports.now().at, message: WENT_ON_WITHOUT_YES }, this.#line, true);
  }
}
