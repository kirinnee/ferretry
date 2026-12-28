/**
 * THE CONVERSATION A RUNNING FERRET REALLY IS IN (docs/launch-settings.md, "The conversation").
 *
 * A ferret's reader opens the conversation the record names, and only a LAUNCH writes that name. When the harness itself
 * goes on in ANOTHER conversation while running (Claude's "Copy and continue" screen, `/clear`), Ferretry kept reading the
 * old file: a sent message never counted as read, could be typed a second time (`DELIVERY_RESENDS`), and the ferret looked stalled.
 *
 * The harness's own hook reports the id it is in (`conversation-seen`, `FerretSignalRequestSchema`). Here that report is
 * JUDGED, never believed:
 *
 * - WHICH ferret comes from the credential (the route). The id is only a claim until the harness proves it
 *   (`Harness.followedConversation`: the file is in the ferret's own project folder and says it came from the held
 *   conversation). No proof changes nothing.
 * - Under the ferret's own queue, and only while it runs on the very pane and launch the report came from, another ferret's
 *   record that names the conversation refuses it, and so does a live writer that holds its lease (`FerretLaunchLeases`).
 * - Then the writes, in this order, each of which leaves the whole in a state Ferretry already reads right:
 *   1. the lease of the new conversation (a lease file; a crash after it leaves a lease of a conversation the ferret may
 *      not use, freed when it stops). It is claimed BEFORE anything is written and the old ones are freed only at the end,
 *      so the ferret is never without the lease of the conversation it writes;
 *   2. the RECORD (`harnessConversation`, the transcript provenance when it names the old one, and what the spend meter
 *      needs: `FerretsService.recordFollowedConversation`): every later Restart, resume and revive uses the new id;
 *   3. the harness's own home record (`Harness.followConversation`), which the reader opens, and the reader's memory;
 *   4. `session.conversation_followed` is journalled, once, as soon as the home is written;
 *   5. the new lease moves onto the pane's own pid and every OTHER lease of this ferret is freed.
 *   A crash before 2 leaves the OLD conversation everywhere. After 2 the record holds the NEW one, so a Restart, a resume and a
 *   revive use it, and the work that is left (3 to 5) is FINISHED BY THE FERRET'S NEXT REPORT: a report of the id the record
 *   already holds writes the home if it is still the old one, journals, and does the lease work. An unknown pane pid or a
 *   failed lease move keeps the old lease and is tried again at the next report; once it is done it is not done again.
 *   Nothing is ever journalled as "not followed" after the record switched.
 */
import type { Harness } from '../../../contract/kinds/harness.ts';
import { ConversationLeaseHeldError } from '../../../contract/conversation-lease.ts';
import type { FerretId, FerretRecord, FerretState } from '../../../contract/index.ts';
import type { FollowedRecordChange } from './followed-record.ts';
import type { FerretLaunchLeases } from './launch-leases.ts';

/** The moments a conversation file that is not there yet is looked at again: about ten seconds in all. */
export const FOLLOW_RETRY_MS = [1_000, 2_000, 3_000, 4_000] as const;

/** How many (ferret, id) refusals are remembered, so one is journalled once. */
const MAX_JOURNALLED = 256;

export interface FollowedConversationDeps {
  readonly record: (ferret: FerretId) => FerretRecord | undefined;
  /** Every ferret whose record names `conversation`, other than `except`. */
  readonly holdersOf: (conversation: string, except: FerretId) => readonly FerretId[];
  readonly harness: (record: FerretRecord) => Pick<Harness, 'followedConversation' | 'followConversation'> | undefined;
  readonly leases: FerretLaunchLeases | undefined;
  /** The process id of the ferret's own pane, to put its new lease on (absent: the claim stays the daemon's, and the old lease stays). */
  readonly panePid: (record: FerretRecord) => Promise<number | undefined>;
  /** Work on the ferret's one mutation queue (`FerretsService.exclusive`). */
  readonly exclusive: <T>(ferret: FerretId, work: () => Promise<T>) => Promise<T>;
  /** `FerretsService.recordFollowedConversation`: only the new id and what follows from it; `false` when the record holds another id. */
  readonly recordFollowed: (
    ferret: FerretId,
    from: string,
    to: string,
    change: FollowedRecordChange,
  ) => Promise<boolean>;
  readonly history: (ferret: FerretId, type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
  /** Whether this ferret's own journal says it was in `conversation` (a `session.conversation_followed` from it or to it). */
  readonly heldBefore: (ferret: FerretId, conversation: string) => Promise<boolean>;
  /** The injected clock: a wait of this many milliseconds. */
  readonly sleep: (ms: number) => Promise<void>;
  /** What Ferretry typed into the ferret's pane lately (`TypedTexts.recent`), handed to the harness as the proof of whose file a new one is. */
  readonly typed?: (ferret: FerretId) => readonly { readonly text: string; readonly atMs: number }[];
  readonly warn?: (sentence: string) => void;
}

/** What one report came to, for a test and for nobody else (the route never waits for it). */
export type FollowOutcome = 'followed' | 'same' | 'not-followed' | 'not-running' | 'unsupported' | 'superseded';

const LIVE: ReadonlySet<FerretState> = new Set<FerretState>(['starting', 'working', 'idle']);

/** What is left of the JOURNAL of a switch whose record has been written (memory only). */
interface Unfinished {
  readonly from: string | undefined;
  readonly to: string;
  journalled: boolean;
}

export class FollowedConversations {
  readonly #journalled = new Set<string>();
  readonly #running = new Set<string>();
  /** Reports of an id that came in while the same id was being judged: looked at once more when that ends. */
  readonly #again = new Set<string>();
  readonly #unfinished = new Map<FerretId, Unfinished>();
  /**
   * For which ferret, pane, launch and conversation the LEASES were last confirmed (memory only). Nothing else in the record or
   * the home says the leases are right, so a daemon that restarts has no entry and runs the lease step once at the first report
   * (it is safe to repeat: a renewal of the lease the pane already holds, and a free of what the ferret no longer writes).
   */
  readonly #confirmed = new Map<
    FerretId,
    { readonly handle: string | undefined; readonly launch: number; readonly conversation: string }
  >();

  constructor(private readonly deps: FollowedConversationDeps) {}

  /** A report that reached the route: judged in the background, never awaited by the hook. */
  seen(ferret: FerretId, conversation: string): void {
    void this.follow(ferret, conversation).catch(error => {
      this.deps.warn?.(
        `the conversation ${conversation} reported by ${ferret} could not be judged: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /**
   * The judgment of one report. A report of an id already being judged (a file still to appear is looked at for ten seconds)
   * is not judged twice at once and is not lost either: the judgment runs once more when the first one ends.
   */
  async follow(ferret: FerretId, reported: string): Promise<FollowOutcome> {
    const key = `${ferret}\u0000${reported}`;
    if (this.#running.has(key)) {
      this.#again.add(key);
      return 'superseded';
    }
    this.#running.add(key);
    try {
      let outcome = await this.#judge(ferret, reported);
      if (this.#again.delete(key)) outcome = await this.#judge(ferret, reported);
      return outcome;
    } finally {
      this.#running.delete(key);
      this.#again.delete(key);
    }
  }

  async #judge(ferret: FerretId, reported: string): Promise<FollowOutcome> {
    const first = this.deps.record(ferret);
    if (first === undefined || !running(first)) return 'not-running';
    const bound = first.harnessConversation;
    const harness = this.deps.harness(first);
    if (bound === undefined || harness?.followedConversation === undefined || harness.followConversation === undefined)
      return 'unsupported';
    // The same id the record holds: nothing to prove. What a switch left undone is finished, and a home a crash left behind is written.
    if (reported === bound) return await this.#heal(ferret, first, harness);
    const proof = await this.#proof(ferret, reported, first, harness);
    if (!proof.proved) {
      await this.#refuse(ferret, reported, proof.why);
      return 'not-followed';
    }
    // "The held one came from it" is not "it was this ferret's": the source of a fork is another ferret's conversation.
    if (proof.back === true && !(await this.deps.heldBefore(ferret, reported).catch(() => false))) {
      await this.#refuse(ferret, reported, 'nothing says that this ferret was in that earlier conversation');
      return 'not-followed';
    }
    return await this.deps.exclusive(
      ferret,
      async () => await this.#switch(ferret, reported, first, harness, { cleared: proof.cleared, size: proof.size }),
    );
  }

  /** The proof, or why not. A file that is not there yet is looked at again on the injected clock. */
  async #proof(
    ferret: FerretId,
    reported: string,
    first: FerretRecord,
    harness: Pick<Harness, 'followedConversation'>,
  ): Promise<
    | { readonly proved: true; readonly cleared: boolean; readonly size: number; readonly back?: true }
    | { readonly proved: false; readonly why: string }
  > {
    // Ends inside: after the last wait of FOLLOW_RETRY_MS there is no `wait` left, and the answer is returned as it is.
    for (let attempt = 0; ; attempt += 1) {
      const held = this.deps.record(ferret);
      if (held === undefined || !sameLaunch(held, first))
        return { proved: false, why: 'the ferret was relaunched or stopped meanwhile' };
      let answer: Awaited<ReturnType<NonNullable<Harness['followedConversation']>>>;
      try {
        answer = (await harness.followedConversation?.({
          ferret,
          reported,
          bound: first.harnessConversation as string,
          typed: this.deps.typed?.(ferret) ?? [],
        })) ?? { proved: false, why: 'the harness gives no proof' };
      } catch {
        return { proved: false, why: 'the harness could not prove it' };
      }
      if (answer.proved) return answer;
      const wait = FOLLOW_RETRY_MS[attempt];
      if (answer.missing !== true || wait === undefined) return { proved: false, why: answer.why };
      await this.deps.sleep(wait);
    }
  }

  async #heal(
    ferret: FerretId,
    first: FerretRecord,
    harness: Pick<Harness, 'followConversation'>,
  ): Promise<FollowOutcome> {
    return await this.deps.exclusive(ferret, async () => {
      const held = this.deps.record(ferret);
      if (held === undefined || !sameLaunch(held, first) || held.harnessConversation !== first.harnessConversation)
        return 'superseded';
      await this.#finish(ferret, held, harness);
      return 'same';
    });
  }

  async #switch(
    ferret: FerretId,
    reported: string,
    first: FerretRecord,
    harness: Pick<Harness, 'followConversation'>,
    change: FollowedRecordChange,
  ): Promise<FollowOutcome> {
    const record = this.deps.record(ferret);
    const bound = first.harnessConversation as string;
    // Anything that moved since the report (a Restart replaced the pane, another follow, a stop) is not this report's to act on.
    if (record === undefined || !sameLaunch(record, first) || record.harnessConversation !== bound) return 'superseded';
    if (this.deps.holdersOf(reported, ferret).length > 0) {
      await this.#refuse(ferret, reported, 'that conversation is another ferret’s');
      return 'not-followed';
    }
    const leases = this.deps.leases;
    if (leases !== undefined) {
      try {
        await leases.claimConversation(ferret, reported);
      } catch (error) {
        await this.#refuse(
          ferret,
          reported,
          error instanceof ConversationLeaseHeldError
            ? error.message
            : 'whether another session is writing that conversation could not be checked',
        );
        return 'not-followed';
      }
    }
    // The record: every later launch resumes the new conversation from here on.
    if (!(await this.deps.recordFollowed(ferret, bound, reported, change))) return 'superseded';
    this.#unfinished.set(ferret, { from: bound, to: reported, journalled: false });
    await this.#finish(ferret, { ...record, harnessConversation: reported }, harness);
    return 'followed';
  }

  /**
   * What is left once the record names the conversation: the harness's home, the journal line (once) and the leases. The home
   * is written every time (it answers whether it changed anything: a home that was still the old one means a switch was left
   * half-done, even one by a daemon that has since restarted); the leases are done once per ferret, pane, launch and
   * conversation (a daemon with no memory of having confirmed them does them at its first report). A step that cannot be done
   * is only tried again at the next report.
   */
  async #finish(ferret: FerretId, record: FerretRecord, harness: Pick<Harness, 'followConversation'>): Promise<void> {
    const to = record.harnessConversation as string;
    let wrote = false;
    try {
      wrote = (await harness.followConversation?.(ferret, to)) === true;
    } catch (error) {
      this.deps.warn?.(
        `${ferret} went on in ${to}, but its home could not be updated yet: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    let left = this.#unfinished.get(ferret);
    if (left !== undefined && left.to !== to) {
      this.#unfinished.delete(ferret);
      left = undefined;
    }
    if (left === undefined && wrote) {
      left = { from: undefined, to, journalled: false };
      this.#unfinished.set(ferret, left);
    }
    if (left !== undefined && !left.journalled) {
      left.journalled = true;
      await this.deps
        .history(ferret, 'session.conversation_followed', {
          ...(left.from === undefined ? {} : { from: left.from }),
          to,
        })
        .catch(() => undefined);
    }
    const confirmed = this.#confirmed.get(ferret);
    if (
      confirmed?.conversation === to &&
      confirmed.handle === record.handle &&
      confirmed.launch === (record.launchCount ?? 0)
    )
      return;
    if (await this.#leasesMoved(ferret, record, to)) {
      this.#unfinished.delete(ferret);
      this.#confirmed.set(ferret, { handle: record.handle, launch: record.launchCount ?? 0, conversation: to });
    }
  }

  /**
   * The new lease moves onto the pane's own pid (a terminal's claim reads the pid) and every other lease of the ferret is
   * freed: it holds the conversation it writes at every moment, and nothing here frees that one. Without a pane pid, or when
   * a move fails, the old lease stays (it only delays someone else's claim on a conversation nobody writes) and the answer is
   * `false`: the next report tries again.
   */
  async #leasesMoved(ferret: FerretId, record: FerretRecord, to: string): Promise<boolean> {
    const leases = this.deps.leases;
    if (leases === undefined) return true;
    try {
      const pid = await this.deps.panePid(record).catch(() => undefined);
      if (pid === undefined) return false;
      await leases.moveConversationToPane(ferret, to, pid);
      await leases.releaseExcept?.(ferret, to);
      return true;
    } catch (error) {
      this.deps.warn?.(
        `${ferret} went on in ${to}, but its leases could not be moved yet: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /** Journals a refusal once per (ferret, id): the next report of the same id tries again and says nothing. */
  async #refuse(ferret: FerretId, to: string, why: string): Promise<void> {
    const key = `${ferret}\u0000${to}`;
    if (this.#journalled.has(key)) return;
    this.#journalled.add(key);
    for (const oldest of this.#journalled) {
      if (this.#journalled.size <= MAX_JOURNALLED) break;
      this.#journalled.delete(oldest);
    }
    await this.deps.history(ferret, 'session.conversation_not_followed', { to, why }).catch(() => undefined);
  }
}

const running = (record: FerretRecord): boolean => LIVE.has(record.state) && record.handle !== undefined;

/** The same pane AND the same launch: a pane id can be handed out again, and every launch counts (`launchCount`). */
const sameLaunch = (now: FerretRecord, then: FerretRecord): boolean =>
  running(now) && now.handle === then.handle && (now.launchCount ?? 0) === (then.launchCount ?? 0);
