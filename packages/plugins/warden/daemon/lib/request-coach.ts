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
 *   6. everything that may have moved while the claim was written is read again, the hold LAST: the ferret is at the same ended turn, the
 *      Warden may still speak (its setting, a machine that is not overloaded), nobody sat down at the ferret. Only then is the word typed. A
 *      ferret that may not be spoken to just now gives its claim back, so the same turn is looked at again later;
 *   7. a word that could not be typed at once is TAKEN BACK from the queue: one that waited would arrive at another turn, or at a person.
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

export interface RequestCoachPorts {
  /** Whether the Warden may speak right now: it is on, the owner lets it nudge alone and the machine is not overloaded. */
  allowed(): Promise<boolean>;
  fleet(): Promise<readonly WardenSessionView[]>;
  /** Whether the ferret has a Request (an ask of its own that wants an answer) open. Throws when it cannot be read. */
  hasOpenRequest(sessionId: string): Promise<boolean>;
  /**
   * The id of the ferret's own open Request that is only news (it belongs in the Inbox), or `undefined` when it has none or the
   * words do not make it plain. Throws when it cannot be read.
   */
  newsOnlyRequest(sessionId: string): Promise<string | undefined>;
  /** The last words. `undefined` when the transcript cannot be read. */
  lastWords(sessionId: string): Promise<CoachLastWords | undefined>;
  /** Why the ferret must not be spoken to right now (someone holds it), or `undefined`. Total: a check that cannot be made is a reason. */
  ownerHold(sessionId: string): Promise<string | undefined>;
  /**
   * Type the word into the ferret now. `withdrawn`: it had to wait in the queue, and was taken back before it was typed. Throws when it
   * did not go.
   */
  nudge(sessionId: string, message: string): Promise<'sent' | 'withdrawn'>;
  memory: MachineMembersStore;
  /** Which asks were already told to move to the Inbox: ask id → [told]. Its own file, so the turn memory's pruning never touches it. */
  kindMemory: MachineMembersStore;
  record(type: string, data: Readonly<Record<string, unknown>>): void;
  nowMs(): number;
}

/** What one look did, for the caller's journal and the tests. */
export interface CoachLook {
  readonly coached: readonly string[];
  readonly checked: readonly string[];
  readonly failed: readonly string[];
}

/** The asks remembered as already told: more than this and the oldest is forgotten (a told ask is told again at worst once). */
export const COACH_KIND_KEEP = 200;

/** How long a ferret whose word had to be taken back is left alone, so a pane that cannot be typed at is not tried every look. */
export const COACH_WITHDRAWN_PAUSE_MS = 5 * 60_000;

const EMPTY: CoachLook = { coached: [], checked: [], failed: [] };

export class WardenRequestCoach {
  /** Ferret → when a word to it was last taken back. Memory only: after a restart it is simply tried again. */
  private readonly withdrawnAt = new Map<string, number>();

  constructor(private readonly ports: RequestCoachPorts) {}

  async look(): Promise<CoachLook> {
    const ports = this.ports;
    if (!(await ports.allowed())) return EMPTY;
    const fleet = await ports.fleet();
    const byId = new Map(fleet.map(session => [session.config.id, session]));
    const held = await ports.memory.read();
    const memory: Record<string, readonly string[]> = {};
    // A ferret that is gone from the fleet is forgotten; one still there keeps its judged turn.
    for (const [id, value] of Object.entries(held)) if (byId.has(id)) memory[id] = value;
    for (const id of this.withdrawnAt.keys()) if (!byId.has(id)) this.withdrawnAt.delete(id);
    let changed = Object.keys(memory).length !== Object.keys(held).length;
    // A memory of told asks that cannot be read means the wrong-kind word is not said at all this look: never a second word for one ask.
    let kindReadable = true;
    const toldKind: Record<string, readonly string[]> = {
      ...(await ports.kindMemory.read().catch(() => {
        kindReadable = false;
        return {};
      })),
    };
    let kindChanged = false;
    const coached: string[] = [];
    const checked: string[] = [];
    const failed: string[] = [];
    const remember = (id: string, turnKey: string, outcome: CoachOutcome): void => {
      memory[id] = [turnKey, outcome];
      changed = true;
    };
    /** Writes the memory now. `false` when it could not be written: the caller then does nothing that must not repeat. */
    const persist = async (): Promise<boolean> => {
      try {
        for (const key of Object.keys(toldKind).slice(0, Math.max(0, Object.keys(toldKind).length - COACH_KIND_KEEP)))
          delete toldKind[key];
        if (kindChanged) await ports.kindMemory.write(toldKind);
        kindChanged = false;
        await ports.memory.write(memory);
        changed = false;
        return true;
      } catch (error) {
        ports.record('fleet.warden_request_coach_unsaved', { reason: String(error).slice(0, 200) });
        return false;
      }
    };
    for (const session of fleet) {
      const id = session.config.id;
      const verdict = coachCandidate(session, byId, memory as CoachMemory, ports.nowMs());
      if (verdict.kind === 'skip') continue;
      if (ports.nowMs() - (this.withdrawnAt.get(id) ?? Number.NEGATIVE_INFINITY) < COACH_WITHDRAWN_PAUSE_MS) continue;
      // A look can take a while: an owner who switched it off, or a machine that filled up, ends it here.
      if (!(await ports.allowed())) break;
      const turnKey = verdict.turnKey;
      // A read that threw proves nothing: the ferret is left alone and judged again at the next look.
      let hold: string | undefined;
      /** The ask that is only news, when this look is about the WRONG KIND of ask and not about a missing one. */
      let newsAsk: string | undefined;
      try {
        if (await ports.hasOpenRequest(id)) {
          newsAsk = kindReadable ? await ports.newsOnlyRequest(id) : undefined;
          if (newsAsk === undefined || toldKind[newsAsk] !== undefined) {
            remember(id, turnKey, 'checked');
            checked.push(id);
            continue;
          }
        } else {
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
      // THE CLAIM COMES FIRST, one ferret at a time: this turn is written down as taken BEFORE a word is typed, so a
      // restart, a refused write or a send nobody saw land can never make a second note for the same turn. A claim that
      // cannot be written means nothing is sent, and the ferret stays quiet until the next look.
      const { [id]: earlier } = memory;
      remember(id, turnKey, 'claimed');
      if (newsAsk !== undefined) {
        toldKind[newsAsk] = ['claimed'];
        kindChanged = true;
      }
      if (!(await persist())) {
        delete memory[id];
        if (newsAsk !== undefined) delete toldKind[newsAsk];
        continue;
      }
      /** Nothing was typed, so the claim is given back. If that cannot be written it stands, and the ferret is left quiet. */
      const giveBack = async (reason: string): Promise<void> => {
        ports.record('fleet.warden_request_coach_held', { sessionId: id, reason });
        if (earlier === undefined) delete memory[id];
        else memory[id] = earlier;
        changed = true;
        if (newsAsk !== undefined) {
          delete toldKind[newsAsk];
          kindChanged = true;
        }
        await persist();
      };
      const now = await this.mayStill(id, turnKey, newsAsk);
      if (now === 'turn_over') {
        // It stopped, or began another turn: this question is past, and a stop stays stopped.
        ports.record('fleet.warden_request_coach_ended', { sessionId: id });
        remember(id, turnKey, 'failed');
        failed.push(id);
        continue;
      }
      if (now === 'not_now') {
        await giveBack('it may not be spoken to just now');
        continue;
      }
      try {
        if ((await ports.nudge(id, newsAsk === undefined ? coachMessage() : newsCoachMessage())) === 'withdrawn') {
          this.withdrawnAt.set(id, ports.nowMs());
          await giveBack('it could not be typed at once');
          continue;
        }
        remember(id, turnKey, 'coached');
        coached.push(id);
      } catch (error) {
        // A send that threw (the Mailbox refuses a stopped ferret) is not repeated this turn.
        ports.record('fleet.warden_request_coach_failed', { sessionId: id, reason: String(error).slice(0, 200) });
        remember(id, turnKey, 'failed');
        failed.push(id);
      }
    }
    // The outcomes are only for the log's sake: the claim already holds the turn, so a refused write here costs nothing.
    if (changed) await persist();
    return { coached, checked, failed };
  }

  /**
   * The last look, after the claim and right before the send. `turn_over`: the ferret is no longer at that ended turn (it stopped, works
   * again, declared a wait). `not_now`: it is, but it may not be spoken to, or one of the reads failed. The hold is read last.
   */
  private async mayStill(
    id: string,
    turnKey: string,
    newsAsk: string | undefined,
  ): Promise<'yes' | 'turn_over' | 'not_now'> {
    const ports = this.ports;
    try {
      const byId = new Map((await ports.fleet()).map(session => [session.config.id, session]));
      const session = byId.get(id);
      const verdict = session === undefined ? undefined : coachCandidate(session, byId, {}, ports.nowMs());
      if (verdict?.kind !== 'candidate' || verdict.turnKey !== turnKey) return 'turn_over';
      // The ask it is about is still the same open one: closed or changed meanwhile, there is nothing to move.
      if (newsAsk !== undefined && (await ports.newsOnlyRequest(id)) !== newsAsk) return 'turn_over';
      if (!(await ports.allowed())) return 'not_now';
      return (await ports.ownerHold(id)) === undefined ? 'yes' : 'not_now';
    } catch {
      return 'not_now';
    }
  }
}
