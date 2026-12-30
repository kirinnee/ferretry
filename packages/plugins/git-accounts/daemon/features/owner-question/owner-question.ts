/**
 * ONE QUESTION TO THE OWNER WHOSE YES LETS ONE ACT THROUGH: a merge, a push to the default branch, a GitHub command that stands at
 * Ask me. Who may ask, what is asked and what is done with a yes is the caller's; this file owns the question itself:
 * - the same act asked again is the SAME question (the ask's id is stored under the act's identity, so a restart finds it too);
 * - it closes by itself when its time is over ({@link QuestionKind.openMs}), and a yes that comes later is refused where it is given;
 * - an answer lives as long as its question, or a time of its own that begins at the press ({@link QuestionKind.answerMs});
 * - only a plain yes of a paired device is a yes. Words beside it are handed to the ferret and nothing goes through.
 *
 * ONE CLASS FOR ALL OF THEM, and one instance: Asks takes one answer check per plugin, so a second one would silence the first.
 */
import { randomUUID } from 'node:crypto';
import {
  ANSWER_IN_APP,
  type AnswerInput,
  type AsksApiV2,
  type AskFull,
  type AskId,
  clipAtWord,
  isDevice,
  type RaiseInput,
} from '@ferretry/core-asks/contract/v2';

export interface OwnerQuestionDeps {
  /** The machine's agenda; `undefined` when there is none. */
  readonly asks: () => AsksApiV2 | undefined;
  readonly nowMs: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** Runs `fn` once, `ms` from now (the kernel's clock): what closes an unanswered ask at its deadline. */
  readonly after: (ms: number, fn: () => void) => void;
  /** Hears each answered question of a kind that {@link QuestionKind.tells}, also the ones answered while the daemon was off. May hear one twice. */
  readonly answered?: (row: AskFull) => Promise<void>;
}

/** Where the caller keeps which question belongs to this act, across restarts. */
export interface QuestionBook {
  /** One at a time per act: `next` is handed the question that stands there and answers the one that counts now (that one, or a new one). */
  readonly hold: (
    next: (current: string | undefined) => Promise<string>,
  ) => Promise<{ readonly ask: string } | { readonly refused: string }>;
  /** Asked right before a NEW question is raised: a sentence when there is no room for one. */
  readonly full?: () => string | undefined;
  /** Whether what was answered there was already used: then the next call asks the owner anew. */
  readonly used: (ask: string) => Promise<boolean>;
  /** Durable one-time use of it: `false` when it was used before or could not be written down. */
  readonly use: (ask: string) => Promise<boolean>;
}

/** What the ferret is told, one sentence per outcome. */
export interface QuestionWords {
  readonly noAgenda: string;
  readonly expired: string;
  readonly closed: string;
  readonly notOwner: string;
  readonly waiting: (ask: string) => string;
  readonly no: (ask: string, words: string | undefined) => string;
  readonly unclear: (ask: string, words: string) => string;
}

/** A kind of question: how its asks are known again, in the store and after a restart. */
export interface QuestionKind {
  /**
   * What the raise key of each starts with. Asks takes a yes from a paired device alone by it (`RIGHT_QUESTIONS`), and a question
   * stored under an identity whose key starts otherwise is never read, only replaced.
   */
  readonly key: string;
  /** What the ids of its closes start with. */
  readonly name: string;
  /** A restart finds the open ones by their title. Absent: by {@link key}. */
  readonly title?: { readonly search: string; readonly pattern: RegExp };
  /** An answer is handed on (`answered`) shortly after the press: the raiser tells its ferret. */
  readonly tells?: true;
  /** The options that are a yes, and the ones that are a no. */
  readonly yes: readonly string[];
  readonly no: readonly string[];
  /** How long the question stays open, from when it was raised. */
  readonly openMs: number;
  /** How long an answer counts, from the press. Absent: as long as the question would have stayed open. */
  readonly answerMs?: number;
  /** Said to the owner who answers after the deadline. */
  readonly late: string;
}

export interface OwnerQuestion {
  readonly kind: QuestionKind;
  readonly book: QuestionBook;
  /** The hash of exactly what a yes lets through. */
  readonly identity: string;
  /** Stands in the raise key right after the kind's own: what the page may know of this one question (`right-questions.ts`). */
  readonly mark?: string;
  readonly raise: RaiseInput;
  /** How long this call waits for the answer before it says "still waiting"; a retry waits again. */
  readonly waitMs: number;
  readonly words: QuestionWords;
  /** Asked at each look while it waits: a sentence when nothing may go through any more, whatever the answer is. */
  readonly ended?: () => Promise<string | undefined>;
}

export type OwnerAnswer =
  | { readonly yes: true; readonly ask: string }
  /** `ask` once a question stands. */
  | { readonly yes: false; readonly sentence: string; readonly waiting?: true; readonly ask?: string };

const POLL_MS = 2_000;
/** Longer than a look: a command that waits hears the answer itself before the raiser is told. */
const TELL_MS = 2 * POLL_MS;
/** The most open questions of a kind a restart looks through. */
const MAX_PAGES = 20;
/** The longest part of the owner's words a refusal carries (a whole refusal is at most 1,000 characters). */
const MAX_WORDS = 500;

export const oneLine = (text: string, max: number): string =>
  text
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, max);

/** What an answer says about the act. Only a plain yes is a yes; `nothing` is an answer that says neither (a Done, another option). */
export type Said =
  | { readonly kind: 'yes' | 'nothing' }
  | { readonly kind: 'no'; readonly words?: string }
  | { readonly kind: 'words'; readonly words: string };

/**
 * The owner's answer. A press is `choose` with that very label (or the option's id); `approve` and `reject` say the same. WORDS BESIDE A YES
 * are no yes: they may hold a condition ("yes, but first …"), and a condition must not be lost.
 */
function saidBy(answer: Pick<AnswerInput, 'effect' | 'choice' | 'text'>, kind: QuestionKind): Said {
  const { effect, choice, text } = answer;
  const chose = (labels: readonly string[]): boolean =>
    effect === 'choose' && choice !== undefined && labels.includes(choice);
  // Blanks alone are no words.
  const words = clipAtWord(oneLine(text ?? '', 2 * MAX_WORDS), MAX_WORDS) || undefined;
  if (effect === 'reject' || chose(kind.no)) return { kind: 'no', ...(words === undefined ? {} : { words }) };
  if (words !== undefined) return { kind: 'words', words };
  return { kind: effect === 'approve' || chose(kind.yes) ? 'yes' : 'nothing' };
}

/** There is no room for a new question: ends the caller's own bookkeeping with nothing written. */
class NoRoom extends Error {}

const isOwner = (by: string): boolean => by === 'host' || by.startsWith('device:');

export class OwnerQuestions {
  /** Asks with a deadline timer running in this process. */
  readonly #armed = new Set<string>();
  /** The agenda handles the answer check is registered on. */
  readonly #attached = new WeakSet<object>();

  constructor(
    private readonly deps: OwnerQuestionDeps,
    private readonly kinds: readonly QuestionKind[],
  ) {}

  /**
   * Takes the deadline into the ask's own life, so it does not depend on anybody running the command again:
   * - a timer closes each question at its deadline, with no second command;
   * - an answer that arrives after the deadline is refused where it is given, so the owner is told instead of approving
   *   something that does nothing;
   * - after a restart, the questions still open are found again and given their timers.
   * Safe to call as often as you like; it does nothing the second time for the same agenda.
   */
  async attach(): Promise<boolean> {
    const asks = this.deps.asks();
    if (asks === undefined) return false;
    if (this.#attached.has(asks)) return true;
    this.#attached.add(asks);
    asks.registerSource({
      apply: async answer => {
        const row = await asks.show(answer.ask);
        if (row === undefined) return 'applied';
        const kind = this.kinds.find(each => row.raiseKey?.startsWith(each.key) === true) ?? this.#first();
        if (!this.#past(row.at, kind.openMs)) {
          if (kind.tells === true) this.deps.after(TELL_MS, () => void this.#tell(asks, row.id));
          return 'applied';
        }
        // Closing waits for the answer call to finish: the store is mid-answer right now.
        this.deps.after(0, () => void this.#expire(asks, kind, row.id));
        return { refused: kind.late };
      },
    });
    // The scan is a courtesy; every ask is armed when it is raised, and an answer is checked either way.
    for (const kind of this.kinds) await this.#scan(asks, kind).catch(() => undefined);
    return true;
  }

  async #scan(asks: AsksApiV2, kind: QuestionKind): Promise<void> {
    if (kind.title !== undefined) {
      const { search, pattern } = kind.title;
      const open = await asks.find({ state: ['open'], search, limit: 100 });
      for (const row of open.rows)
        if (pattern.test(row.title) && (row.raiser === undefined || row.raiser === 'git-accounts'))
          this.#arm(asks, kind, row.id, Date.parse(row.at));
      return;
    }
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const found = await asks.find({
        state: ['open'],
        keyPrefix: kind.key,
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of found.rows) this.#arm(asks, kind, row.id, Date.parse(row.at));
      if (found.next === null) break;
      cursor = found.next;
    }
    if (kind.tells !== true) return;
    const answered = await asks.find({ state: ['answered'], keyPrefix: kind.key, limit: 200 });
    for (const row of answered.rows) await this.#tell(asks, row.id);
  }

  /** Hands an answer that still counts to the raiser. A failure is no loss of the answer: the next run of the command finds it. */
  async #tell(asks: AsksApiV2, id: string): Promise<void> {
    const row = await asks.show(id as AskId).catch(() => undefined);
    const kind = this.kinds.find(each => row?.raiseKey?.startsWith(each.key) === true);
    if (row === undefined || kind === undefined || row.state === 'open' || this.#over(kind, row)) return;
    await this.deps.answered?.(row).catch(() => undefined);
  }

  /** What the owner's answer to a closed question says, if it is the owner's and a yes is a paired device's. */
  async said(kind: QuestionKind, id: string): Promise<Said | undefined> {
    const answer = (await this.deps.asks()?.answers({ ask: id as AskId }))?.rows.at(-1);
    if (answer === undefined || !isOwner(answer.by)) return undefined;
    const said = saidBy(answer.answer, kind);
    return said.kind === 'yes' && !isDevice(answer.by) ? undefined : said;
  }

  /** The plain yes that stands on a closed question: which button, which device and when; `undefined` when there is none. */
  async yes(
    kind: QuestionKind,
    id: string,
  ): Promise<{ readonly choice: string | undefined; readonly by: string; readonly at: number } | undefined> {
    const answer = (await this.deps.asks()?.answers({ ask: id as AskId }))?.rows.at(-1);
    if (answer === undefined || !isDevice(answer.by) || saidBy(answer.answer, kind).kind !== 'yes') return undefined;
    return { choice: answer.answer.choice, by: answer.by, at: Date.parse(answer.at) };
  }

  #first(): QuestionKind {
    return this.kinds[0] as QuestionKind;
  }

  /** Whether `ms` have gone by since `from`; a time nobody can read is past. */
  #past(from: string | undefined, ms: number): boolean {
    const age = this.deps.nowMs() - Date.parse(from ?? '');
    return !Number.isFinite(age) || age >= ms;
  }

  /** Whether what stands on this question counts for nothing any more. */
  #over(kind: QuestionKind, row: AskFull): boolean {
    if (row.state === 'open' || kind.answerMs === undefined) return this.#past(row.at, kind.openMs);
    // Closed by this file (its time was over, its ferret ended): nobody said anything. The owner's own close is an answer of its kind.
    const unanswered = row.closeReason !== undefined && row.closeReason !== 'dismissed';
    return unanswered || this.#past(row.closedAt, kind.answerMs);
  }

  #arm(asks: AsksApiV2, kind: QuestionKind, id: string, raisedAt: number): void {
    if (this.#armed.has(id) || !Number.isFinite(raisedAt)) return;
    this.#armed.add(id);
    this.deps.after(Math.max(0, raisedAt + kind.openMs - this.deps.nowMs()), () => void this.#expire(asks, kind, id));
  }

  /** The timer: closes the ask when it is still open at its deadline. A clock that fired early arms it again. */
  async #expire(asks: AsksApiV2, kind: QuestionKind, id: string): Promise<void> {
    this.#armed.delete(id);
    try {
      const row = await asks.show(id as AskId);
      if (row === undefined || row.state !== 'open') return;
      const left = Date.parse(row.at) + kind.openMs - this.deps.nowMs();
      if (left > 0) return this.#arm(asks, kind, id, Date.parse(row.at));
      await asks.close(row.id, { reason: 'expired' }, { requestId: `${kind.name}-expired:${row.id}` });
    } catch {
      // A close that failed is tried again when the question is next looked at; it is never answerable late (see attach).
    }
  }

  /** The owner's answer to this act: raises the question the first time, finds it again after that, and waits a moment on it. */
  async ask(question: OwnerQuestion): Promise<OwnerAnswer> {
    await this.attach();
    const asks = this.deps.asks();
    const { kind, words } = question;
    if (asks === undefined) return { yes: false, sentence: words.noAgenda };
    let isNew = false;
    const hold = question.book.hold(async current => {
      const row = current === undefined ? undefined : await asks.show(current as AskId);
      // A yes already spent buys nothing more (the send may have failed): the owner is asked again.
      const spent = row !== undefined && (await question.book.used(row.id));
      if (row !== undefined && row.raiseKey?.startsWith(kind.key) !== true) {
        // Not of this kind ({@link QuestionKind.key}): whatever lies on it lets nothing through, the owner is asked anew.
        if (row.state === 'open')
          await asks.close(row.id, { reason: 'superseded' }, { requestId: `${kind.name}-superseded:${row.id}` });
      } else if (row !== undefined && !spent) {
        if (!this.#over(kind, row)) return row.id;
        if (row.state === 'open')
          await asks.close(row.id, { reason: 'expired' }, { requestId: `${kind.name}-expired:${row.id}` });
      }
      const full = question.book.full?.();
      if (full !== undefined) throw new NoRoom(full);
      const once = randomUUID();
      isNew = true;
      return String(
        await asks.raise(question.raise, {
          requestId: `${kind.name}:${once}`,
          raiseKey: `${kind.key}${question.mark ?? ''}${question.identity}:${once}`,
        }),
      );
    });
    const held = await hold.catch((error: unknown) => {
      if (error instanceof NoRoom) return { refused: error.message };
      throw error;
    });
    if ('refused' in held) return { yes: false, sentence: held.refused };
    const raised = held.ask;
    // The deadline timer: the question closes itself, whoever is or is not asking again.
    const created = await asks.show(raised as AskId).catch(() => undefined);
    if (created !== undefined) this.#arm(asks, kind, created.id, Date.parse(created.at));
    const first = await this.#look(asks, question, raised);
    if (first !== undefined && (first.yes || first.waiting !== true)) return first;
    // A short wait, so a ferret that asked and an owner who is looking agree in one call; otherwise the ferret runs it again.
    for (let waited = 0; waited < question.waitMs; waited += POLL_MS) {
      await this.deps.sleep(Math.min(POLL_MS, question.waitMs - waited));
      const ended = await question.ended?.();
      if (ended !== undefined) return { yes: false, sentence: ended };
      const answer = await this.#look(asks, question, raised);
      if (answer !== undefined && (answer.yes || answer.waiting !== true)) return answer;
    }
    // Said once, with the first answer: an item of the same ferret that waits too may be about this very thing.
    const beside = isNew ? await this.#beside(asks, question, raised) : '';
    return { yes: false, sentence: `${words.waiting(raised)}${beside}`, waiting: true, ask: raised };
  }

  async #beside(asks: AsksApiV2, { raise }: OwnerQuestion, raised: string): Promise<string> {
    if (raise.about?.kind !== 'ferret') return '';
    const said = await asks.besideItem?.(raise.about.ref, raised as AskId).catch(() => undefined);
    return said === undefined ? '' : ` ${said}`;
  }

  /** What stands on the question right now; `undefined` when nothing that says something does. */
  async #look(asks: AsksApiV2, question: OwnerQuestion, raised: string): Promise<OwnerAnswer | undefined> {
    const { kind, words } = question;
    const refuse = (sentence: string): OwnerAnswer => ({ yes: false, sentence, ask: raised });
    const row = await asks.show(raised as AskId);
    if (row === undefined) return undefined;
    if (this.#over(kind, row)) {
      if (row.state === 'open')
        await asks.close(row.id, { reason: 'expired' }, { requestId: `${kind.name}-expired:${row.id}` });
      return refuse(words.expired);
    }
    if (row.state === 'dismissed' || row.state === 'archived') return refuse(words.closed);
    // The answer that CLOSED the question is its last: a question asked back leaves it open and comes before.
    const answer = (await asks.answers({ ask: row.id as AskId })).rows.at(-1);
    if (answer !== undefined && row.state !== 'open') {
      if (!isOwner(answer.by)) return refuse(words.notOwner);
      const said = saidBy(answer.answer, kind);
      // Asks already refuses a yes that is no paired device's; said once more where it is read.
      if (said.kind === 'yes' && !isDevice(answer.by)) return refuse(`${ANSWER_IN_APP} (^${row.id})`);
      if (said.kind === 'yes') return { yes: true, ask: row.id };
      if (said.kind === 'no') return refuse(words.no(row.id, said.words));
      if (said.kind === 'words') {
        // Told once: the question is spent by it, so the next try asks the owner anew.
        await question.book.use(row.id);
        return refuse(words.unclear(row.id, said.words));
      }
    }
    return row.state === 'open'
      ? { yes: false, sentence: words.waiting(row.id), waiting: true, ask: raised }
      : undefined;
  }
}
