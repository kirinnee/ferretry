/**
 * THE REQUEST COACH: one look at the fleet that tells a ferret which ended its turn on a question to the owner, with no
 * Request open, to raise one (`request-coaching.ts` holds the rule; this module holds the order of the reads and the acts).
 *
 * THE ORDER IS THE SAFETY. Each step can only END the ferret's turn at the coach, never widen it:
 *   1. the Warden is on and may nudge alone, else nothing is read;
 *   2. the cheap candidate test over the fleet (no I/O);
 *   3. the ferret's open Requests, then its transcript tail (an unreadable one leaves the ferret alone, UNREMEMBERED, so the next look
 *      tries again);
 *   4. the owner's hold (a person at the ferret, an open input card, a page handed to them);
 *   5. the turn is CLAIMED in the memory (a write that fails sends nothing);
 *   6. everything that may have moved while the claim was written is read again, the owner's hold LAST (see `mayStill`): the ferret is at
 *      the same ended turn, the Warden may still speak (its setting, a machine that is not overloaded), the ferret is idle, its ask is as it
 *      was, and only then is nobody sat at the ferret. The word is typed with nothing awaited after that read. A ferret that may not be
 *      spoken to just now gives its claim back, so the same turn is looked at again later;
 *   7. a word that could not be typed at once is TAKEN BACK from the queue: one that waited would arrive at another turn, or at a person.
 *
 * TWO LOOKS, NEVER MIXED. A ferret with NO ask open is looked at for a MISSING ask (the steps above). A ferret with an ask of its own open
 * (`ask-news`) is looked at for the WRONG KIND of ask, and only for that: the whole ask is read and must be plainly news, the ferret itself
 * (not the fleet's reading of it) must be idle at its prompt, and the ask is judged by its OWN id in the told-asks memory, never by the turn.
 * It is told about that ask once, naming it. Both reads are repeated after the claim, and a missing-ask word turns over if an ask is open.
 *
 * A turn judged "not a question" is remembered too, so a quiet ferret costs one transcript read per turn and not one per look.
 * A send that threw is remembered as `failed` (one try per turn), never retried in a loop.
 *
 * Pure but for its ports.
 */
import {
  coachCandidate,
  coachMessage,
  endsOnQuestion,
  newsCoachMessage,
  type CoachKind,
  type CoachMemory,
  type CoachOutcome,
} from './request-coaching.ts';
import type { MachineMembersStore } from './machine-notices.ts';
import type { WardenSessionView } from './types.ts';

/** What the ferret said last, as far as the coach reads it. */
export interface CoachLastWords {
  /** The text of the ferret's newest message of its own, when nothing (no owner message, no tool call) came after it. */
  readonly text: string | undefined;
}

/** A verified news ask: its id (`A12`) and the reference it is cited by (`^A12`). */
export interface NewsAsk {
  readonly id: string;
  readonly ref: string;
}

export interface RequestCoachPorts {
  /** Whether the Warden may speak right now: it is on, the owner lets it nudge alone and the machine is not overloaded. */
  allowed(): Promise<boolean>;
  fleet(): Promise<readonly WardenSessionView[]>;
  /** Whether the ferret has a Request (an ask of its own that wants an answer) open. Throws when it cannot be read. */
  hasOpenRequest(sessionId: string): Promise<boolean>;
  /**
   * The ferret's own open Request that is VERIFIED to be only news (the whole ask was read and judged), skipping the ids in `skip` (asks
   * already told), or `undefined` when there is none or the words do not make it plain. Anything unreadable is not news. Throws when the
   * ferret's asks cannot be listed.
   */
  newsOnlyRequest(sessionId: string, skip: ReadonlySet<string>): Promise<NewsAsk | undefined>;
  /** Every ask id open on the machine now (a question kind). Throws when it cannot be read. */
  openAskIds(): Promise<ReadonlySet<string>>;
  /**
   * Whether the ferret ITSELF (not the fleet's reading of it) is idle at its prompt: not working, not starting, not stopped. A ferret with
   * an ask open reads as waiting even mid-turn, so the wrong-kind word needs this. Throws when it cannot be read.
   */
  ferretIdle(sessionId: string): Promise<boolean>;
  /** The last words. `undefined` when the transcript cannot be read. */
  lastWords(sessionId: string): Promise<CoachLastWords | undefined>;
  /** Why the ferret must not be spoken to right now (someone holds it), or `undefined`. Total: a check that cannot be made is a reason. */
  ownerHold(sessionId: string): Promise<string | undefined>;
  /**
   * Type the word into the ferret now. `withdrawn`: it had to wait in the queue, and was taken back before it was typed. Throws when it
   * did not go.
   */
  nudge(sessionId: string, message: string): Promise<'sent' | 'withdrawn'>;
  /**
   * ONE memory, ONE write per claim: ferret id → [turn, judged] for the missing-ask look, and `ask:<id>` → [told] for each ask already told
   * to move to the Inbox. They share a write so a claim is either wholly there or not at all (two writes could leave an ask silenced with no
   * word typed). A damaged memory must THROW from `read` and from `write` (it reads as unknown, never as empty): an empty one would say a
   * word a second time.
   */
  memory: MachineMembersStore;
  record(type: string, data: Readonly<Record<string, unknown>>): void;
  nowMs(): number;
}

/** What one look did, for the caller's journal and the tests. */
export interface CoachLook {
  readonly coached: readonly string[];
  readonly checked: readonly string[];
  readonly failed: readonly string[];
}

/** The memory key of an ask already told, beside the ferret keys. */
const ASK_KEY = 'ask:';

/** The asks remembered as already told: a told ask whose ask is still open is NEVER forgotten (it would be told again). */
export const COACH_KIND_KEEP = 200;

/** How long a ferret whose word had to be taken back is left alone, so a pane that cannot be typed at is not tried every look. */
export const COACH_WITHDRAWN_PAUSE_MS = 5 * 60_000;

const EMPTY: CoachLook = { coached: [], checked: [], failed: [] };

export class WardenRequestCoach {
  /** Ferret → when a word to it was last taken back. Memory only: after a restart it is simply tried again. */
  private readonly withdrawnAt = new Map<string, number>();
  /** Ferret → the turn (the oldest ask's instant) at which a word about a news ask threw. Memory only, like `withdrawnAt`. */
  private readonly failedTurn = new Map<string, string>();

  constructor(private readonly ports: RequestCoachPorts) {}

  async look(): Promise<CoachLook> {
    const ports = this.ports;
    if (!(await ports.allowed())) return EMPTY;
    const fleet = await ports.fleet();
    const byId = new Map(fleet.map(session => [session.config.id, session]));
    // A memory that cannot be read, or is damaged, means nothing is said at all this look: never a second word for one turn or ask.
    let held: Readonly<Record<string, readonly string[]>>;
    try {
      held = await ports.memory.read();
    } catch (error) {
      ports.record('fleet.warden_request_coach_unread', { reason: String(error).slice(0, 200) });
      return EMPTY;
    }
    const memory: Record<string, readonly string[]> = {};
    // A ferret that is gone from the fleet is forgotten; one still there keeps its judged turn. A told ask is kept until its ask is closed.
    for (const [id, value] of Object.entries(held)) if (id.startsWith(ASK_KEY) || byId.has(id)) memory[id] = value;
    for (const id of this.withdrawnAt.keys()) if (!byId.has(id)) this.withdrawnAt.delete(id);
    for (const id of this.failedTurn.keys()) if (!byId.has(id)) this.failedTurn.delete(id);
    let changed = Object.keys(memory).length !== Object.keys(held).length;
    const toldIds = (): ReadonlySet<string> =>
      new Set(
        Object.keys(memory)
          .filter(key => key.startsWith(ASK_KEY))
          .map(key => key.slice(ASK_KEY.length)),
      );
    const coached: string[] = [];
    const checked: string[] = [];
    const failed: string[] = [];
    const remember = (id: string, turnKey: string, outcome: CoachOutcome): void => {
      memory[id] = [turnKey, outcome];
      changed = true;
    };
    /** Writes the memory now, in ONE write. `false` when it could not be written: the caller then does nothing that must not repeat. */
    const persist = async (): Promise<boolean> => {
      try {
        await ports.memory.write(memory);
        changed = false;
        return true;
      } catch (error) {
        ports.record('fleet.warden_request_coach_unsaved', { reason: String(error).slice(0, 200) });
        return false;
      }
    };
    /**
     * Room for one more told ask. A full memory forgets only the asks that are NO LONGER OPEN, oldest first; when it is still full the
     * ferret is told nothing new (a told ask that is forgotten while open is told again). An unreadable board is no room.
     */
    const makeRoom = async (): Promise<boolean> => {
      const told = Object.keys(memory).filter(key => key.startsWith(ASK_KEY));
      if (told.length < COACH_KIND_KEEP) return true;
      const open = await ports.openAskIds();
      let count = told.length;
      for (const key of told) {
        if (count < COACH_KIND_KEEP) break;
        if (open.has(key.slice(ASK_KEY.length))) continue;
        delete memory[key];
        changed = true;
        count -= 1;
      }
      return count < COACH_KIND_KEEP;
    };
    for (const session of fleet) {
      const id = session.config.id;
      const verdict = coachCandidate(session, byId, memory as CoachMemory, ports.nowMs());
      if (verdict.kind === 'skip') continue;
      if (ports.nowMs() - (this.withdrawnAt.get(id) ?? Number.NEGATIVE_INFINITY) < COACH_WITHDRAWN_PAUSE_MS) continue;
      // A look can take a while: an owner who switched it off, or a machine that filled up, ends it here.
      if (!(await ports.allowed())) break;
      const { turnKey, look } = verdict;
      if (look === 'ask-news' && this.failedTurn.get(id) === turnKey) continue;
      // A read that threw proves nothing: the ferret is left alone and judged again at the next look.
      let hold: string | undefined;
      /** The ask that is only news, when this look is about the WRONG KIND of ask and not about a missing one. */
      let newsAsk: NewsAsk | undefined;
      try {
        if (look === 'ask-news') {
          // An ask is judged by its own id (the told-asks memory) and never marks the turn: the oldest open ask names the turn, so a
          // newer news ask must stay visible behind an older real one.
          newsAsk = await ports.newsOnlyRequest(id, toldIds());
          if (newsAsk === undefined) continue;
          // A ferret with an ask open reads as waiting even while it works: only one idle at its own prompt is spoken to.
          if (!(await ports.ferretIdle(id))) continue;
          if (!(await makeRoom())) continue;
        } else {
          if (await ports.hasOpenRequest(id)) {
            remember(id, turnKey, 'checked');
            checked.push(id);
            continue;
          }
          const words = await ports.lastWords(id);
          if (words === undefined) continue;
          if (words.text === undefined || !endsOnQuestion(words.text)) {
            remember(id, turnKey, 'checked');
            checked.push(id);
            continue;
          }
        }
        hold = await ports.ownerHold(id);
      } catch (error) {
        ports.record('fleet.warden_request_coach_unread', { sessionId: id, reason: String(error).slice(0, 200) });
        continue;
      }
      if (hold !== undefined) {
        ports.record('fleet.warden_request_coach_held', { sessionId: id, reason: hold.slice(0, 200) });
        continue;
      }
      // THE CLAIM COMES FIRST, one ferret at a time: this turn (or ask) is written down as taken BEFORE a word is typed, so a
      // restart, a refused write or a send nobody saw land can never make a second note for the same one. A claim that
      // cannot be written means nothing is sent, and the ferret stays quiet until the next look.
      const { [id]: earlier } = memory;
      const askKey = newsAsk === undefined ? undefined : ASK_KEY + newsAsk.id;
      if (askKey === undefined) remember(id, turnKey, 'claimed');
      else {
        memory[askKey] = ['claimed'];
        changed = true;
      }
      if (!(await persist())) {
        // One write that did not land: nothing is claimed, here or in the store.
        if (askKey === undefined) {
          if (earlier === undefined) delete memory[id];
          else memory[id] = earlier;
        } else delete memory[askKey];
        continue;
      }
      /** Nothing was typed, so the claim is given back. If that cannot be written it stands, and the ferret is left quiet. */
      const giveBack = async (): Promise<void> => {
        if (askKey === undefined) {
          if (earlier === undefined) delete memory[id];
          else memory[id] = earlier;
        } else delete memory[askKey];
        changed = true;
        await persist();
      };
      const now = await this.mayStill(id, turnKey, look, newsAsk, toldIds());
      if (now === 'turn_over') {
        // It stopped, or began another turn, or the ask moved on: this one is past, and a stop stays stopped. A news ask is not the turn's:
        // nothing was typed, so its claim is given back (it is looked at again, and told once, when it is plainly news again).
        ports.record('fleet.warden_request_coach_ended', { sessionId: id });
        if (newsAsk === undefined) remember(id, turnKey, 'failed');
        else await giveBack();
        failed.push(id);
        continue;
      }
      if (now === 'not_now') {
        ports.record('fleet.warden_request_coach_held', { sessionId: id, reason: 'it may not be spoken to just now' });
        await giveBack();
        continue;
      }
      try {
        if (
          (await ports.nudge(id, newsAsk === undefined ? coachMessage() : newsCoachMessage(newsAsk))) === 'withdrawn'
        ) {
          this.withdrawnAt.set(id, ports.nowMs());
          ports.record('fleet.warden_request_coach_held', { sessionId: id, reason: 'it could not be typed at once' });
          await giveBack();
          continue;
        }
        if (newsAsk === undefined) remember(id, turnKey, 'coached');
        coached.push(id);
      } catch (error) {
        // A send that threw (the Mailbox refuses a stopped ferret) is not repeated this turn, nor for this ask.
        ports.record('fleet.warden_request_coach_failed', { sessionId: id, reason: String(error).slice(0, 200) });
        // Once per turn: the turn is remembered as failed, and a news ask (judged by its own id, never by the turn) is given back and
        // left alone for this turn in memory, so it is neither silenced for good nor tried at every look.
        if (newsAsk === undefined) remember(id, turnKey, 'failed');
        else {
          this.failedTurn.set(id, turnKey);
          await giveBack();
        }
        failed.push(id);
      }
    }
    // The outcomes are only for the log's sake: the claim already holds the turn, so a refused write here costs nothing.
    if (changed) await persist();
    return { coached, checked, failed };
  }

  /**
   * The last look, after the claim and right before the send. `turn_over`: the ferret is no longer at that ended turn (it stopped, works
   * again, declared a wait), a missing-ask word now has an ask open, or the news ask is no longer the same open one. `not_now`: it is,
   * but it may not be spoken to, it is not idle at its own prompt, or one of the reads failed.
   *
   * THE ORDER OF THE READS: the ferret's turn, then `allowed()`, then the raw idle read, then the ask re-read (absence of an ask for the
   * missing word, the same still-news ask for the news word), and the owner's HOLD LAST: a hold opened during any earlier read is seen by the
   * one after it. Nothing is awaited between the hold read and `ports.nudge`.
   *
   * DECLARED GAP: a word typed in the milliseconds between the hold read and Mailbox's own typing cannot be recalled (the Mailbox send
   * path cannot be made atomic with these reads); the missing-ask coach of PR 3843 has the same window. What is bounded: the word is
   * taken back from the queue when it had to wait (`sayNowOrTakeBack`), and it is said once per ask or turn.
   */
  private async mayStill(
    id: string,
    turnKey: string,
    look: CoachKind,
    newsAsk: NewsAsk | undefined,
    told: ReadonlySet<string>,
  ): Promise<'yes' | 'turn_over' | 'not_now'> {
    const ports = this.ports;
    try {
      const byId = new Map((await ports.fleet()).map(session => [session.config.id, session]));
      const session = byId.get(id);
      const verdict = session === undefined ? undefined : coachCandidate(session, byId, {}, ports.nowMs());
      // The two looks never mix: a ferret that now reads as the other kind is not the one that was judged.
      if (verdict?.kind !== 'candidate' || verdict.look !== look) return 'turn_over';
      if (newsAsk === undefined && verdict.turnKey !== turnKey) return 'turn_over';
      if (!(await ports.allowed())) return 'not_now';
      if (newsAsk === undefined) {
        // A missing-ask word is only for a ferret with NO ask open: one that raised an ask meanwhile (or whose read was a blip) is past it.
        if (await ports.hasOpenRequest(id)) return 'turn_over';
      } else {
        // The ferret itself is idle at its prompt, and the ask it is about is still the same open one, still plainly news: closed or
        // changed meanwhile, there is nothing to move.
        if (!(await ports.ferretIdle(id))) return 'not_now';
        const skip = new Set([...told].filter(key => key !== newsAsk.id));
        if ((await ports.newsOnlyRequest(id, skip))?.id !== newsAsk.id) return 'turn_over';
      }
      // THE HOLD IS READ LAST: a person who sat down during any read above is seen here, and the word is typed with nothing awaited after.
      if ((await ports.ownerHold(id)) !== undefined) return 'not_now';
      return 'yes';
    } catch {
      return 'not_now';
    }
  }
}
