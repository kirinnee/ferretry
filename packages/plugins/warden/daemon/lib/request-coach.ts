/**
 * THE REQUEST COACH: one look at the fleet that tells a ferret which ended its turn on a question to the owner, with no
 * Request open, to raise one (`request-coaching.ts` holds the rule; this module holds the order of the reads and the acts).
 *
 * THE ORDER IS THE SAFETY. Each step can only END the ferret's turn at the coach, never widen it:
 *   1. the Warden is on and may nudge alone, else nothing is read;
 *   2. the cheap candidate test over the fleet (no I/O);
 *   3. the ferret's open Requests, then its transcript tail (an unreadable one leaves the ferret alone, UNREMEMBERED, so the next look
 *      tries again);
 *   4. the owner's hold, read last and as close to the send as it can be (a person at the ferret, an open input card, a page handed to them);
 *   5. the turn is CLAIMED in the memory (a write that fails sends nothing), the ferret's life is read once more, and only then is the word typed.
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
  /** Whether the Warden is on and the owner lets it nudge alone. */
  allowed(): Promise<boolean>;
  fleet(): Promise<readonly WardenSessionView[]>;
  /** Whether the ferret has a Request (an ask of its own that wants an answer) open. Throws when it cannot be read. */
  hasOpenRequest(sessionId: string): Promise<boolean>;
  /** The ferret's last words. `undefined` when the transcript cannot be read. */
  lastWords(sessionId: string): Promise<CoachLastWords | undefined>;
  /** Why the ferret must not be spoken to right now (someone holds it), or `undefined`. Total: a check that cannot be made is a reason. */
  ownerHold(sessionId: string): Promise<string | undefined>;
  /** Whether the ferret is still running, read again just before the send. Total: a ferret that cannot be read is not live. */
  live(sessionId: string): Promise<boolean>;
  /** Type the word into the ferret. Throws when it did not go. */
  nudge(sessionId: string, message: string): Promise<void>;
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

const EMPTY: CoachLook = { coached: [], checked: [], failed: [] };

export class WardenRequestCoach {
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
    let changed = Object.keys(memory).length !== Object.keys(held).length;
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
      const turnKey = verdict.turnKey;
      // A read that threw proves nothing: the ferret is left alone and judged again at the next look.
      let hold: string | undefined;
      try {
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
      remember(id, turnKey, 'claimed');
      if (!(await persist())) {
        delete memory[id];
        continue;
      }
      try {
        // The last look, after the claim: a ferret that stopped meanwhile is not spoken to (a stop stays stopped).
        if (!(await ports.live(id))) {
          ports.record('fleet.warden_request_coach_ended', { sessionId: id });
          remember(id, turnKey, 'failed');
          failed.push(id);
          continue;
        }
        await ports.nudge(id, coachMessage());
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
}
