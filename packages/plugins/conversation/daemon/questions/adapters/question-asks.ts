import { createHash } from 'node:crypto';
import {
  type AgendaFormField,
  AgendaFormFieldSchema,
  AskRefusedError,
  type AsksApiV2,
  type AskRow,
  type CloseInput,
  agendaFormProblems,
  clipAtWord,
  clipLines,
  ferretInTitle,
  idInWords,
  MAX_WHY,
  NOTICE_LINE_LENGTH,
  NOTICE_TITLE_LENGTH,
} from '@ferretry/core-asks/contract/v2';
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { ZodError } from 'zod';
import type { Question } from '../../../contract/index.ts';

/** What the question obligations need of Asks: raise (idempotent by raise key), find, read one and close. */
export type QuestionAsksPort = Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close'>;

/** A question's entry: the ferret and the tool-use id, in the grammar a raise key can carry. */
export type QuestionEntry = string & { readonly __brand: 'QuestionEntry' };
const ENTRY = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,127}$/u;

/** The prefix of a question card's raise key: the key is `conversation.question:<entry>`, and an answer's `raiseKey` names its question. */
const KEY_PREFIX = 'conversation.question:';
const questionKey = (entry: string): string => `${KEY_PREFIX}${entry}`;
/** The entry a card's raise key names, or `undefined` when it is not a question card's. */
export const entryOfKey = (key: string | undefined): QuestionEntry | undefined =>
  key?.startsWith(KEY_PREFIX) === true && ENTRY.test(key.slice(KEY_PREFIX.length))
    ? (key.slice(KEY_PREFIX.length) as QuestionEntry)
    : undefined;

/** Why a question's card closes: the owner answered it elsewhere (the chat), or the question was withdrawn. */
export type QuestionCloseReason = 'answered' | 'withdrawn';

const closeInputOf = (reason: QuestionCloseReason): CloseInput =>
  reason === 'answered' ? { reason: 'withdrawn', note: 'Answered in the ferret’s own chat.' } : { reason: 'withdrawn' };

/** A request id is the act it is: the same act twice is one request, another payload is another id (never a conflict). */
const requestIdOf = (verb: string, ...parts: readonly unknown[]): string =>
  `q-${verb}-${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40)}`;

/** The longest the ferret's name is waited for: a raise is never held up, or failed, by a name that is slow to read. */
const NAME_WAIT_MS = 1_500;

/** As far as an id that begins in the title can reach: the title's length and the longest id (64 of a digest). */
const LOOK_AHEAD = NOTICE_TITLE_LENGTH + 64;

/** Words the owner should not meet in a title or first line: an id, or a command in backticks. */
const unclean = (text: string): boolean => idInWords(text) !== undefined || text.includes('`');

/**
 * The card's title is the TOPIC: the question itself, cut at a word to a title's length. When the harness gave the question a short
 * header that the question's words do not already hold, the header leads ("Mode: Which one do you want?"). A title that would hold
 * an id or a backtick is the header when that is clean, else "A question for you".
 */
const titleOf = (question: Pick<Question, 'text' | 'header'>): string => {
  const text = clipAtWord(question.text, NOTICE_TITLE_LENGTH);
  // Looked at BEFORE the cut, like the question below: half an id is still an id to the owner. A header that holds one is not used.
  const header = unclean(question.header ?? '') ? '' : clipAtWord(question.header ?? '', 20);
  const adds = header !== '' && !question.text.toLowerCase().includes(header.toLowerCase());
  const topic = adds
    ? clipAtWord(`${header}: ${question.text}`, NOTICE_TITLE_LENGTH)
    : text === ''
      ? 'A question for you'
      : text;
  if (!unclean(topic) && !unclean(question.text.slice(0, LOOK_AHEAD))) return topic;
  return header === '' ? 'A question for you' : header;
};

/**
 * What the owner reads under the title. The first line says who asks and what, cut at a word. When the question holds an id or a
 * command it is only "<Name> asks you a question."; when the first line could not hold the whole question, the exact question
 * follows after an empty line (the card's page draws `why`, not the context). `whole` is false when even that was cut.
 */
const whyOf = (name: string | undefined, text: string): { readonly why: string; readonly whole: boolean } => {
  const who = ferretInTitle(name);
  const asked = text.trim();
  if (asked === '') return { why: clipAtWord(`${who} asks: it needs your answer.`, NOTICE_LINE_LENGTH), whole: true };
  const full = `${who} asks: ${asked}`;
  const lead = unclean(asked) ? `${who} asks you a question.` : clipAtWord(full, NOTICE_LINE_LENGTH);
  if (lead === full) return { why: lead, whole: true };
  const why = clipLines(`${lead}\n\n${asked}`, MAX_WHY);
  return { why, whole: !why.endsWith('…') };
};

const MAX_CONTEXT = 8_000;
/** The most pages of open asks a reconcile reads: the owner's open question cards are far fewer. */
const MAX_RECONCILE_PAGES = 50;

/**
 * The obligation's entry id: the ferret and the tool-use id together (two ferrets may use the same call id), as written
 * when that fits Asks' entry grammar and as a digest when it does not, so the key is always valid and always the same.
 */
export function questionEntry(ferret: string, toolUseId: string): QuestionEntry {
  const plain = `${ferret}:${toolUseId}`;
  if (ENTRY.test(plain)) return plain as QuestionEntry;
  const digest = createHash('sha256').update(ferret).update('\0').update(toolUseId).digest('hex').slice(0, 40);
  return `q:${digest}` as QuestionEntry;
}

/**
 * The form a question is on the card: one field per question it asks (the first, then each of `more`), a pick-one or
 * pick-many when it has options to pick from and the reply box when it has none. `undefined` when the board cannot hold
 * it as a form (a form has one reply box, and its fields and options have bounds): the card is then an open question,
 * which the owner still answers through Conversation's own route.
 */
function questionFields(question: Question): readonly AgendaFormField[] | undefined {
  const asked = [question, ...(question.more ?? [])];
  const fields = asked.map((each, index) => ({
    id: String(index + 1),
    type: each.options.length < 2 ? 'text' : each.multiple ? 'many' : 'one',
    label: each.text.trim() === '' ? 'Your answer' : each.text,
    ...(each.header === undefined || each.header.trim() === '' ? {} : { name: each.header }),
    ...(each.options.length < 2
      ? {}
      : {
          options: each.options.map(option => ({
            label: option.label,
            ...(option.description === undefined || option.description === ''
              ? {}
              : { description: option.description }),
          })),
        }),
  }));
  const parsed = AgendaFormFieldSchema.array().min(1).safeParse(fields);
  if (!parsed.success || agendaFormProblems({ kind: 'form', fields: parsed.data }).length > 0) return undefined;
  return parsed.data;
}

/** What the engine says of a request that is wrong in itself: asking again, on any board, says no again. */
const PERMANENT_CODES: readonly (string | undefined)[] = ['invalid', 'too-long'];

/** How the board answered a raise it READ and refused: for good (the draft is wrong), or for now (the board is full). */
const refusalOf = (error: unknown): 'permanent' | 'for-now' | undefined => {
  if (error instanceof ZodError) return 'permanent';
  if (!(error instanceof AskRefusedError)) return undefined;
  return PERMANENT_CODES.includes(error.code) ? 'permanent' : 'for-now';
};

type Owed =
  | { readonly kind: 'raise'; readonly ferret: string; readonly question: Question }
  | { readonly kind: 'close'; readonly entry: QuestionEntry; readonly reason: QuestionCloseReason };

/**
 * THE QUESTION OBLIGATIONS: a stored `question.json` is an obligation on the Agenda (Asks' source `question`), keyed by
 * ferret and tool-use id, for either harness. Raising is idempotent (a second raise for the same question finds the
 * first), closing names that exact question's entry, and a raise or a close that failed is owed and tried again by
 * {@link settle}, so a transient Asks failure never leaves a card missing or stale. Answering is not here: the owner
 * answers through Conversation's own owner-only route.
 */
export class QuestionAsks {
  readonly #owed = new Map<string, Owed>();

  /** The raises the board refused for now (it is full): said once, then asked again only when the board changes. */
  readonly #waiting = new Set<string>();

  /**
   * The questions whose raise is reading the ferret's name right now. A close takes its question out, so the raise that
   * was waiting finds itself gone and raises nothing; of two raises of one question at once, the first to finish takes it
   * and the other drops. Nothing outlives the wait.
   */
  readonly #naming = new Set<QuestionEntry>();

  /** The reconcile passes running now, each holding the questions closed since it began. */
  readonly #passes = new Set<Set<QuestionEntry>>();

  /**
   * `refused` hears a raise the board refused, once. `permanent`: the question itself is wrong, so it is dropped (the
   * same question would be refused again). `for-now`: the board is full or busy, so the raise stays owed and is asked
   * again by {@link retryWaiting} when the board changes. An Asks that could not be reached is neither: it stays owed
   * and is tried again by {@link settle}.
   */
  constructor(
    private readonly asks: QuestionAsksPort,
    private readonly refused: (ferret: string, error: unknown, outcome: 'permanent' | 'for-now') => void = () =>
      undefined,
    /** The ferret's name as Ferrets lists it, or `undefined` when it has none: only the card's words use it. */
    private readonly nameOf: (ferret: string) => Promise<string | undefined> = async () => undefined,
    /** Bounds the name's wait. */
    private readonly clock: Pick<Clock, 'after'> = { after: () => () => undefined },
  ) {}

  /** The ferret's name, or `undefined`: a name that cannot be read (an error, or slower than {@link NAME_WAIT_MS}) is no name. */
  async #name(ferret: string): Promise<string | undefined> {
    let cancel: () => void = () => undefined;
    try {
      const late = new Promise<undefined>(resolve => {
        cancel = this.clock.after(milliseconds(NAME_WAIT_MS), () => resolve(undefined));
      });
      return await Promise.race([this.nameOf(ferret).catch((): undefined => undefined), late]);
    } finally {
      cancel();
    }
  }

  /**
   * The question is open: its card is on the Agenda (once). Throws when Asks could not be reached; the raise is then
   * owed. A question the board refuses is said once through `refused` and settles there.
   */
  async raise(ferret: string, question: Question): Promise<void> {
    const entry = questionEntry(ferret, question.toolUseId);
    const key = `raise:${entry}`;
    try {
      // The stored file's proof of its transcript is the daemon's own; the card carries the question only.
      const { transcript: _proof, conversation: _conversation, ...shown } = question;
      const fields = questionFields(question);
      this.#naming.add(entry);
      const name = await this.#name(ferret);
      // Answered or withdrawn while the name was read (or another raise of it took the turn): no card is raised here.
      if (!this.#naming.delete(entry)) return;
      const { why, whole } = whyOf(name, shown.text);
      const raise = {
        kind: fields === undefined ? ('reply' as const) : ('form' as const),
        ...(fields === undefined ? {} : { fields: [...fields] }),
        title: titleOf(shown),
        why,
        howToResolve: 'Answer the question here or in the ferret’s chat; the answer is typed into its own form.',
        ...(whole ? {} : { context: clipLines(shown.text, MAX_CONTEXT) }),
        urgency: 2,
        about: { kind: 'ferret' as const, ref: ferret },
        from: ferret,
        raisedBy: 'daemon' as const,
      };
      // The raise key makes the card once per question; the request id makes a retry of this very raise a replay.
      await this.asks.raise(raise, { requestId: requestIdOf('raise', entry, raise), raiseKey: questionKey(entry) });
      this.#owed.delete(key);
      this.#waiting.delete(key);
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal === 'permanent') {
        this.#owed.delete(key);
        this.#waiting.delete(key);
        this.refused(ferret, error, 'permanent');
        return;
      }
      if (refusal === 'for-now') {
        this.#owed.set(key, { kind: 'raise', ferret, question });
        if (!this.#waiting.has(key)) {
          this.#waiting.add(key);
          this.refused(ferret, error, 'for-now');
        }
        return;
      }
      // Not a refusal: Asks could not be reached, so it is the next look's, not the board's change.
      this.#waiting.delete(key);
      this.#owed.set(key, { kind: 'raise', ferret, question });
      throw error;
    }
  }

  /**
   * Says on the Agenda that the owner's words beside an answer did not reach the ferret, once per `sendId` (the id of the send that
   * could not be made): the form took the pick, the words did not, and nothing else would tell the person who wrote them.
   */
  async wordsLost(ferret: string, words: string, sendId: string, answerUnknown = false): Promise<void> {
    const name = await this.#name(ferret);
    const who = name === undefined || unclean(name) ? 'the ferret' : name;
    const raise = {
      kind: 'notice' as const,
      title: clipAtWord(`Your words did not reach ${who}`, NOTICE_TITLE_LENGTH),
      why: answerUnknown
        ? 'Nobody can say whether your answer arrived, and the words you wrote with it were not sent. Look in its chat, then send them again.'
        : 'Your answer went in, but the words you wrote with it did not reach the ferret. Send them again in its chat.',
      howToResolve: 'Send the words to the ferret again.',
      context: clipLines(words, MAX_CONTEXT),
      urgency: 2,
      about: { kind: 'ferret' as const, ref: ferret },
      from: ferret,
      raisedBy: 'daemon' as const,
    };
    await this.asks.raise(raise, {
      requestId: requestIdOf('words-lost', sendId),
      raiseKey: `conversation.words:${sendId}`,
    });
  }

  /** That exact question is over (answered, retired by the transcript or withdrawn): its card is closed. */
  async close(ferret: string, toolUseId: string, reason: QuestionCloseReason): Promise<void> {
    await this.#closeEntry(questionEntry(ferret, toolUseId), reason);
  }

  async #closeEntry(entry: QuestionEntry, reason: QuestionCloseReason): Promise<void> {
    this.#naming.delete(entry);
    for (const pass of this.#passes) pass.add(entry);
    // Whatever was owed to raise for it is moot now.
    this.#owed.delete(`raise:${entry}`);
    this.#waiting.delete(`raise:${entry}`);
    try {
      const input = closeInputOf(reason);
      for (const ask of (await this.asks.find({ key: questionKey(entry), state: ['open'] })).rows)
        await this.asks.close(ask.id, input, { requestId: requestIdOf('close', ask.id, input) });
      this.#owed.delete(`close:${entry}`);
    } catch (error) {
      this.#owed.set(`close:${entry}`, { kind: 'close', entry, reason });
      throw error;
    }
  }

  /**
   * The open cards that could be a question's: a form or a reply about a ferret, waiting on the owner. (v2 lists no asks by
   * raiser, so each is read once to see whether its raise key is a question's; a snoozed card is not listed and is left.)
   */
  async #openCards(): Promise<readonly AskRow[]> {
    const cards: AskRow[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_RECONCILE_PAGES; page += 1) {
      const read = await this.asks.find({
        in: 'me',
        type: ['form', 'reply'],
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      cards.push(...read.rows.filter(row => row.about.kind === 'ferret'));
      if (read.next === null) break;
      cursor = read.next;
    }
    return cards;
  }

  /** Tries again what failed before; cheap (nothing is read) when nothing is owed. A failure stays owed. */
  async settle(): Promise<void> {
    for (const [key, owed] of [...this.#owed]) {
      // Closed (or replaced by a newer failure) while an earlier one in this pass was waiting: it is no longer owed.
      if (this.#owed.get(key) !== owed) continue;
      // A board that said "full" is asked again when it changes, not on every look.
      if (this.#waiting.has(key)) continue;
      try {
        if (owed.kind === 'raise') await this.raise(owed.ferret, owed.question);
        else await this.#closeEntry(owed.entry, owed.reason);
      } catch {
        // Still owed; the next look tries again.
      }
    }
  }

  /** The board changed (an item was answered or closed): what it refused for now is asked again, once. */
  async retryWaiting(): Promise<void> {
    if (this.#waiting.size === 0) return;
    for (const key of [...this.#waiting]) {
      const owed = this.#owed.get(key);
      if (owed?.kind !== 'raise') {
        this.#waiting.delete(key);
        continue;
      }
      try {
        // Refused for now again, it stays waiting and says nothing a second time (it is still in `#waiting`).
        await this.raise(owed.ferret, owed.question);
      } catch {
        // Asks could not be reached: it stays owed, and the next look tries again.
      }
    }
  }

  /** How many raises the board refused for now and that wait for it to change. */
  get waiting(): number {
    return this.#waiting.size;
  }

  /**
   * Makes the Agenda say what the stored questions say: every stored question has its card (idempotently), and a card
   * of this plugin's own keys (`conversation.question:`) whose question is no longer stored (a clear that never reached
   * Asks, a crash between the two) is closed. `stored` is the question each ferret holds NOW, read without failure: an
   * unreadable file is the caller's to refuse, never "no question", or every card would be closed. Throws when Asks
   * cannot be read or a raise cannot be made; a card that cannot be closed is owed (see {@link settle}) and the pass goes on.
   */
  async reconcile(stored: ReadonlyMap<string, Question>): Promise<void> {
    // The questions closed while this pass runs are over: the pass never raises them (it read them as stored earlier).
    const closedDuring = new Set<QuestionEntry>();
    this.#passes.add(closedDuring);
    try {
      await this.#reconcile(stored, closedDuring);
    } finally {
      this.#passes.delete(closedDuring);
    }
  }

  async #reconcile(stored: ReadonlyMap<string, Question>, closedDuring: ReadonlySet<QuestionEntry>): Promise<void> {
    const wanted = new Set<string>();
    for (const [ferret, question] of stored) wanted.add(questionEntry(ferret, question.toolUseId));
    for (const ask of await this.#openCards()) {
      const entry = entryOfKey((await this.asks.show(ask.id))?.raiseKey);
      if (entry === undefined || wanted.has(entry)) continue;
      try {
        await this.#closeEntry(entry, 'withdrawn');
      } catch {
        // Owed by `#closeEntry`: the next settle closes it; the rest of the pass is not held up by one card.
      }
    }
    for (const [ferret, question] of stored)
      if (!closedDuring.has(questionEntry(ferret, question.toolUseId))) await this.raise(ferret, question);
  }
}
