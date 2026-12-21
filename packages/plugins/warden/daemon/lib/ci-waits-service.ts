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
 * is sent in the same look that read the board and GitHub, never from an outbox drained later. A lead report is BUILT AGAIN,
 * whole, as the last step before the send (the fleet, the board and GitHub read afresh, the same code deriving it) and sent only
 * when it is the same report: recipient, pull requests, holders, bases and CI state. Anything changed sends nothing that look.
 * A missed notice is accepted (a crash between the claim and the send, a builder notice that waits and then its builder stops);
 * a second one is not.
 *
 * Pure but for its ports.
 */
import { canonicalJson } from '@ferretry/std';
import type { CiRunsRead, CiRunsTarget } from '@ferretry/plugin-pulls/contract';
import {
  MAX_TOLD,
  ciEpisode,
  ciSendId,
  conflictKey,
  conflictNotice,
  decodeCiMemory,
  encodeCiMemory,
  episodeRepo,
  failedNames,
  historyKey,
  recordSamples,
  topLeadOf,
  waitsOf,
  widelyFailing,
} from './ci-waits.ts';
import { leadOf } from './lead.ts';
import type { EpisodeRequest, TellEpisode } from './lead-teller.ts';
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

/** What one pull request's read gave: its checks that failed, for the base rule, and how an episode names its repository. */
interface Failing {
  readonly pull: CiPull;
  readonly names: ReadonlySet<string>;
  readonly repoKey: string;
}

/** A pull request as Board's `prIdentity` names it: one spelling of its repository, and its number. */
const identityOf = (pull: CiPull): string => `${repoOf(pull)}#${pull.number}`;

const runningIn = (byId: ReadonlyMap<string, WardenSessionView>, sessionId: string): boolean => {
  const session = byId.get(sessionId);
  return session !== undefined && !isTerminalStatus(session.state.status);
};

/** The journal-only note of an episode nobody could be told (no lead): said once, never a reason not to tell it later. */
const quiet = (key: string): string => `quiet|${key}`;

const UNREAD: CiRunsRead = { kind: 'unknown', why: 'read failed' };

/**
 * What one derivation sees: the fleet, the board's open pull requests, and GitHub read through `read` (each target at most once).
 * The look builds one; the last step before a lead report builds ANOTHER from fresh reads, and the report is derived from each by
 * the same code.
 */
interface View {
  readonly byId: ReadonlyMap<string, WardenSessionView>;
  readonly pulls: readonly CiPull[];
  read(pull: CiPull, target: CiRunsTarget): Promise<CiRunsRead>;
}

/**
 * A lead report, WHOLE: who hears it (`lead`, the lead of `sessionId`), what it says (`cause`, under `episode`) and everything it
 * rests on (`basis`: the pull requests, their holders and bases, the CI state read). Two are the same report only when every field
 * is equal. `lead` is `undefined` when nobody leads the ferret: then it is journalled, never sent.
 */
interface LeadPlan {
  readonly sessionId: string;
  readonly lead: string | undefined;
  readonly episode: string;
  readonly cause: EpisodeRequest['cause'];
  readonly basis: Readonly<Record<string, unknown>>;
}

const sameReport = (one: LeadPlan, other: LeadPlan): boolean => {
  const [a, b] = [canonicalJson(one), canonicalJson(other)];
  return a.ok && b.ok && a.text === b.text;
};

/** The pull requests one look reads: at the cap, those of ferrets that are working come first, stopped ones fill what is left. */
const watchedOf = (view: View): readonly CiPull[] => {
  const mine = view.pulls.filter(pull => standing(view.byId.get(pull.holder)));
  const working = (pull: CiPull): boolean => runningIn(view.byId, pull.holder);
  return [...mine.filter(working), ...mine.filter(pull => !working(pull))].slice(0, CI_MAX_PULLS);
};

/** Whether GitHub's own answer still calls the pull request open (an answer that does not say is not proof of closed). */
const openOn = (answer: Extract<CiRunsRead, { kind: 'read' }>): boolean => answer.pull?.open !== false;

/** The fields of a check's run that say WHICH run it is (a re-run is another) and where it stands, never a duration that grows. */
const runOf = (answer: Extract<CiRunsRead, { kind: 'read' }>, check: string): unknown => {
  const run = answer.checks.find(each => each.name === check);
  return run === undefined
    ? null
    : {
        runId: run.runId,
        jobId: run.jobId ?? null,
        attempt: run.attempt,
        runs: run.runs,
        start: run.start ?? null,
        status: run.status,
      };
};

/**
 * What a report rests on for one pull request: which one, who holds it, the board's base, and GitHub's whole answer for it (its
 * head, its own base, mergeability, open or not) with the run of `check`. Any of it changing is another report.
 */
const evidenceOf = (
  pull: CiPull,
  answer: Extract<CiRunsRead, { kind: 'read' }>,
  check?: string,
): Readonly<Record<string, unknown>> => ({
  pull: identityOf(pull),
  holder: pull.holder,
  boardBase: pull.base ?? null,
  sha: answer.sha,
  pr: answer.pull ?? null,
  run: check === undefined ? null : runOf(answer, check),
});

export class WardenCiWaits {
  constructor(private readonly ports: CiWaitsPorts) {}

  /** A view over `byId` and `pulls` whose GitHub reads are each made once, afresh. */
  private view(byId: ReadonlyMap<string, WardenSessionView>, pulls: readonly CiPull[]): View {
    const reads = new Map<string, Promise<CiRunsRead>>();
    return {
      byId,
      pulls,
      read: (pull, target) => {
        const name = `${repoOf(pull)}|${JSON.stringify(target)}`;
        const known = reads.get(name);
        if (known !== undefined) return known;
        const read = this.ports.ciRuns(pull, target).catch((): CiRunsRead => UNREAD);
        reads.set(name, read);
        return read;
      },
    };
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
      const view = this.view(byId, board.pulls);
      // The memory is a cache and the samples: one that cannot be read is an empty one (a Mailbox call more, never a notice).
      let memory = decodeCiMemory(await this.ports.memory.read().catch(() => ({})));
      const known = memory.history;
      const told = new Set(memory.told);
      /** An episode the Mailbox took, or already held: never asked of it again while the cache keeps it. */
      const note = (key: string): void => {
        told.delete(key);
        told.add(key);
      };
      const spent = (key: string, sent: EpisodeSent | 'no_lead'): void => {
        if (sent === 'sent' || sent === 'told') note(key);
        if (sent === 'no_lead') note(quiet(key));
      };
      const failing: Failing[] = [];

      for (const pull of watchedOf(view)) {
        const answer = await view.read(pull, { pr: pull.number });
        // A pull request GitHub says is closed or merged is not judged, whatever the board still links; nor one whose answer names
        // no repository id, since an episode is named by it alone.
        if (answer.kind !== 'read' || !openOn(answer)) continue;
        const repoKey = episodeRepo(answer);
        if (repoKey === undefined) continue;
        const identity = identityOf(pull);
        const running = runningIn(byId, pull.holder);
        const conflict = conflictKey(pull.number, answer);
        if (conflict !== undefined && !told.has(conflict) && (!running || config.mayNudge)) {
          const facts = { kind: 'conflict', repo: repoOf(pull), pr: pull.number };
          spent(
            conflict,
            running
              ? await this.typeBuilder(pull, conflict, facts)
              : await this.tellLead(view, conflict, facts, told, at => this.conflictPlan(at, identity, conflict)),
          );
        }
        // A pull request whose ferret has ended has no wait to name but the conflict: nobody is stuck on its checks.
        if (!running) continue;
        memory = { ...memory, history: recordSamples(memory.history, repoOf(pull), answer.checks) };
        failing.push({ pull, names: failedNames(answer.checks), repoKey });
        for (const wait of waitsOf(repoOf(pull), pull.number, answer.sha, answer.checks, memory.history, repoKey)) {
          if (told.has(wait.key)) continue;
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
            note(wait.key);
            continue;
          }
          spent(
            wait.key,
            await this.tellLead(view, wait.key, facts, told, at => this.hungPlan(at, identity, wait.key, known)),
          );
        }
      }
      await this.baseLook(view, failing, told, spent);
      memory = { ...memory, told: [...told].slice(-MAX_TOLD) };
      await this.ports.memory.write(encodeCiMemory(memory));
    } catch (error) {
      this.ports.journal.record('fleet.warden_ci_wait_failed', { reason: reasonOf(error).slice(0, 200) });
    }
  }

  /**
   * A conflicting pull request whose ferret is working: it is typed to merge the base (only when the owner lets the Warden nudge
   * alone, and never into a screen a person holds), under the ONE episode its lead would be told of.
   */
  private async typeBuilder(
    pull: CiPull,
    key: string,
    facts: Readonly<Record<string, string | number>>,
  ): Promise<EpisodeSent> {
    const sent = await this.ports.builder(pull.holder, conflictNotice(pull.url), ciSendId(key), ciEpisode(key));
    if (sent === 'sent') this.ports.journal.record('fleet.warden_ci_told', facts);
    return sent;
  }

  /**
   * Tell a lead one report, built by `build` from what the look saw, under its episode. The last step before the Mailbox send
   * builds it AGAIN, by the same `build`, from fresh reads (the fleet the teller just read, the board and GitHub read afresh),
   * and sends only when the two are the same whole report: recipient, pull requests, holders, bases and CI state. Anything
   * changed sends nothing this look (`later`; the episode is not spent). With no lead, an Activity line and nothing else.
   */
  private async tellLead(
    view: View,
    key: string,
    facts: Readonly<Record<string, string | number>>,
    told: ReadonlySet<string>,
    build: (view: View) => Promise<LeadPlan | undefined>,
  ): Promise<EpisodeSent | 'no_lead'> {
    const plan = await build(view);
    if (plan === undefined) return 'later';
    if (plan.lead === undefined) {
      if (!told.has(quiet(key))) this.ports.journal.record('fleet.warden_ci_no_lead', facts);
      return 'no_lead';
    }
    const sent = await this.ports.lead({
      sessionId: plan.sessionId,
      episode: plan.episode,
      cause: plan.cause,
      // Built again from fresh reads; the teller sends only the same rendered message. What the report rests on but never says
      // (which pull requests fail, the runs a usual time comes from) is compared here, as the plan's basis.
      rebuild: async fleet => {
        const board = await this.ports.pulls();
        if (board === undefined) return undefined;
        const again = await build(this.view(new Map(fleet.map(session => [session.config.id, session])), board.pulls));
        return again !== undefined && sameReport(again, plan)
          ? { sessionId: again.sessionId, cause: again.cause, episode: again.episode }
          : undefined;
      },
    });
    if (sent === 'sent') this.ports.journal.record('fleet.warden_ci_told', facts);
    return sent;
  }

  /** The report of a pull request that conflicts with its base while its ferret has ended: told to that ferret's lead. */
  private async conflictPlan(view: View, identity: string, key: string): Promise<LeadPlan | undefined> {
    const pull = watchedOf(view).find(each => identityOf(each) === identity);
    if (pull === undefined || runningIn(view.byId, pull.holder)) return undefined;
    const answer = await view.read(pull, { pr: pull.number });
    if (answer.kind !== 'read' || !openOn(answer) || conflictKey(pull.number, answer) !== key) return undefined;
    // The base branch is what GitHub's own pull request answer says, never the board's copy of it.
    const base = answer.pull?.base;
    return {
      sessionId: pull.holder,
      lead: leadOf(pull.holder, view.byId),
      episode: ciEpisode(key),
      cause: { kind: 'ci_wait', why: { code: 'conflict', pr: pull.url, ...(base === undefined ? {} : { base }) } },
      basis: { pull: evidenceOf(pull, answer) },
    };
  }

  /** The report of a check hung on a working ferret's pull request: told to that ferret's lead. */
  private async hungPlan(
    view: View,
    identity: string,
    key: string,
    known: Parameters<typeof waitsOf>[4],
  ): Promise<LeadPlan | undefined> {
    const pull = watchedOf(view).find(each => identityOf(each) === identity);
    if (pull === undefined || !runningIn(view.byId, pull.holder)) return undefined;
    const answer = await view.read(pull, { pr: pull.number });
    if (answer.kind !== 'read' || !openOn(answer)) return undefined;
    const repoKey = episodeRepo(answer);
    if (repoKey === undefined) return undefined;
    // The usual time from what the look started with and every run this view reads in the repository (the same pull requests
    // the look samples): a newer run elsewhere that moves the median is another report.
    let history = known;
    for (const each of watchedOf(view)) {
      if (!runningIn(view.byId, each.holder) || repoOf(each) !== repoOf(pull)) continue;
      const read = await view.read(each, { pr: each.number });
      if (read.kind === 'read' && openOn(read) && episodeRepo(read) !== undefined)
        history = recordSamples(history, repoOf(each), read.checks);
    }
    const wait = waitsOf(repoOf(pull), pull.number, answer.sha, answer.checks, history, repoKey).find(
      each => each.kind === 'hung' && each.key === key,
    );
    if (wait === undefined) return undefined;
    return {
      sessionId: pull.holder,
      lead: leadOf(pull.holder, view.byId),
      episode: ciEpisode(key),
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
      // The past runs the usual time is the median of (each names its run): a different sample is another report.
      basis: {
        pull: evidenceOf(pull, answer, wait.check),
        samples: history[historyKey(repoOf(pull), wait.check)] ?? [],
      },
    };
  }

  /**
   * The base rule: a check failing on enough open pull requests of one base is read on the base, and told once, to the top lead,
   * if it fails there too. An episode is one base head and one check (never a pull request, never a recipient).
   */
  private async baseLook(
    view: View,
    failing: readonly Failing[],
    told: ReadonlySet<string>,
    spent: (key: string, sent: EpisodeSent | 'no_lead') => void,
  ): Promise<void> {
    const groups = new Map<string, Failing[]>();
    for (const entry of failing) {
      if (entry.pull.base === undefined) continue;
      const scope = `${repoOf(entry.pull)}|${entry.pull.base}`;
      groups.set(scope, [...(groups.get(scope) ?? []), entry]);
    }
    for (const entries of groups.values()) {
      const candidates = widelyFailing(entries.map(entry => entry.names));
      const reader = entries[0]?.pull;
      const repoKey = entries[0]?.repoKey;
      if (reader === undefined || repoKey === undefined || reader.base === undefined || candidates.length === 0)
        continue;
      const base = reader.base;
      const answer = await view.read(reader, { branch: base });
      if (answer.kind !== 'read') continue;
      const onBase = failedNames(answer.checks);
      for (const check of candidates.filter(name => onBase.has(name))) {
        const key = `base|${repoKey}|${base}|${answer.sha}|${check}`;
        if (told.has(key)) continue;
        const facts = { kind: 'base_broken', repo: repoOf(reader), check };
        spent(
          key,
          await this.tellLead(view, key, facts, told, at => this.basePlan(at, repoOf(reader), base, check, key)),
        );
      }
    }
  }

  /**
   * The report that `check` fails on the head of `base` and on enough of the open pull requests into it, told to the top lead above
   * the holders of the failing ones (the first by id when there are several lines); the ferret that speaks for it is the lowest id
   * under it. A pull request counts only while the board AND GitHub both say it merges into `base`.
   */
  private async basePlan(
    view: View,
    repo: string,
    base: string,
    check: string,
    key: string,
  ): Promise<LeadPlan | undefined> {
    const entries: (Failing & { readonly evidence: unknown })[] = [];
    for (const pull of watchedOf(view)) {
      if (!runningIn(view.byId, pull.holder) || repoOf(pull) !== repo || pull.base !== base) continue;
      const answer = await view.read(pull, { pr: pull.number });
      if (answer.kind !== 'read' || !openOn(answer)) continue;
      if (answer.pull?.base !== undefined && answer.pull.base !== base) continue;
      const repoKey = episodeRepo(answer);
      if (repoKey === undefined) continue;
      const names = failedNames(answer.checks);
      entries.push({
        pull,
        names,
        repoKey,
        evidence: { ...evidenceOf(pull, answer, check), fails: names.has(check) },
      });
    }
    const reader = entries[0]?.pull;
    const repoKey = entries[0]?.repoKey;
    if (reader === undefined || repoKey === undefined || entries.some(entry => entry.repoKey !== repoKey))
      return undefined;
    if (!widelyFailing(entries.map(entry => entry.names)).includes(check)) return undefined;
    const onBase = await view.read(reader, { branch: base });
    if (onBase.kind !== 'read' || `base|${repoKey}|${base}|${onBase.sha}|${check}` !== key) return undefined;
    const failed = onBase.checks.find(each => each.name === check && each.status === 'failed');
    if (failed === undefined) return undefined;
    const qualifying = entries.filter(entry => entry.names.has(check)).map(entry => entry.pull);
    const top = qualifying.flatMap(pull => topLeadOf(pull.holder, view.byId)?.top ?? []).sort()[0];
    const sessionId =
      top === undefined ? '' : ([...view.byId.keys()].filter(id => leadOf(id, view.byId) === top).sort()[0] ?? top);
    return {
      sessionId,
      lead: top === undefined ? undefined : leadOf(sessionId, view.byId),
      episode: ciEpisode(key),
      cause: {
        kind: 'ci_wait',
        why: {
          code: 'base_broken',
          check,
          repo,
          base,
          since: failed.end ?? failed.start ?? failed.createdAt ?? '',
        },
      },
      // Every pull request counted (failing or not: the count is the rule), as GitHub answered for it, and the base head's run.
      basis: { pulls: entries.map(entry => entry.evidence), sha: onBase.sha, run: runOf(onBase, check) },
    };
  }
}
