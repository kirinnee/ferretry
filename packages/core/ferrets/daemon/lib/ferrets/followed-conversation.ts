/**
 * THE CONVERSATION A RUNNING FERRET REALLY IS IN (docs/launch-settings.md, "The conversation").
 *
 * A ferret's reader opens the conversation the record names, and only a LAUNCH writes that name. When the harness itself
 * goes on in ANOTHER conversation while running (Claude's "Copy and continue" screen, `/clear`), Ferretry kept reading the
 * old file: a sent message never counted as read and was typed again, up to four times, and the ferret looked stalled.
 *
 * The harness's own hook reports the id it is in (`conversation-seen`, `FerretSignalRequestSchema`). Here that report is
 * JUDGED, never believed:
 *
 * - WHICH ferret comes from the credential (the route). The id is only a claim until the harness proves it
 *   (`Harness.followedConversation`: the file is in the ferret's own project folder and was carried from the held
 *   conversation, or began after this launch). No proof changes nothing.
 * - Under the ferret's own queue, and only while it runs on the very pane the report came from, another ferret's record that
 *   names the conversation refuses it, and so does a live writer that holds its lease (`FerretLaunchLeases`).
 * - Then the writes, in this order, each of which leaves the whole in a state Ferretry already reads right:
 *   1. the lease of the new conversation (a lease file; a crash after it leaves a lease of a conversation the ferret may
 *      not use, freed when it stops);
 *   2. the RECORD (`harnessConversation`, and the transcript provenance when it names the old one): every later Restart,
 *      resume and revive uses the new id from here on;
 *   3. the harness's own home record (`Harness.followConversation`), which the reader opens, and the reader's memory;
 *   4. the old conversation's lease, when this ferret no longer writes it.
 *   A crash before 2 leaves the OLD conversation everywhere. A crash between 2 and 3 leaves the NEW one in the record and the
 *   old one in the home: the next launch rewrites the home from the record, and the ferret's next report of the new id
 *   (the same id the record now holds) writes the home again, so there is no state that is stuck. Nothing is journalled
 *   as followed before 3 has written.
 */
import type { Harness } from '../../../contract/kinds/harness.ts';
import { ConversationLeaseHeldError } from '../../../contract/conversation-lease.ts';
import type { FerretId, FerretRecord, FerretState } from '../../../contract/index.ts';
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
  /** The process id of the ferret's own pane, to put its new lease on (absent: the daemon's claim stays). */
  readonly panePid: (record: FerretRecord) => Promise<number | undefined>;
  /** Work on the ferret's one mutation queue (`FerretsService.exclusive`). */
  readonly exclusive: <T>(ferret: FerretId, work: () => Promise<T>) => Promise<T>;
  /** Saves and publishes a record changed under that queue. */
  readonly rewrite: (record: FerretRecord) => Promise<void>;
  readonly history: (ferret: FerretId, type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
  /** The injected clock: a wait of this many milliseconds. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly warn?: (sentence: string) => void;
}

/** What one report came to, for a test and for nobody else (the route never waits for it). */
export type FollowOutcome = 'followed' | 'same' | 'not-followed' | 'not-running' | 'unsupported' | 'superseded';

const LIVE: ReadonlySet<FerretState> = new Set<FerretState>(['starting', 'working', 'idle']);

export class FollowedConversations {
  readonly #journalled = new Set<string>();
  readonly #running = new Set<string>();

  constructor(private readonly deps: FollowedConversationDeps) {}

  /** A report that reached the route: judged in the background, never awaited by the hook. */
  seen(ferret: FerretId, conversation: string): void {
    void this.follow(ferret, conversation).catch(error => {
      this.deps.warn?.(
        `the conversation ${conversation} reported by ${ferret} could not be judged: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /** The judgment of one report. A report already being judged (a file still to appear) is not judged twice at once. */
  async follow(ferret: FerretId, reported: string): Promise<FollowOutcome> {
    const key = `${ferret}\u0000${reported}`;
    if (this.#running.has(key)) return 'superseded';
    this.#running.add(key);
    try {
      return await this.#judge(ferret, reported);
    } finally {
      this.#running.delete(key);
    }
  }

  async #judge(ferret: FerretId, reported: string): Promise<FollowOutcome> {
    const first = this.deps.record(ferret);
    if (first === undefined || !running(first)) return 'not-running';
    const bound = first.harnessConversation;
    const harness = this.deps.harness(first);
    if (bound === undefined || harness?.followedConversation === undefined || harness.followConversation === undefined)
      return 'unsupported';
    // The same id the record holds: nothing to prove, but a home a crash left behind is written again (idempotent).
    if (reported === bound) return await this.#heal(ferret, first, harness);
    const proof = await this.#proof(ferret, reported, first, harness);
    if (proof !== undefined) {
      await this.#refuse(ferret, reported, proof);
      return 'not-followed';
    }
    return await this.deps.exclusive(ferret, async () => await this.#switch(ferret, reported, first));
  }

  /** `undefined`: proved. Otherwise the sentence. A file that is not there yet is looked at again on the injected clock. */
  async #proof(
    ferret: FerretId,
    reported: string,
    first: FerretRecord,
    harness: Pick<Harness, 'followedConversation'>,
  ): Promise<string | undefined> {
    let why = 'no proof was given';
    for (let attempt = 0; attempt <= FOLLOW_RETRY_MS.length; attempt += 1) {
      const held = this.deps.record(ferret);
      if (held === undefined || !sameLaunch(held, first)) return 'the ferret was relaunched or stopped meanwhile';
      let answer: Awaited<ReturnType<NonNullable<Harness['followedConversation']>>>;
      try {
        answer = (await harness.followedConversation?.({
          ferret,
          reported,
          bound: first.harnessConversation as string,
          ...(launchedAt(first) === undefined ? {} : { launchedAt: launchedAt(first) as string }),
        })) ?? { proved: false, why: 'the harness gives no proof' };
      } catch {
        return 'the harness could not prove it';
      }
      if (answer.proved) return undefined;
      why = answer.why;
      const wait = FOLLOW_RETRY_MS[attempt];
      if (answer.missing !== true || wait === undefined) return why;
      await this.deps.sleep(wait);
    }
    return why;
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
      // A home that cannot be written now is written again at the next report; nothing is said of it.
      await harness.followConversation?.(ferret, first.harnessConversation as string).catch(() => undefined);
      return 'same';
    });
  }

  async #switch(ferret: FerretId, reported: string, first: FerretRecord): Promise<FollowOutcome> {
    const record = this.deps.record(ferret);
    const bound = first.harnessConversation as string;
    // Anything that moved since the report (a Restart replaced the pane, another follow, a stop) is not this report's to act on.
    if (record === undefined || !sameLaunch(record, first) || record.harnessConversation !== bound) return 'superseded';
    const harness = this.deps.harness(record);
    if (harness?.followConversation === undefined) return 'unsupported';
    const other = this.deps.holdersOf(reported, ferret)[0];
    if (other !== undefined) {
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
    // 2. The record: every later launch resumes the new conversation from here on.
    await this.deps.rewrite(withConversation(record, bound, reported));
    // 3. The harness's own home record and the reader's memory.
    try {
      await harness.followConversation(ferret, reported);
    } catch (error) {
      await this.#refuse(
        ferret,
        reported,
        `the ferret’s home could not be updated (${error instanceof Error ? error.message : 'unknown error'}); it is written again at the ferret’s next report`,
      );
      return 'followed';
    }
    // 4. The old conversation's lease: this ferret no longer writes it. A lease is freed per ferret, so the new one is
    // claimed again at once, on the pane's own pid.
    if (leases !== undefined) await this.#handOver(leases, ferret, reported, record);
    await this.deps
      .history(ferret, 'session.conversation_followed', { from: bound, to: reported })
      .catch(() => undefined);
    return 'followed';
  }

  async #handOver(
    leases: FerretLaunchLeases,
    ferret: FerretId,
    conversation: string,
    record: FerretRecord,
  ): Promise<void> {
    try {
      await leases.release(ferret);
      await leases.claimConversation(ferret, conversation);
      const pid = await this.deps.panePid(record).catch(() => undefined);
      if (pid !== undefined) await leases.moveConversationToPane(ferret, conversation, pid);
    } catch (error) {
      this.deps.warn?.(
        `${ferret} went on in ${conversation}, but its lease could not be moved: ${error instanceof Error ? error.message : String(error)}`,
      );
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

/** The same pane and the same launch: a report from one that was replaced is nobody's to act on. */
const sameLaunch = (now: FerretRecord, then: FerretRecord): boolean =>
  running(now) && now.handle === then.handle && launchedAt(now) === launchedAt(then);

/** The instant of the ferret's newest launch the record kept. */
function launchedAt(record: FerretRecord): string | undefined {
  let newest: { readonly at: string; readonly ms: number } | undefined;
  for (const launch of record.launches ?? []) {
    const ms = Date.parse(launch.at);
    if (Number.isFinite(ms) && (newest === undefined || ms > newest.ms)) newest = { at: launch.at, ms };
  }
  return newest?.at;
}

/** The record naming the new conversation, and its transcript provenance too when that named the old one. */
function withConversation(record: FerretRecord, from: string, to: string): FerretRecord {
  const transcript = record.transcript;
  const moved =
    transcript?.harnessSessionId === from
      ? {
          transcript: {
            ...transcript,
            harnessSessionId: to,
            ...(transcript.file === undefined ? {} : { file: transcript.file.replaceAll(from, to) }),
          },
        }
      : {};
  return { ...record, harnessConversation: to, ...moved };
}
