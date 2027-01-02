/**
 * THE ANSWERS THIS DEVICE GIVES (G1): one outbox, one store, one sender. An answer is hidden from every list at once (the
 * optimistic part), kept on this device under its request id, sent through the daemon's existing answer route, and shown as
 * "Sent" when the daemon has it. A refusal puts the ask back where it was, with the daemon's own words.
 *
 * A PRESS NEVER WAITS FOR THE MACHINE (Kirin, 2026-12-25: "it should be instant"): {@link AgendaAnswers.post} is done as soon as the
 * answer is on this device, so the screen goes on to the next item. What follows needs no screen and outlives a reload: a yes forgets the
 * words that were kept for it, a no puts the item back into the lists with those words and the machine's sentence.
 *
 * Exactly once is the outbox's and the daemon's: the request id is minted ONCE per answer, every resend carries it, and the
 * daemon answers a repeat from its first result.
 */

import { type ItemAct, MACHINE_AGENDA_ID, type ReplyItem } from '@ferretry/core-asks/contract/v2';
import {
  AgendaOutbox,
  type AgendaOutboxBackend,
  type AgendaOutboxEntry,
  type AgendaOutboxOptions,
  type AgendaOutboxRefusal,
  type AgendaOutboxRequest,
  type AgendaOutboxSubmit,
  type LandedStore,
  MAY_HAVE_APPLIED,
  MemoryAgendaOutboxBackend,
  SETTLED_ELSEWHERE,
  TAKEN_BACK,
} from '../features/outbox/agenda-outbox.ts';
import { DeviceReplies } from '../features/outbox/device-replies.ts';
import { browserAgendaOutboxBackend } from '../features/outbox/agenda-outbox-storage.ts';
import type { AskRow } from '../../contract/index.ts';
import { forgetKept, peekKept, putKept } from '../hooks/use-kept.ts';
import { type AgendaCall, agendaCall, DaemonResponseError, requestIdHeaders } from './agenda-call.ts';
import { type AgendaRoundReply, lastRoundOf, readAgendaRound, withMatch } from './agenda-round.ts';
import { closedSentence, notCountedFacts } from './change-words.ts';
import { dismissNotCounted, type NotCounted, tellNotCounted } from '../shell.ts';
import { type AnswerBody, boardOf, carriesWords, ferretOf } from './ask-answer.ts';
import type { AskStore } from './ask-store.ts';
import { closedItems } from './closed-items.ts';
import type { DaemonId } from './machine.ts';
import type { GivenReply } from './with-ferret.ts';
import { type RoundAsRead, toldOfAnswer, toldOfItemAct, toldOfMore, toldOfWords } from './told-reply.ts';
import { AGENDA_ANSWER, MACHINE_AGENDA_ACT, SESSION_AGENDA_ACT } from './agenda-wire.ts';

/** How an answer ended for the screen that gave it; `undone`: the owner took it back before it was sent. */
export type AnswerOutcome = 'sent' | 'maybe' | 'undone';

/** What came of an answer, in the machine's one line for who gave it ("Started: Wren"), when it has one. */
const didOf = (answer: unknown): string | undefined => {
  const did = typeof answer === 'object' && answer !== null && 'did' in answer ? answer.did : undefined;
  return typeof did === 'string' && did !== '' ? did : undefined;
};

/** The Undo of an answer that waits a few seconds on this device. */
interface AnswerUndo {
  /** Takes it back: the item, its words and its picks are where they were. Rejects, in words, when it is too late. */
  readonly run: () => Promise<void>;
  /** Whether it can still be taken back; `subscribe` tells when that changes. */
  readonly open: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

/** An answer that is on this device: the screen that gave it may go on. */
export interface PostedAnswer {
  /** `false`: this browser keeps nothing, so the answer goes out only while the page stays, and the screen waits for `outcome`. */
  readonly kept: boolean;
  /** How it ended. A refusal rejects with the machine's words; nobody has to listen, for the item is put back by itself. */
  readonly outcome: Promise<AnswerOutcome>;
  /** Only for an answer that was posted to wait, and only where this device keeps it. */
  readonly undo?: AnswerUndo;
}

/** What an Undo says that came too late. */
export const TOO_LATE = 'It was sent already.';

/** What the owner answers: the item, as its row says it. */
type Answered = Pick<AskRow, 'id' | 'from' | 'about'> & Partial<AskRow>;

/** The words for an answer to an item that was rewritten after the owner read it. */
export const CHANGED_SINCE = 'Your answer did not count: this changed in the meantime. Look at it again.';

/** The device's key for the words typed for an item outside its composer, and for words that came back. */
export const answerWordsKey = (daemon: string, id: string): string => `${daemon}/${id}/words`;

/** The key a further line is kept under until the machine has it: a page that closes in between loses nothing. */
export const moreWordsKey = (daemon: string, id: string): string => `${daemon}/${id}/more`;

/** Several lines as one text, in their order. */
export const inLines = (...parts: readonly string[]): string => parts.filter(part => part !== '').join('\n\n');

/** Whether an answer takes its item out of the lists: every one but the Undo of a Later, and a further line, which is no answer. */
const hides = (request: AgendaOutboxRequest): boolean =>
  request.route === 'round' ||
  request.route === 'words' ||
  (request.route === 'act' && (request.body as { readonly action?: unknown }).action !== 'unsnooze');

/** Whether its ferret has something to do with it from then on: words and picks. A Got it asks nothing of it, and a Later is the owner's own. */
const handsOver = (ask: Answered, request: AgendaOutboxRequest): boolean => {
  if (request.route === 'words') return true;
  // Any other answer to a part of the program is that part's to take on: only the machine knows whether a ferret hears of it.
  if (request.route !== 'round' || ask.raisedBy !== 'agent') return false;
  const { reply } = request.body as { readonly reply?: { readonly type?: string; readonly text?: string } };
  return reply?.type !== 'later' && (reply?.type !== 'got-it' || (reply.text ?? '') !== '');
};
/** How many replies this device goes on naming itself after the machine has them, until the machine's own list does. */
const MOST_GIVEN = 50;
const NO_GIVEN: readonly GivenReply[] = Object.freeze([]);

export class AgendaAnswers {
  readonly outbox: AgendaOutbox;
  /** By machine and item: what is with its ferret since a press on this device. */
  readonly #given = new Map<string, GivenReply & { readonly daemon: DaemonId }>();
  #givenNow = new Map<DaemonId, readonly GivenReply[]>();
  readonly #givenListeners = new Set<() => void>();
  /** The same answers as their ferrets' chats draw them, from the press on. */
  readonly replies: DeviceReplies;
  /** The rows hidden by a posted answer: what goes back into the lists when the machine says no. */
  readonly #rows = new Map<string, AskRow>();
  /** The items whose last answer was taken back: their words are drafts again. */
  readonly #undone = new Set<string>();

  /** What each machine calls this device. */
  readonly #called = new Map<DaemonId, string>();

  constructor(
    private readonly store: AskStore,
    private readonly clientFor: (daemon: DaemonId) => AgendaCall,
    private readonly answered: (daemon: DaemonId) => void,
    options: Partial<Omit<AgendaOutboxOptions, 'resolve' | 'onAcknowledged'>> & {
      readonly backend?: AgendaOutboxBackend;
    } = {},
  ) {
    // No IndexedDB: the answer still goes out from this page, but nothing is kept (the card says so).
    const backend = options.backend ?? browserAgendaOutboxBackend() ?? new MemoryAgendaOutboxBackend(false);
    this.outbox = new AgendaOutbox({
      ...options,
      backend,
      resolve: () => ({
        send: (entry, signal) => this.#send(entry, signal),
      }),
      onOver: (entry, answer, sure) => this.replies.over(entry, answer, sure),
      // An answer queued before a reload reaches the daemon with nobody waiting: the lists are read again.
      onAcknowledged: entry => this.#taken(entry.daemonId as DaemonId, entry.itemId, entry.drafts),
      onRefused: entry => this.#putBack(entry),
      onTakenBack: entry => {
        this.#undone.add(`${entry.daemonId}/${entry.itemId ?? ''}`);
        this.#putBack(entry);
      },
    });
    const { now, setTimer, clearTimer } = options;
    this.replies = new DeviceReplies(
      this.outbox,
      {
        ...(now === undefined ? {} : { now }),
        ...(setTimer === undefined ? {} : { setTimer }),
        ...(clearTimer === undefined ? {} : { clearTimer }),
      },
      keepsLanded(backend) ? backend : undefined,
    );
  }

  /**
   * Reads what a page before this one left behind and tries it now. An item whose answer is still on its way stays out of the lists: a
   * reload changes nothing for the owner.
   */
  async start(): Promise<void> {
    await this.outbox.load();
    await this.replies.load();
    for (const entry of this.outbox.snapshot())
      if (entry.itemId !== undefined && hides(entry.request))
        this.store.settle(entry.daemonId as DaemonId, entry.itemId as AskRow['id']);
    await this.outbox.drainAll();
  }

  /** Why the machine did not take the last answer to this item, until the owner has seen it. */
  refusalOf(daemon: DaemonId, item: string): AgendaOutboxRefusal | undefined {
    return this.outbox.refusals().findLast(each => each.daemonId === daemon && each.itemId === item);
  }

  /** Whether an answer to this item is on its way from this device: another one would answer it twice. */
  onItsWay(daemon: DaemonId, item: string): boolean {
    return this.outbox.snapshot().some(each => each.daemonId === daemon && each.itemId === item && hides(each.request));
  }

  /** What this device has replied to on one machine, the last first: the same array until that changes. */
  readonly given = {
    subscribe: (listener: () => void): (() => void) => {
      this.#givenListeners.add(listener);
      return () => this.#givenListeners.delete(listener);
    },
    of: (daemon: DaemonId): readonly GivenReply[] => {
      const held = this.#givenNow.get(daemon);
      if (held !== undefined) return held;
      const mine = [...this.#given.values()].filter(each => each.daemon === daemon).reverse();
      const now = mine.length === 0 ? NO_GIVEN : mine;
      this.#givenNow.set(daemon, now);
      return now;
    },
  };

  #give(daemon: DaemonId, item: string, given: GivenReply | undefined): void {
    const key = `${daemon}/${item}`;
    if (given === undefined && !this.#given.has(key)) return;
    this.#given.delete(key);
    if (given !== undefined) this.#given.set(key, { ...given, daemon });
    for (const old of [...this.#given.keys()].slice(0, -MOST_GIVEN)) this.#given.delete(old);
    this.#givenNow = new Map();
    for (const listener of [...this.#givenListeners]) listener();
  }

  /** Whether the last answer to this item was taken back by the owner. */
  wasUndone(daemon: DaemonId, item: string): boolean {
    return this.#undone.has(`${daemon}/${item}`);
  }

  /** The words that are on their way with an answer to this item, as they are kept under `key`. */
  wordsOnTheirWay(daemon: DaemonId, item: string, key: string): string | undefined {
    return this.outbox
      .snapshot()
      .findLast(each => each.daemonId === daemon && each.itemId === item && hides(each.request))?.drafts?.[key];
  }

  /** The owner has seen why (the item is open in front of him, or answered again): the line and its row leave this device. */
  seen(daemon: DaemonId, item: string): void {
    for (const each of this.outbox.refusals())
      if (each.daemonId === daemon && each.itemId === item) this.outbox.dismissRefusal(each.id);
    // The same line at the frame root is no longer true (the item is open, or answered again).
    dismissNotCounted(`${daemon}/${item}`);
  }

  /** The answer of this device did not count and the person may have left the item: said at the frame root, until they close it. */
  #notCounted(entry: AgendaOutboxEntry, facts: Omit<NotCounted, 'key'>): void {
    const daemon = entry.daemonId as DaemonId;
    const item = entry.itemId ?? '';
    tellNotCounted({
      ...facts,
      key: `${daemon}/${item}`,
      daemon,
      about: entry.title,
      onClose: () => this.seen(daemon, item),
    });
  }

  /** The person put the refusal away in one place (the Inbox line): the same line at the frame root goes too. */
  dismissRefusal(id: string): void {
    const gone = this.outbox.refusals().find(each => each.id === id);
    this.outbox.dismissRefusal(id);
    if (gone?.itemId !== undefined) dismissNotCounted(`${gone.daemonId}/${gone.itemId}`);
  }

  /** The machine has it: the item stays hidden until the next read says so, and the words kept for it leave this device. */
  #taken(daemon: DaemonId, item: string | undefined, drafts: AgendaOutboxEntry['drafts']): void {
    if (item !== undefined) {
      const given = this.#given.get(`${daemon}/${item}`);
      if (given !== undefined && given.landed === undefined)
        this.#give(daemon, item, { row: given.row, landed: this.store.time() });
      this.#rows.delete(`${daemon}/${item}`);
      this.store.confirm(daemon, item);
    }
    // Words written since (another tab, the same item asked again) are not the ones that went.
    this.#letGo(drafts);
    this.answered(daemon);
  }

  #letGo(drafts: AgendaOutboxEntry['drafts']): void {
    for (const [key, words] of Object.entries(drafts ?? {}))
      if (peekKept(this.store, key) === words) forgetKept(this.store, key);
  }

  /** The machine said no: the words are back where they are kept, and the item is back in its lists. */
  #putBack(entry: AgendaOutboxEntry): void {
    const daemon = entry.daemonId as DaemonId;
    for (const [key, words] of Object.entries(entry.drafts ?? {}))
      if (peekKept(this.store, key) === '') putKept(this.store, key, words);
    if (entry.request.route === 'more') {
      // After what is kept there: the answer it followed may have come back too, and two lines come back in the order they were written.
      const key = answerWordsKey(daemon, entry.itemId ?? '');
      const { more } = entry.request.body as { readonly more: string };
      putKept(this.store, key, inLines(peekKept(this.store, key), more));
      this.#letGo(entry.drafts);
      return;
    }
    if (entry.itemId !== undefined) {
      // Its answer did not count, so it was not closed either: its question stands again, whatever this device noted meanwhile.
      closedItems.forget(daemon, entry.itemId);
      const key = `${daemon}/${entry.itemId}`;
      this.#give(daemon, entry.itemId, undefined);
      const row = this.#rows.get(key);
      this.#rows.delete(key);
      this.store.confirm(daemon, entry.itemId);
      if (row !== undefined) this.store.restore(daemon, entry.itemId, row);
    }
    this.answered(daemon);
  }

  async #send(entry: AgendaOutboxEntry, signal?: AbortSignal): Promise<unknown> {
    const client = this.clientFor(entry.daemonId as DaemonId);
    const headers = requestIdHeaders(entry.id);
    const { request, itemId: id = '', ferretId } = entry;
    const { body } = request;
    try {
      if (request.route !== 'act')
        return await agendaCall(client, AGENDA_ANSWER, { params: { id }, body, headers, signal });
      return ferretId === MACHINE_AGENDA_ID
        ? await agendaCall(client, MACHINE_AGENDA_ACT, { body, headers, signal })
        : await agendaCall(client, SESSION_AGENDA_ACT, { params: { ferretId }, body, headers, signal });
    } catch (failure) {
      if ((request.route === 'more' || request.route === 'words') && refusedShape(failure))
        throw new DaemonResponseError(400, TOO_OLD_FOR_MORE, 'invalid_request');
      if (tooOld(body, failure)) throw new DaemonResponseError(400, TOO_OLD, 'invalid_request');
      if (tooOldForLater(body, failure)) throw new DaemonResponseError(failure.status, TOO_OLD_FOR_LATER, failure.code);
      throw await inWords(
        client,
        request.route === 'round' ? id : undefined,
        failure,
        facts => this.#notCounted(entry, facts),
        sentChoiceOf(body),
        sentWordsOf(body),
      );
    }
  }

  /** The owner's reply to the round that was on screen, under its etag. Done when it is on this device ({@link PostedAnswer}). */
  reply(
    daemon: DaemonId,
    ask: Answered,
    round: RoundAsRead,
    reply: AgendaRoundReply,
    drafts?: AgendaOutboxEntry['drafts'],
  ): Promise<PostedAnswer> {
    const told = toldOfAnswer(ask, round, reply);
    const body = { etag: round.etag, reply: withMatch(round, reply) };
    return this.post(daemon, ask, { route: 'round', body }, drafts, undefined, () => told);
  }

  /** What this device is called at a machine (its pairing's id), or `undefined` once it is not paired there any more. */
  calledAt(daemon: DaemonId, deviceId: string | undefined): void {
    if (deviceId === undefined) this.#called.delete(daemon);
    else this.#called.set(daemon, deviceId);
  }

  /** What an answer tells its ferret, by the caller who read the round, or for an act by what the act itself says. */
  #told(
    daemon: DaemonId,
    ask: Answered,
    request: AgendaOutboxRequest,
    told?: AgendaOutboxSubmit['told'],
  ): Pick<AgendaOutboxSubmit, 'told'> {
    if (told !== undefined) return { told };
    return request.route === 'act' && isRow(ask)
      ? {
          told: toldOfItemAct(
            ask,
            request.body as ItemAct,
            this.#called.get(daemon),
            lastRoundOf(this.clientFor(daemon), ask.id),
          ),
        }
      : {};
  }

  /** One more line on the item this device has just answered with words: it follows that answer to the same ferret, on the same road. */
  more(daemon: DaemonId, ask: Answered, words: string): Promise<PostedAnswer> {
    const key = moreWordsKey(daemon, ask.id);
    const kept = inLines(peekKept(this.store, key), words);
    putKept(this.store, key, kept);
    return this.post(
      daemon,
      ask,
      { route: 'more', body: { more: words } },
      { [key]: kept },
      undefined,
      toldOfMore(ask, words),
    );
  }

  /**
   * Words on an item that is open and that they do not answer (only a press on it counts): kept under the version he read, told to the ferret with the
   * item, and from now on the item is with that ferret. Its buttons stay on its page.
   */
  words(
    daemon: DaemonId,
    ask: Answered,
    asks: { readonly ferret: string; readonly item: ReplyItem; readonly etag: string },
    words: string,
    drafts?: AgendaOutboxEntry['drafts'],
  ): Promise<PostedAnswer> {
    return this.post(
      daemon,
      ask,
      { route: 'words', body: { more: words, etag: asks.etag } },
      drafts,
      undefined,
      toldOfWords(asks.ferret, asks.item, words),
    );
  }

  /** The lines a page closed over before this device had stored them: they stand with the item's words again. Asked as the item opens. */
  async leftOver(daemon: DaemonId, item: string): Promise<boolean> {
    await this.outbox.load();
    const key = moreWordsKey(daemon, item);
    const left = peekKept(this.store, key);
    if (left === '' || this.outbox.snapshot().some(each => each.daemonId === daemon && each.itemId === item))
      return false;
    forgetKept(this.store, key);
    putKept(
      this.store,
      answerWordsKey(daemon, item),
      inLines(peekKept(this.store, answerWordsKey(daemon, item)), left),
    );
    return true;
  }

  /**
   * Keeps one answer on this device and hides its item. It resolves THEN, not when the machine has answered; `drafts` are the owner's
   * words and picks by the key they are kept under, so a refusal can put them back. `holdMs`: it waits that long before it is sent, and can
   * be taken back until then.
   */
  async post(
    daemon: DaemonId,
    ask: Answered,
    request: AgendaOutboxRequest,
    drafts?: AgendaOutboxEntry['drafts'],
    holdMs?: number,
    told?: AgendaOutboxSubmit['told'],
  ): Promise<PostedAnswer> {
    // A secret prompt takes no words here: refused before it is hidden, sent or stored (the outbox keeps every body it is given).
    if (ask.type === 'input' && (request.route !== 'act' || carriesWords(request.body as AnswerBody)))
      throw new Error('Answer this in its input form: a value is never sent as an ordinary answer.');
    // The last answer was refused and this one takes its place: its line goes now, its words went into this one.
    this.seen(daemon, ask.id);
    this.#undone.delete(`${daemon}/${ask.id}`);
    // A line after the answer hides nothing, so nothing comes back into the lists when it is refused.
    if (request.route !== 'more' && isRow(ask)) this.#rows.set(`${daemon}/${ask.id}`, ask);
    if (hides(request)) this.store.settle(daemon, ask.id);
    const ferret = ferretOf(ask);
    if (request.route !== 'more' && isRow(ask))
      this.#give(
        daemon,
        ask.id,
        ferret !== undefined && handsOver(ask, request)
          ? {
              row: { ...ask, reply: { ferret, state: 'awaiting', at: new Date(this.store.time()).toISOString() } },
              landed: undefined,
            }
          : undefined,
      );
    const sent = await this.outbox
      .submit({
        daemonId: daemon,
        // An item of no ferret goes to the machine's own agenda, and is ordered with its other answers.
        ferretId: boardOf(ask),
        itemId: ask.id,
        ...(ask.title === undefined ? {} : { title: ask.title }),
        ...(drafts === undefined ? {} : { drafts }),
        request,
        ...this.#told(daemon, ask, request, told),
        leaves: true,
        ...(holdMs === undefined ? {} : { holdMs }),
      })
      .catch((failure: unknown): never => {
        // It was never on its way: the item stands where it stood.
        this.#rows.delete(`${daemon}/${ask.id}`);
        if (request.route !== 'more' && isRow(ask)) {
          this.#give(daemon, ask.id, undefined);
          this.store.restore(daemon, ask.id, ask);
        }
        throw failure;
      });
    const outcome = sent.settled.then((answer): AnswerOutcome => {
      // Nobody knows whether it landed: the outbox has put the item and the words back already, with a sentence that says so.
      if (answer === MAY_HAVE_APPLIED) return 'maybe';
      // Everything was put back as it was taken away: there is nothing to forget.
      if (answer === TAKEN_BACK) return 'undone';
      this.#taken(daemon, ask.id, drafts);
      return answer === SETTLED_ELSEWHERE ? 'maybe' : 'sent';
    });
    // The screen may be gone: a refusal is the outbox's to keep, never an error nobody catches.
    outcome.catch(() => undefined);
    if (holdMs === undefined || !sent.kept) return { kept: sent.kept, outcome };
    const undo: AnswerUndo = {
      run: async () => {
        if (!(await this.outbox.takeBack(sent.id))) throw new Error(TOO_LATE);
      },
      open: () => this.outbox.snapshot().some(each => each.id === sent.id && each.held),
      subscribe: this.outbox.subscribe,
    };
    return { kept: true, outcome, undo };
  }

  /**
   * Gives one answer. The ask leaves every list now; this resolves when the daemon has it (`sent`, or `maybe` when it says it
   * may have applied it), and rejects with the daemon's words when it refused (the ask is back in its lists by then).
   */
  async give(
    daemon: DaemonId,
    ask: Answered,
    body: AnswerBody,
    /** Through the machine's own owner route: the owner's act on an item the ferret's own route may not touch (an agenda object's Undo). */
    viaMachine = false,
    /** Told the machine's line on what came of it, when it has one. */
    onDid?: (line: string) => void,
  ): Promise<AnswerOutcome> {
    // A secret prompt takes no words here: refused before it is hidden, sent or stored (the outbox keeps every body it is given).
    if (ask.type === 'input' && carriesWords(body))
      throw new Error('Answer this in its input form: a value is never sent as an ordinary answer.');
    const hidden = body.action !== 'unsnooze';
    if (hidden) this.store.settle(daemon, ask.id);
    try {
      const sent = await this.outbox.submit({
        daemonId: daemon,
        ferretId: viaMachine ? MACHINE_AGENDA_ID : boardOf(ask),
        itemId: ask.id,
        request: { route: 'act', body },
        ...this.#told(daemon, ask, { route: 'act', body }),
      });
      const answer = await sent.settled;
      this.store.confirm(daemon, ask.id);
      this.answered(daemon);
      const did = didOf(answer);
      if (did !== undefined) onDid?.(did);
      return answer === MAY_HAVE_APPLIED || answer === SETTLED_ELSEWHERE ? 'maybe' : 'sent';
    } catch (failure) {
      this.store.confirm(daemon, ask.id);
      if (hidden && isRow(ask)) this.store.restore(daemon, ask.id, ask);
      else this.answered(daemon);
      throw failure;
    }
  }
}

/** Whether a store can also keep what the machine has taken and the chat has not shown. */
const keepsLanded = (backend: AgendaOutboxBackend): backend is AgendaOutboxBackend & LandedStore =>
  'landed' in backend && typeof backend.landed === 'function';

/** Whether words went beside the answer. */
const sentWordsOf = (body: unknown): boolean => {
  const reply = (body as { readonly reply?: { readonly text?: string } } | null)?.reply;
  return typeof reply?.text === 'string' && reply.text !== '';
};

/** The option an answer picked, when it is a pick. */
const sentChoiceOf = (body: unknown): string | undefined => {
  const reply = (body as { readonly reply?: { readonly type?: string; readonly choice?: string } } | null)?.reply;
  return reply?.type === 'choice' ? reply.choice : undefined;
};

/** The words for a computer that takes a form's fields but not the words beside them: an app is often newer than a computer. */
export const TOO_OLD =
  'Nothing was sent: this computer needs an update before it takes words together with a form. Your fields and your words are still here.';

/** The words for a computer that knows no line after an answer. */
export const TOO_OLD_FOR_MORE =
  'Not sent: this computer needs an update before it takes a second message here. Your words are still here: send them in the chat.';

/** Whether the machine could not read what it was sent. */
const refusedShape = (failure: unknown): boolean =>
  failure instanceof DaemonResponseError && failure.status === 400 && failure.code === 'invalid_request';

/** Whether the machine refused the SHAPE of an answer that carries what only a newer one knows. */
const tooOld = (body: unknown, failure: unknown): boolean => {
  const reply = (body as { readonly reply?: AgendaRoundReply } | null)?.reply;
  return (
    refusedShape(failure) &&
    ((reply?.type === 'form' && (reply.text !== undefined || reply.fromBefore !== undefined)) ||
      (reply?.type === 'got-it' && reply.text !== undefined))
  );
};

/** The words for a computer that cannot put off yet what a watch or a loop asks. */
export const TOO_OLD_FOR_LATER = 'Update this computer to put this off.';

/** Whether a Later was refused by a computer that takes it for its own items alone; it says so in this one sentence. Any other refusal keeps its words. */
const tooOldForLater = (body: unknown, failure: unknown): failure is DaemonResponseError =>
  failure instanceof DaemonResponseError &&
  failure.status === 403 &&
  failure.message === 'these actions belong to the machine agenda' &&
  (body as { readonly action?: unknown } | null)?.action === 'snooze';

/** A refused reply in words of the owner's: who answered it first, or that it was rewritten. Every other failure as it came. */
const inWords = async (
  client: AgendaCall,
  round: string | undefined,
  failure: unknown,
  told?: (facts: Omit<NotCounted, 'key'>) => void,
  sentChoice?: string,
  sentWords = false,
): Promise<unknown> => {
  if (!(failure instanceof DaemonResponseError)) return failure;
  if (failure.code === 'ask_changed') {
    told?.({ why: 'changed' });
    return new DaemonResponseError(failure.status, CHANGED_SINCE, failure.code);
  }
  if (failure.code !== 'closed' || round === undefined) return failure;
  // This very answer cannot be the one that closed it: the machine answers a repeat of it from its first result.
  const now = await readAgendaRound(client, round).catch(() => undefined);
  const facts = notCountedFacts(now, sentChoice, sentWords);
  if (facts !== undefined) told?.(facts);
  return new DaemonResponseError(failure.status, closedSentence(now), failure.code);
};

const isRow = (ask: Partial<AskRow>): ask is AskRow => ask.title !== undefined && ask.type !== undefined;
