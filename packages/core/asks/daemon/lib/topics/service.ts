import {
  actorOf,
  AgendaReplyInputSchema,
  type AgendaRaise,
  AskRefusedError,
  type AskRef,
  InMemoryReceipts,
  isOwner,
  type RaiseMeta,
  type RequestMeta,
} from '../../../contract/v2/index.ts';
import { KeyedQueue } from '../keyed-queue.ts';
import * as agendaWrites from './agenda-writes.ts';
import * as answers from './answers.ts';
import * as askedBack from './asked-back.ts';
import { type Rest, type TopicsContext, type TopicsServiceDeps, topicsOff } from './context.ts';
import * as itemWrites from './item-writes.ts';
import * as lifecycle from './lifecycle.ts';
import * as onePress from './one-press.ts';
import * as ownAgendaParts from './own-agendas.ts';
import * as cards from './cards.ts';
import * as closing from './closing.ts';
import * as joining from './joining.ts';
import * as items from './joining-items.ts';
import * as closingItems from './closing-items.ts';
import * as standing from './standing-pass.ts';
import * as ending from './end-standing.ts';
import * as deleting from './deleting.ts';
import * as tidy from './tidy.ts';
import * as reads from './reads.ts';
import { readTalk } from './talk.ts';
import * as topicWrites from './topic-writes.ts';

export type { TopicsServiceDeps } from './context.ts';
export { whoOf } from './service-parts.ts';

/**
 * The TOPIC and AGENDA objects over the asks store (Work wiring E7a). Both are asks (so `^A12` and an `AskRef` hold) written WHOLE:
 * the caller sends the whole document with the etag it read, there is no append. Exactly once per request id as every write.
 * An answer is the asks service's own (the exactly-once path); this adds the check that the reply fits the round it answers.
 *
 * This class is the one door; the work is in the files beside it, by subject: `topic-writes.ts`, `agenda-writes.ts`, `item-writes.ts`,
 * `answers.ts`, `reads.ts` and `lifecycle.ts`, over the shared write steps of `write-parts.ts`. The two guards against writing twice
 * (`creates`, `receipts`) are made once, here, and every part is handed these same two objects.
 */
export class TopicsService {
  readonly #ctx: TopicsContext;

  constructor(deps: TopicsServiceDeps) {
    this.#ctx = { deps, creates: new KeyedQueue(), receipts: new InMemoryReceipts<unknown>() };
  }

  /** Whether topics are off, asked at each call: a Request is then made with no topic. */
  topicsOff(): boolean {
    return topicsOff(this.#ctx);
  }

  createTopic(...args: Rest<typeof topicWrites.createTopic>) {
    return topicWrites.createTopic(this.#ctx, ...args);
  }

  nearTopics(...args: Rest<typeof topicWrites.nearTopics>) {
    return topicWrites.nearTopics(this.#ctx, ...args);
  }

  nearOpen(...args: Rest<typeof topicWrites.nearOpen>) {
    return topicWrites.nearOpen(this.#ctx, ...args);
  }

  ownStanding(...args: Rest<typeof ownAgendaParts.ownStanding>) {
    return ownAgendaParts.ownStanding(this.#ctx, ...args);
  }
  ownAgendas(...args: Rest<typeof ownAgendaParts.ownAgendas>) {
    return ownAgendaParts.ownAgendas(this.#ctx, ...args);
  }

  ownTopics(...args: Rest<typeof ownAgendaParts.ownTopics>) {
    return ownAgendaParts.ownTopics(this.#ctx, ...args);
  }

  /** A whole write of a topic: a joined one answers with where it went (nothing is written, the writer's words are kept by the writer). */
  async replaceTopic(...args: Rest<typeof topicWrites.replaceTopic>) {
    const joined = await joining.joinedRefusal(this.#ctx, args[1]);
    if (joined !== undefined) throw new AskRefusedError(joined.sentence, 'invalid');
    // The owner's own write may be about the word: it is noted in the commit of the write itself, so an Undo never gives back a wider one.
    return await topicWrites.replaceTopic(this.#ctx, ...args);
  }

  createAgenda(...args: Rest<typeof agendaWrites.createAgenda>) {
    return agendaWrites.createAgenda(this.#ctx, ...args);
  }

  async raiseAgenda(caller: string, input: AgendaRaise, meta: RaiseMeta, ferret?: string) {
    // Through this class's own `createAgenda`, as before the cut: a case that wraps it sees this raise.
    const make: typeof this.createAgenda = (...args) => this.createAgenda(...args);
    const made = await agendaWrites.raiseAgenda(this.#ctx, caller, input, meta, make, ferret);
    // The question is asked, whatever becomes of the other one: the clock looks again.
    if (ferret !== undefined) await onePress.foldAll(this.#ctx).catch(() => undefined);
    return made;
  }

  oneOff(
    caller: string,
    input: Parameters<typeof agendaWrites.oneOff>[2],
    meta?: Parameters<typeof agendaWrites.oneOff>[3],
  ) {
    // Through this class's own `createAgenda`, as before the cut: a case that wraps it sees this raise.
    return agendaWrites.oneOff(this.#ctx, caller, input, meta, (...args) => this.createAgenda(...args));
  }

  standingTopic(...args: Rest<typeof agendaWrites.standingTopic>) {
    return agendaWrites.standingTopic(this.#ctx, ...args);
  }

  replaceAgenda(...args: Rest<typeof agendaWrites.replaceAgenda>) {
    return items.orWhereItWent(this.#ctx, args[1], async () => await agendaWrites.replaceAgenda(this.#ctx, ...args));
  }

  madeItsTopic(...args: Rest<typeof agendaWrites.madeItsTopic>) {
    return agendaWrites.madeItsTopic(this.#ctx, ...args);
  }

  hasAgendas(...args: Rest<typeof agendaWrites.hasAgendas>) {
    return agendaWrites.hasAgendas(this.#ctx, ...args);
  }

  /** What waits for the owner's yes, belongs to this ferret and stands on none of its items: `{ kind: 'spec', thing: 'F12' }`. */
  loneYes(ferret: string) {
    return itemWrites.loneYes(this.#ctx, ferret);
  }

  createItem(...args: Rest<typeof itemWrites.createItem>) {
    return itemWrites.createItem(this.#ctx, ...args);
  }

  finishAgenda(...args: Rest<typeof itemWrites.finishAgenda>) {
    return items.orWhereItWent(this.#ctx, args[0], async () => await itemWrites.finishAgenda(this.#ctx, ...args));
  }

  replaceItem(...args: Rest<typeof itemWrites.replaceItem>) {
    return items.orWhereItWent(this.#ctx, args[1], async () => await itemWrites.replaceItem(this.#ctx, ...args));
  }

  /** The ferret answers a question back ON the item; its question and options stay as they are. */
  replyToAsked(...args: Rest<typeof askedBack.replyToAsked>) {
    return items.orWhereItWent(this.#ctx, args[1], async () => await askedBack.replyToAsked(this.#ctx, ...args));
  }

  /** The items of a ferret that wait on an answer to a question back, and the give-back of one the ferret never answered. */
  pendingAsks(...args: Rest<typeof askedBack.pendingAsks>) {
    return askedBack.pendingAsks(this.#ctx, ...args);
  }

  /** Whether the owner's newest question on the item has no answer of its ferret (a give-back is none). */
  askedBackStands(...args: Rest<typeof askedBack.askedBackStands>) {
    return askedBack.askedBackStands(this.#ctx, ...args);
  }

  giveBackAsked(...args: Rest<typeof askedBack.giveBack>) {
    return askedBack.giveBack(this.#ctx, ...args);
  }

  /** The item's own "Build it?" gives way to the Approve of the plan on it (`one-press.ts`): what its ferret is told, and the etag when it was written. */
  onePress(ref: AskRef) {
    return onePress.foldOne(this.#ctx, ref);
  }

  onePressAll() {
    return onePress.foldAll(this.#ctx);
  }

  addFact(...args: Rest<typeof itemWrites.addFact>) {
    return itemWrites.addFact(this.#ctx, ...args);
  }

  tickItem(...args: Rest<typeof itemWrites.tickItem>) {
    return items.orWhereItWent(this.#ctx, args[1], async () => await itemWrites.tickItem(this.#ctx, ...args));
  }

  /** A reply to a round; the owner's reply to an item that was joined goes as words to where the item went. */
  async answerAgenda(
    ...args: Rest<typeof answers.answerAgenda>
  ): Promise<Awaited<ReturnType<typeof answers.answerAgenda>> & items.Sent> {
    const [caller, ref, input, meta, options] = args;
    try {
      return await answers.answerAgenda(this.#ctx, ...args);
    } catch (error) {
      const by = actorOf(caller, meta.by, 'answer');
      if (!(error instanceof AskRefusedError) || options?.inChat === true) throw error;
      const sent = isOwner(by)
        ? await items.replyAtEnd(this.#ctx, by, ref, AgendaReplyInputSchema.parse(input), meta)
        : undefined;
      if (sent !== undefined) return sent;
      const sentence = await items.joinedItemSentence(this.#ctx, ref);
      throw sentence === undefined ? error : new AskRefusedError(sentence, 'closed');
    }
  }

  /** One more line of the owner on an item they answered (`AsksService.addWords`); on one that was joined it goes to where the item went. */
  async addWords(caller: string, ref: AskRef, words: string, meta: RequestMeta): Promise<items.Sent> {
    for (;;) {
      try {
        return await this.#ctx.deps.asks.addWords(
          caller,
          ref,
          words,
          meta,
          async row => await items.refuseIfJoined(this.#ctx, row),
        );
      } catch (error) {
        if (!(error instanceof items.ItemWasJoined)) throw error;
        const sent = await items.lineAtEnd(this.#ctx, actorOf(caller, meta.by, 'answer'), ref, words, meta);
        // Nothing: it was taken back in this very moment, so the line belongs on the item again.
        if (sent !== undefined) return sent;
      }
    }
  }

  readTopic(...args: Rest<typeof reads.readTopic>) {
    return reads.readTopic(this.#ctx, ...args);
  }

  previousTopic(...args: Rest<typeof reads.previousTopicRead>) {
    return reads.previousTopicRead(this.#ctx, ...args);
  }

  previousAgenda(...args: Rest<typeof reads.previousAgendaRead>) {
    return reads.previousAgendaRead(this.#ctx, ...args);
  }

  /** What its ferret wrote and what the owner replied, in order (History). */
  talk(...args: Rest<typeof readTalk>) {
    return readTalk(this.#ctx, ...args);
  }

  readAgenda(...args: Rest<typeof reads.readAgenda>) {
    return reads.readAgenda(this.#ctx, ...args);
  }

  agendasOf(...args: Rest<typeof reads.agendasOf>) {
    return reads.agendasOf(this.#ctx, ...args);
  }

  agendas(...args: Rest<typeof reads.agendas>) {
    return reads.agendas(this.#ctx, ...args);
  }

  topics(...args: Rest<typeof reads.topics>) {
    return reads.topics(this.#ctx, ...args);
  }

  /** Closes a topic; a joined one answers with where it went (it is archived by the join, and nothing is to close). */
  async closeTopic(...args: Rest<typeof closing.closeTopic>) {
    const joined = await joining.joinedRefusal(this.#ctx, args[1]);
    if (joined !== undefined) throw new AskRefusedError(joined.sentence, 'invalid');
    return await closing.closeTopic(this.#ctx, ...args);
  }

  tidyLines(...args: Rest<typeof tidy.readLines>) {
    return tidy.readLines(this.#ctx, ...args);
  }

  async deleteTopic(...args: Rest<typeof deleting.deleteTopic>) {
    const joined = await joining.joinedRefusal(this.#ctx, args[1]);
    if (joined !== undefined) throw new AskRefusedError(joined.sentence, 'invalid');
    return await deleting.deleteTopic(this.#ctx, ...args);
  }

  /** Opens a topic again; on a joined topic the owner's open IS the Undo of the join, and a ferret is told where it went. */
  async openTopic(...args: Rest<typeof closing.openTopic>) {
    const joined = await joining.joinedRefusal(this.#ctx, args[1]);
    if (joined === undefined) return await closing.openTopic(this.#ctx, ...args);
    if (!isOwner(args[0])) throw new AskRefusedError(joined.sentence, 'invalid');
    return { opened: (await joining.unjoinTopic(this.#ctx, args[0], args[1])).undone };
  }

  /** Joins topics into one (the owner, or the lead that may), and takes a join back. */
  joinTopics(...args: Rest<typeof joining.joinTopics>) {
    return joining.joinTopics(this.#ctx, ...args);
  }

  unjoinTopic(...args: Rest<typeof joining.unjoinTopic>) {
    return joining.unjoinTopic(this.#ctx, ...args);
  }

  /** Joins agenda items into one (the owner, or the ferret that may), and takes a join back. */
  joinItems(...args: Rest<typeof items.joinItems>) {
    return items.joinItems(this.#ctx, ...args);
  }

  endStanding(...args: Rest<typeof ending.endStanding>) {
    return ending.endStanding(this.#ctx, ...args);
  }

  /** Takes back the close of an item, or the join of one (one address, `fy agenda merge --undo`). */
  unjoinItem(...args: Rest<typeof closingItems.takeBack>) {
    return closingItems.takeBack(this.#ctx, ...args);
  }

  /** A lead (or the owner) closes an item of a ferret by itself, with a why, a line and an Undo. */
  closeItem(...args: Rest<typeof closingItems.closeItem>) {
    return closingItems.closeItem(this.#ctx, ...args);
  }

  /** What a ferret reads that acts on an item that was joined; `undefined`: it was not. */
  joinedItemSentence(...args: Rest<typeof items.joinedItemSentence>) {
    return items.joinedItemSentence(this.#ctx, ...args);
  }

  /** The topic a number leads to through joins (the END of the chain); the number itself when it was never joined. */
  topicEnd(...args: Rest<typeof joining.endOf>) {
    return joining.endOf(this.#ctx, ...args);
  }

  /** The topics that lead to this one through joins, the topic first. */
  topicsJoinedAll(...args: Rest<typeof joining.joinedAll>) {
    return joining.joinedAll(this.#ctx, ...args);
  }

  topicCards(...args: Rest<typeof cards.topicCards>) {
    return cards.topicCards(this.#ctx, ...args);
  }

  dueTopics(...args: Rest<typeof lifecycle.dueTopics>) {
    return lifecycle.dueTopics(this.#ctx, ...args);
  }

  /** What is due for the questions that stand with another's: told, or open again. */
  standingPass(...args: Rest<typeof standing.standingPass>) {
    return standing.standingPass(this.#ctx, ...args);
  }

  reconcileArchivedTopics(...args: Rest<typeof lifecycle.reconcileArchivedTopics>) {
    return lifecycle.reconcileArchivedTopics(this.#ctx, ...args);
  }

  isTopic(...args: Rest<typeof lifecycle.isTopic>) {
    return lifecycle.isTopic(this.#ctx, ...args);
  }

  archiveTopic(...args: Rest<typeof lifecycle.archiveTopicNow>) {
    return lifecycle.archiveTopicNow(this.#ctx, ...args);
  }

  touch(...args: Rest<typeof lifecycle.touch>) {
    return lifecycle.touch(this.#ctx, ...args);
  }
}
