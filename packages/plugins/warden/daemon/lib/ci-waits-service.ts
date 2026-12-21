/**
 * CI WAITS, ACTING (`ci-waits.ts` holds the rules): one look reads the checks of the open pull requests ferrets hold and tells a lead.
 *
 * NOTHING UNREAD IS JUDGED. A roster that is not complete, a board that cannot be read and a pull request whose checks did not
 * answer (`unknown`, a read cut short) each end the look or skip that one pull request.
 * The Warden types into a ferret in exactly one case: the builder of a pull request that conflicts with its base, asked once to
 * merge the base (only when the owner lets it nudge alone, and never into a screen a person holds). It never stops, interrupts or
 * restarts one, never re-runs CI and never tells the owner: a lead is told through one passive live-lead receipt, sent in the
 * look that read what it says, and nothing goes on the owner's list. With no lead to tell the wait is journalled (Activity).
 *
 * ONE NOTICE PER EPISODE, BY CONSTRUCTION. An episode has a stable identity (`ci-waits.ts`: a pull request's head that conflicts,
 * a check hung on a head, a check failing on a base head), never anything that moves between looks (a median, a recipient).
 * Every notice is sent with that identity as its Mailbox EPISODE: the Mailbox claims it durably before it commits anything, and
 * refuses any later message of it to ANY ferret (`told`). So nothing this service remembers keeps a notice from doubling: its
 * `told` list is a cache that saves a Mailbox call (evicting it costs a call, never a notice) and keeps the journal quiet. A notice
 * is sent in the same look that read the board and GitHub, and a lead report is read AGAIN (GitHub, the board, the fleet) as
 * the last step before the send, never from an outbox drained later: nothing stale is reported, and nothing once the pull
 * request has left the board. A missed notice is accepted (a crash between the claim and the send, a builder notice that
 * waits and then its builder stops); a second one is not.
 *
 * Pure but for its ports.
 */
import type { CiRunsRead, CiRunsTarget } from '@ferretry/plugin-pulls/contract';
import {
  MAX_TOLD,
  ciEpisode,
  ciSendId,
  conflictKey,
  conflictNotice,
  decodeCiMemory,
  encodeCiMemory,
  failedNames,
  recordSamples,
  topLeadOf,
  waitsOf,
  widelyFailing,
  type CiWait,
} from './ci-waits.ts';
import { leadOf } from './lead.ts';
import type { TellEpisode } from './lead-teller.ts';
import type { MachineMembersStore } from './machine-notices.ts';
import { isTerminalStatus, WARDEN_LABEL, type WardenSessionView } from './types.ts';

/** What the board's open cards link: `complete` is false when the board was only part read. */
export interface OpenPulls {
  readonly pulls: readonly CiPull[];
  readonly complete: boolean;
}

/** One open pull request a ferret holds, as the board links it. `base` is the branch it merges into, when the board knows. */
export interface CiPull {
  readonly holder: string;
  readonly project: string;
  readonly repo: { readonly owner: string; readonly name: string };
  readonly number: number;
  readonly url: string;
  readonly base?: string;
}

/**
 * What one send of an episode came to: `sent` (the Mailbox took it), `told` (the Mailbox already holds a message of this episode,
 * to this ferret or any other: nothing was sent), `later` (nothing was sent and the episode is not spent: the next look tries again).
 */
export type EpisodeSent = 'sent' | 'told' | 'later';

export interface CiWaitsPorts {
  /** The Warden is on, and may it type to a ferret (a nudge) by itself. */
  config(): Promise<{ readonly enabled: boolean; readonly mayNudge: boolean }>;
  /** The roster read afresh and proved COMPLETE; `undefined` when it is incomplete or cannot be read. */
  fresh(): Promise<readonly WardenSessionView[] | undefined>;
  /** The open pull requests on the board's cards; `undefined` when Pulls or Board is off or the board cannot be read. */
  pulls(): Promise<OpenPulls | undefined>;
  ciRuns(pull: CiPull, target: CiRunsTarget): Promise<CiRunsRead>;
  /** One passive receipt to the live autonomous lead of `sessionId`, under the episode (`lead-teller.ts`). Never throws. */
  readonly lead: TellEpisode;
  /**
   * Type `message` to the ferret under the episode (and the send id, a repeat of which is the same message). Never into a screen
   * a person holds (`later`). Never throws.
   */
  builder(sessionId: string, message: string, sendId: string, episode: string): Promise<EpisodeSent>;
  readonly memory: MachineMembersStore;
  readonly journal: { record(type: string, data: Readonly<Record<string, string | number | boolean>>): void };
}

/** The most pull requests one look reads: the checks of each are one read of GitHub. */
export const CI_MAX_PULLS = 30;

const minutes = (ms: number): number => Math.max(1, Math.round(ms / 60_000));
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** A repository as an episode names it: GitHub's names ignore case, so one repository is one spelling (Board's `prIdentity`). */
const repoOf = (pull: CiPull): string => `${pull.repo.owner}/${pull.repo.name}`.toLowerCase();

/** A ferret that does a job by itself: the only holder whose pull request is watched. It may have ended: a lead hears of that. */
const standing = (session: WardenSessionView | undefined): session is WardenSessionView =>
  session !== undefined &&
  session.config.mode === 'auto' &&
  session.config.label !== WARDEN_LABEL &&
  session.config.wardenLineage !== true;

/** What one pull request's read gave: its checks that failed, for the base rule. */
interface Failing {
  readonly pull: CiPull;
  readonly names: ReadonlySet<string>;
}

/** Whether `check` fails on THAT head of a base, as one complete read of it says. */
const failsOnBase = (read: CiRunsRead, check: string, sha: string): boolean =>
  read.kind === 'read' && read.sha === sha && failedNames(read.checks).has(check);

/** The journal-only note of an episode nobody could be told (no lead): said once, never a reason not to tell it later. */
const quiet = (key: string): string => `quiet|${key}`;

export class WardenCiWaits {
  constructor(private readonly ports: CiWaitsPorts) {}

  /**
   * The pull requests on which `check` still fails widely, or `undefined` when it no longer does: each must still be on the
   * board's open cards, still merge into `base` and still fail it, read again. One that left the board, was retargeted, went
   * green or did not answer no longer counts.
   */
  private async stillWidely(
    entries: readonly Failing[],
    check: string,
    base: string,
  ): Promise<readonly CiPull[] | undefined> {
    const board = await this.ports.pulls();
    if (board === undefined) return undefined;
    const fresh: ReadonlySet<string>[] = [];
    const kept: CiPull[] = [];
    for (const { pull } of entries.filter(entry => entry.names.has(check))) {
      // Still on the board's open cards, still merging into THIS base (the board's and GitHub's own word), still failing it.
      const now = board.pulls.find(each => repoOf(each) === repoOf(pull) && each.number === pull.number);
      if (now === undefined || now.base !== base) continue;
      const again = await this.ports.ciRuns(now, { pr: now.number });
      if (again.kind !== 'read' || (again.pull?.base !== undefined && again.pull.base !== base)) continue;
      const names = failedNames(again.checks);
      fresh.push(names);
      if (names.has(check)) kept.push(now);
    }
    return widelyFailing(fresh).includes(check) ? kept : undefined;
  }

  /**
   * Whether the board's open cards still link this pull request, held by the SAME ferret (read afresh; a board that cannot be
   * read is no): a report about a holder whose pull request went to another ferret is stale.
   */
  private async onBoard(pull: CiPull): Promise<boolean> {
    const board = await this.ports.pulls();
    const same = (each: CiPull): boolean =>
      repoOf(each) === repoOf(pull) && each.number === pull.number && each.holder === pull.holder;
    return board !== undefined && board.pulls.some(same);
  }

  /** One look. Total. */
  async look(): Promise<void> {
    try {
      const config = await this.ports.config();
      if (!config.enabled) return;
      const fleet = await this.ports.fresh();
      if (fleet === undefined) return;
      const byId = new Map(fleet.map(session => [session.config.id, session]));
      const board = await this.ports.pulls();
      if (board === undefined) return;
      const { pulls } = board;
      // At the cap, the pull requests of ferrets that are working come first; those of stopped ones fill what is left.
      const mine = pulls.filter(pull => standing(byId.get(pull.holder)));
      const working = (pull: CiPull): boolean => {
        const holder = byId.get(pull.holder);
        return holder !== undefined && !isTerminalStatus(holder.state.status);
      };
      const watched = [...mine.filter(working), ...mine.filter(pull => !working(pull))].slice(0, CI_MAX_PULLS);
      // The memory is a cache and the samples: one that cannot be read is an empty one (a Mailbox call more, never a notice).
      let memory = decodeCiMemory(await this.ports.memory.read().catch(() => ({})));
      const told = new Set(memory.told);
      /** An episode the Mailbox took, or already held: never asked of it again while the cache keeps it. */
      const note = (key: string): void => {
        told.delete(key);
        told.add(key);
      };
      const failing: Failing[] = [];

      for (const pull of watched) {
        const answer = await this.ports
          .ciRuns(pull, { pr: pull.number })
          .catch((): CiRunsRead => ({ kind: 'unknown', why: 'read failed' }));
        if (answer.kind !== 'read') continue;
        const holder = byId.get(pull.holder);
        const running = holder !== undefined && !isTerminalStatus(holder.state.status);
        const conflict = conflictKey(repoOf(pull), pull.number, answer);
        if (conflict !== undefined && !told.has(conflict) && (!running || config.mayNudge)) {
          const sent = await this.tellConflict(pull, answer, conflict, running, byId, told);
          if (sent === 'sent' || sent === 'told') note(conflict);
          if (sent === 'no_lead') note(quiet(conflict));
        }
        // A pull request whose ferret has ended has no wait to name but the conflict: nobody is stuck on its checks.
        if (!running) continue;
        memory = { ...memory, history: recordSamples(memory.history, repoOf(pull), answer.checks) };
        failing.push({ pull, names: failedNames(answer.checks) });
        for (const wait of waitsOf(repoOf(pull), pull.number, answer.sha, answer.checks, memory.history)) {
          if (told.has(wait.key)) continue;
          const sent = await this.tellWait(pull, wait, byId, told);
          if (sent === 'sent' || sent === 'told') note(wait.key);
          if (sent === 'no_lead') note(quiet(wait.key));
        }
      }
      await this.baseLook(failing, byId, told, note);
      memory = { ...memory, told: [...told].slice(-MAX_TOLD) };
      await this.ports.memory.write(encodeCiMemory(memory));
    } catch (error) {
      this.ports.journal.record('fleet.warden_ci_wait_failed', { reason: reasonOf(error).slice(0, 200) });
    }
  }

  /**
   * A conflicting pull request: its ferret is typed to merge the base (only when the owner lets the Warden nudge alone, and never
   * into a screen a person holds); a ferret that has ended cannot be, so its lead is told. Either way under the ONE episode, so
   * a builder told and then stopped is never told of again through its lead, nor a lead told and then the builder resumed.
   */
  private async tellConflict(
    pull: CiPull,
    answer: Extract<CiRunsRead, { kind: 'read' }>,
    key: string,
    running: boolean,
    byId: ReadonlyMap<string, WardenSessionView>,
    told: ReadonlySet<string>,
  ): Promise<EpisodeSent | 'no_lead'> {
    const facts = { kind: 'conflict', repo: repoOf(pull), pr: pull.number };
    if (running) {
      const sent = await this.ports.builder(pull.holder, conflictNotice(pull.url), ciSendId(key), ciEpisode(key));
      if (sent === 'sent') this.ports.journal.record('fleet.warden_ci_told', facts);
      return sent;
    }
    if (leadOf(pull.holder, byId) === undefined) {
      if (!told.has(quiet(key))) this.ports.journal.record('fleet.warden_ci_no_lead', facts);
      return 'no_lead';
    }
    // The base branch is what GitHub's own pull request answer says, never the board's copy of it.
    const base = answer.pull?.base;
    const sent = await this.ports.lead({
      sessionId: pull.holder,
      episode: ciEpisode(key),
      cause: { kind: 'ci_wait', why: { code: 'conflict', pr: pull.url, ...(base === undefined ? {} : { base }) } },
      // Still the same head, conflicting with the SAME base and no CI begun, the builder still stopped, the pull request still open.
      still: async fleet => {
        const holder = fleet.find(session => session.config.id === pull.holder);
        if (holder !== undefined && !isTerminalStatus(holder.state.status)) return false;
        const again = await this.ports.ciRuns(pull, { pr: pull.number });
        return (
          again.kind === 'read' &&
          conflictKey(repoOf(pull), pull.number, again) === key &&
          again.pull?.base === base &&
          (await this.onBoard(pull))
        );
      },
    });
    if (sent === 'sent') this.ports.journal.record('fleet.warden_ci_told', facts);
    return sent;
  }

  /** Tell the lead of a hung check, or note a queued one. */
  private async tellWait(
    pull: CiPull,
    wait: CiWait,
    byId: ReadonlyMap<string, WardenSessionView>,
    told: ReadonlySet<string>,
  ): Promise<EpisodeSent | 'no_lead'> {
    const facts = {
      kind: wait.kind,
      repo: repoOf(pull),
      pr: pull.number,
      check: wait.check,
      minutes: minutes(wait.runMs),
    };
    if (wait.kind === 'queued') {
      // Waiting for a runner is not stuck: journalled once (while the cache keeps it), and nobody is told.
      this.ports.journal.record('fleet.warden_ci_queued', { ...facts, usualMinutes: minutes(wait.usualMs) });
      return 'told';
    }
    if (leadOf(pull.holder, byId) === undefined) {
      if (!told.has(quiet(wait.key))) this.ports.journal.record('fleet.warden_ci_no_lead', facts);
      return 'no_lead';
    }
    const sent = await this.ports.lead({
      sessionId: pull.holder,
      episode: ciEpisode(wait.key),
      cause: {
        kind: 'ci_wait',
        why: {
          code: 'hung',
          check: wait.check,
          pr: pull.url,
          runMin: minutes(wait.runMs),
          usualMin: minutes(wait.usualMs),
        },
      },
      // Still the same head, the check still running, its holder still running, the pull request still open.
      still: async fleet => {
        const holder = fleet.find(session => session.config.id === pull.holder);
        if (holder === undefined || isTerminalStatus(holder.state.status)) return false;
        const again = await this.ports.ciRuns(pull, { pr: pull.number });
        return (
          again.kind === 'read' &&
          again.sha === wait.key.split('|')[2] &&
          // The SAME run, still the only one of its name: a re-run (another attempt, a new start) is not what was measured.
          again.checks.some(
            each =>
              each.name === wait.check &&
              each.status === 'running' &&
              each.runs === 1 &&
              each.start !== undefined &&
              each.start === wait.start,
          ) &&
          (await this.onBoard(pull))
        );
      },
    });
    if (sent === 'sent') this.ports.journal.record('fleet.warden_ci_told', facts);
    return sent;
  }

  /**
   * The base rule: a check failing on enough open pull requests of one base is read on the base, and told once, to the top
   * lead, if it fails there too. An episode is one base head and one check (never a pull request, never a recipient).
   */
  private async baseLook(
    failing: readonly Failing[],
    byId: ReadonlyMap<string, WardenSessionView>,
    told: ReadonlySet<string>,
    note: (key: string) => void,
  ): Promise<void> {
    const groups = new Map<string, Failing[]>();
    for (const entry of failing) {
      if (entry.pull.base === undefined) continue;
      const scope = `base|${repoOf(entry.pull)}|${entry.pull.base}`;
      groups.set(scope, [...(groups.get(scope) ?? []), entry]);
    }
    for (const [scope, entries] of groups) {
      const candidates = widelyFailing(entries.map(entry => entry.names));
      const reader = entries[0]?.pull;
      if (reader === undefined || reader.base === undefined || candidates.length === 0) continue;
      const base = reader.base;
      const answer = await this.ports
        .ciRuns(reader, { branch: base })
        .catch((): CiRunsRead => ({ kind: 'unknown', why: 'read failed' }));
      if (answer.kind !== 'read') continue;
      const onBase = failedNames(answer.checks);
      for (const check of candidates.filter(name => onBase.has(name))) {
        const key = `${scope}|${answer.sha}|${check}`;
        if (told.has(key)) continue;
        const failed = answer.checks.find(each => each.name === check && each.status === 'failed');
        const since = failed?.end ?? failed?.start ?? failed?.createdAt ?? '';
        const sent = await this.tellBase(reader, base, check, since, answer.sha, key, entries, byId, told);
        if (sent === 'sent' || sent === 'told') note(key);
        if (sent === 'no_lead') note(quiet(key));
      }
    }
  }

  /**
   * Tell the top lead the base looks broken, once. The top lead is the one above the holders of the failing pull requests (the first
   * by id when there are several lines); the ferret that speaks for it is the lowest id under it. With no lead at all it is an
   * Activity line and nothing else.
   */
  private async tellBase(
    pull: CiPull,
    base: string,
    check: string,
    since: string,
    sha: string,
    key: string,
    entries: readonly Failing[],
    byId: ReadonlyMap<string, WardenSessionView>,
    told: ReadonlySet<string>,
  ): Promise<EpisodeSent | 'no_lead'> {
    const facts = { kind: 'base_broken', repo: repoOf(pull), check };
    const tops = entries
      .filter(entry => entry.names.has(check))
      .flatMap(entry => topLeadOf(entry.pull.holder, byId)?.top ?? [])
      .sort();
    const top = tops[0];
    if (top === undefined) {
      if (!told.has(quiet(key))) this.ports.journal.record('fleet.warden_ci_no_lead', facts);
      return 'no_lead';
    }
    const sessionId = [...byId.keys()].filter(id => leadOf(id, byId) === top).sort()[0] ?? top;
    const sent = await this.ports.lead({
      sessionId,
      episode: ciEpisode(key),
      cause: { kind: 'ci_wait', why: { code: 'base_broken', check, repo: repoOf(pull), base, since } },
      // Still failing that check on enough of the pull requests the board links now (read again), whose top lead is still the one
      // this report goes to, and on the same base head.
      still: async fleet => {
        const kept = await this.stillWidely(entries, check, base);
        if (kept === undefined) return false;
        const fresh = new Map(fleet.map(session => [session.config.id, session]));
        const nowTop = kept.flatMap(each => topLeadOf(each.holder, fresh)?.top ?? []).sort()[0];
        return (
          nowTop === top &&
          leadOf(sessionId, fresh) === top &&
          failsOnBase(await this.ports.ciRuns(pull, { branch: base }), check, sha)
        );
      },
    });
    if (sent === 'sent') this.ports.journal.record('fleet.warden_ci_told', facts);
    return sent;
  }
}
