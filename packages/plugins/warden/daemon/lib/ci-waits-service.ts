/**
 * CI WAITS, ACTING (`ci-waits.ts` holds the rules): one look reads the checks of the open pull requests ferrets hold and tells a lead.
 *
 * NOTHING UNREAD IS JUDGED. A roster that is not complete, a board that cannot be read, a pull request whose checks did not
 * answer (`unknown`, a read cut short) and a memory that cannot be read each end the look or skip that one pull request.
 * The Warden types into a ferret in exactly one case: the builder of a pull request that conflicts with its base, asked once to
 * merge the base (only when the owner lets it nudge alone, and never into a screen a person holds). It never stops, interrupts or
 * restarts one, never re-runs CI and never tells the owner: a lead is told through the teller's LEAD-ONLY delivery, which keeps
 * trying for a live lead and puts nothing on the owner's list. With no lead to tell the wait is journalled (Activity) and
 * nothing else happens.
 *
 * ONE NOTICE PER EPISODE, FOR AS LONG AS THE EPISODE. An episode is one head commit of one pull request and one check (a base: one repository, one base
 * branch, one check, one top lead). What was told of it (this memory's told list AND the teller's settled row) lives exactly as long
 * as the episode: it is deleted only when the episode ENDS (the pull request left the board's open ones, its head moved, the conflict
 * is gone, the check is green) and never evicted by count or age while it is open. With too many open episodes to remember a NEW
 * notice is refused (fail toward silence, said in the journal), never an old one forgotten. Before an episode is told to anyone, every
 * recipient it could ever have gone to (the builder and every lead above it, live or not) is asked of Mailbox itself. The teller records the telling durably before it is delivered, under a stable id, so a
 * daemon that stops anywhere neither tells twice nor loses the word: the episode is written down here only AFTER the telling
 * is recorded, and a telling retried after a stop finds the teller's own record ("already").
 *
 * Pure but for its ports.
 */
import type { CiRunsRead, CiRunsTarget } from '@ferretry/plugin-pulls/contract';
import {
  MAX_TOLD,
  ciSendId,
  conflictKey,
  conflictNotice,
  decodeCiMemory,
  encodeCiMemory,
  failedNames,
  greenOnBase,
  recordSamples,
  topLeadOf,
  waitsOf,
  widelyFailing,
  type CiWait,
} from './ci-waits.ts';
import { leadOf } from './lead.ts';
import type { TellLead } from './lead-teller.ts';
import type { MachineMembersStore } from './machine-notices.ts';
import { isTerminalStatus, WARDEN_LABEL, type WardenSessionView } from './types.ts';

/** What the board's open cards link: `complete` is false when the board was only part read (a pull request missing from it is then not over). */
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

export interface CiWaitsPorts {
  /** The Warden is on, and may it type to a ferret (a nudge) by itself. */
  config(): Promise<{ readonly enabled: boolean; readonly mayNudge: boolean }>;
  /** The roster read afresh and proved COMPLETE; `undefined` when it is incomplete or cannot be read. */
  fresh(): Promise<readonly WardenSessionView[] | undefined>;
  /** The open pull requests on the board's cards; `undefined` when Pulls or Board is off or the board cannot be read. */
  pulls(): Promise<OpenPulls | undefined>;
  ciRuns(pull: CiPull, target: CiRunsTarget): Promise<CiRunsRead>;
  readonly lead: TellLead;
  /**
   * Take out the lead's report of this conflict when it was DROPPED at delivery (stale, unread, the builder live again): `true`
   * when there was one, so the episode may be told afresh. A report still waiting or already delivered stays: `false`. Never throws.
   */
  reopen(sessionId: string, causeKey: string): Promise<boolean>;
  /**
   * Type `message` to the ferret, under an id of the episode: `sent` once it was typed, `held` while a person holds its screen
   * or when it was taken back untyped (a fresh read next look, under a new id), `refused` when the Mailbox said nothing was
   * typed, `unsure` when it may have been typed or may still be (the Mailbox's unconfirmed send, a notice that cannot be taken
   * back): settled, and never sent again to this ferret or its lead. Never throws.
   */
  builder(sessionId: string, message: string, sendId: string): Promise<'sent' | 'held' | 'refused' | 'unsure'>;
  /**
   * Whether this ferret's Mailbox may already hold a notice of the episode (any earlier attempt, read from the Mailbox itself and
   * never from the told list a busy look evicts): anything but a proof that none was typed or is waiting. Asked before the episode's
   * lead is told in the builder's place, so a builder that was typed and then stopped is not told about twice. Absent: no proof.
   */
  builderTold?(sessionId: string, sendId: string): Promise<boolean>;
  /**
   * Whether this LEAD's Mailbox may already hold the report of the episode (its own record, never Warden's row): anything but a proof
   * that it never did. Asked of every lead above the builder, live or stopped, before the episode is told to anyone.
   */
  leadTold?(lead: string, sendId: string): Promise<boolean>;
  /**
   * The episode is over: the teller's rows of it are taken out. `false` when one is still being delivered or it could not be done:
   * the episode is then kept and asked again at the next look. Never throws.
   */
  end(causeKey: string): Promise<boolean>;
  readonly memory: MachineMembersStore;
  readonly journal: { record(type: string, data: Readonly<Record<string, string | number | boolean>>): void };
}

/** More generations than a real line has: a loop in the records ends here. */
const MAX_LINE = 16;

/** The most pull requests one look reads: the checks of each are one read of GitHub. */
export const CI_MAX_PULLS = 30;

const minutes = (ms: number): number => Math.max(1, Math.round(ms / 60_000));
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const repoOf = (pull: CiPull): string => `${pull.repo.owner}/${pull.repo.name}`;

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

export class WardenCiWaits {
  constructor(private readonly ports: CiWaitsPorts) {}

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
      // Without the memory nothing is judged: an episode could be told again every look.
      let memory = decodeCiMemory(await this.ports.memory.read());
      const told = new Set(memory.told);
      /** The episodes still true this look, the scopes read, and those that did not answer. */
      const live = new Set<string>();
      const read = new Set<string>();
      const unread = new Set<string>();
      const failing: Failing[] = [];
      /** Room for one more open episode: past it a NEW notice is refused, said once a look, and nothing old is forgotten. */
      let refused = false;
      const room = (kind: string): boolean => {
        if (told.size < MAX_TOLD) return true;
        if (!refused) this.ports.journal.record('fleet.warden_ci_refused', { kind, open: told.size });
        refused = true;
        return false;
      };
      const remember = async (key: string): Promise<void> => {
        told.add(key);
        memory = { ...memory, told: [...told] };
        await this.ports.memory.write(encodeCiMemory(memory));
      };
      const forget = async (key: string): Promise<void> => {
        told.delete(key);
        memory = { ...memory, told: [...told] };
        await this.ports.memory.write(encodeCiMemory(memory));
      };

      for (const pull of watched) {
        const scope = `${repoOf(pull)}#${pull.number}`;
        const answer = await this.ports
          .ciRuns(pull, { pr: pull.number })
          .catch((): CiRunsRead => ({ kind: 'unknown', why: 'read failed' }));
        if (answer.kind !== 'read') {
          unread.add(scope);
          continue;
        }
        read.add(scope);
        const holder = byId.get(pull.holder);
        const running = holder !== undefined && !isTerminalStatus(holder.state.status);
        const conflict = conflictKey(repoOf(pull), pull.number, answer);
        if (conflict !== undefined) {
          live.add(conflict);
          // Told means DELIVERED: a report the teller dropped at drain leaves the episode untold, so the current conflict is told afresh.
          if (told.has(conflict) && (await this.ports.reopen(pull.holder, conflict))) await forget(conflict);
          if (!told.has(conflict) && (!running || config.mayNudge) && room('conflict')) {
            // Written down BEFORE a recipient is chosen or anything is sent: a restart that lost the memory after a send would
            // otherwise tell the OTHER recipient (the builder, then its lead once it stopped) of the same episode, and the
            // Mailbox's send ledger keeps one id per ferret, not per episode. If the write fails nothing is sent; an untold
            // episode is taken back out. A crash between the two loses the one notice (declared: a notice never doubles).
            await remember(conflict);
            if (!(await this.tellConflict(pull, answer, conflict, running, config.mayNudge, byId)))
              await forget(conflict);
          }
        } else if (answer.pull?.mergeState !== 'clean' && answer.pull?.mergeState !== 'dirty') {
          // GitHub has not said whether it conflicts (or this was not a pull request's answer): that never ends an episode.
          for (const key of told) if (key.startsWith(`conflict|${scope}|`)) live.add(key);
        }
        // A pull request whose ferret has ended has no wait to name but the conflict: nobody is stuck on its checks. A wait it was
        // told stays open meanwhile (it is not over because its ferret stopped), so its word is not told again when it resumes.
        if (!running) {
          for (const key of told)
            if (key.startsWith(`hung|${scope}|`) || key.startsWith(`queued|${scope}|`)) live.add(key);
          continue;
        }
        memory = { ...memory, history: recordSamples(memory.history, repoOf(pull), answer.checks) };
        failing.push({ pull, names: failedNames(answer.checks) });
        for (const wait of waitsOf(repoOf(pull), pull.number, answer.sha, answer.checks, memory.history)) {
          live.add(wait.key);
          if (told.has(wait.key) || !room(wait.kind)) continue;
          if (await this.tellWait(pull, wait, byId)) await remember(wait.key);
        }
      }
      await this.baseLook({ failing, pulls, byId, told, live, read, unread, remember, room });
      // An episode is forgotten only when it ENDED: its scope was read and it is no longer true, or its pull request left the board's
      // open ones (merged, closed: only on a complete read of the board). One whose scope was not read this look is kept, and
      // so is one whose rows the teller could not take out yet.
      const open = new Set(pulls.map(each => `${repoOf(each)}#${each.number}`));
      const over = (key: string): boolean => {
        const scope = scopeOf(key);
        if (live.has(key) || unread.has(scope)) return false;
        return read.has(scope) || (board.complete && !scope.startsWith('base|') && !open.has(scope));
      };
      const kept: string[] = [];
      for (const key of told) {
        if (!over(key)) kept.push(key);
        else if (!key.startsWith('queued|') && !(await this.ports.end(key).catch(() => false))) kept.push(key);
      }
      memory = { ...memory, told: kept };
      await this.ports.memory.write(encodeCiMemory(memory));
    } catch (error) {
      this.ports.journal.record('fleet.warden_ci_wait_failed', { reason: reasonOf(error).slice(0, 200) });
    }
  }

  /**
   * A conflicting pull request: its ferret is typed to merge the base (only when the owner lets the Warden nudge alone, and never
   * into a screen a person holds); a ferret that has ended cannot be, so its lead is told. `true` once the episode is settled.
   */
  private async tellConflict(
    pull: CiPull,
    answer: Extract<CiRunsRead, { kind: 'read' }>,
    key: string,
    running: boolean,
    mayNudge: boolean,
    byId: ReadonlyMap<string, WardenSessionView>,
  ): Promise<boolean> {
    const facts = { kind: 'conflict', repo: repoOf(pull), pr: pull.number };
    // The base branch is what GitHub's own pull request answer says, never the board's copy of it.
    const base = answer.pull?.base;
    if (running) {
      if (!mayNudge) return false;
      // A lead may have been told this episode while the builder was stopped: a builder that resumed is not typed it again.
      if (await this.leadsHold(pull.holder, ciSendId(key), byId)) {
        this.ports.journal.record('fleet.warden_ci_unconfirmed', facts);
        return true;
      }
      const sent = await this.ports.builder(pull.holder, conflictNotice(pull.url), ciSendId(key));
      if (sent === 'sent') this.ports.journal.record('fleet.warden_ci_told', facts);
      // `unsure`: it may still land and could not be taken back, so the episode stays written down and is never sent twice.
      if (sent === 'unsure') this.ports.journal.record('fleet.warden_ci_unconfirmed', facts);
      return sent === 'sent' || sent === 'unsure';
    }
    if (leadOf(pull.holder, byId) === undefined) {
      this.ports.journal.record('fleet.warden_ci_no_lead', facts);
      return true;
    }
    // The builder may have been typed this very episode before it stopped: that is the notice, and the lead is not told it again.
    if (
      (await this.ports.builderTold?.(pull.holder, ciSendId(key)).catch(() => true)) === true ||
      (await this.leadsHold(pull.holder, ciSendId(key), byId))
    ) {
      this.ports.journal.record('fleet.warden_ci_unconfirmed', facts);
      return true;
    }
    const outcome = await this.ports.lead({
      sessionId: pull.holder,
      causeKey: key,
      still: {
        kind: 'conflict',
        project: pull.project,
        repo: pull.repo,
        pr: pull.number,
        sha: answer.sha,
        holder: pull.holder,
        ...(base === undefined ? {} : { base }),
      },
      // One id for the episode, whichever route tells it: the builder's, or the lead's after the builder stopped.
      sendId: ciSendId(key),
      cause: { kind: 'ci_wait', why: { code: 'conflict', pr: pull.url, ...(base === undefined ? {} : { base }) } },
    });
    if (outcome === 'unsent') return false;
    this.ports.journal.record('fleet.warden_ci_told', facts);
    return true;
  }

  /**
   * Whether ANY lead above the holder (the next one to tell and every one above, live or stopped) may already hold the episode's
   * report in its Mailbox: the one who was told is not always the one who would be told now. An answer that cannot be read counts as yes.
   */
  private async leadsHold(
    holder: string,
    sendId: string,
    byId: ReadonlyMap<string, WardenSessionView>,
  ): Promise<boolean> {
    if (this.ports.leadTold === undefined) return false;
    for (const lead of ancestorsOf(holder, byId))
      if (await this.ports.leadTold(lead, sendId).catch(() => true)) return true;
    return false;
  }

  /** Tell the lead of a hung check, or note a queued one. `true` once the episode is settled and may be written down. */
  private async tellWait(pull: CiPull, wait: CiWait, byId: ReadonlyMap<string, WardenSessionView>): Promise<boolean> {
    const facts = {
      kind: wait.kind,
      repo: repoOf(pull),
      pr: pull.number,
      check: wait.check,
      minutes: minutes(wait.runMs),
    };
    if (wait.kind === 'queued') {
      this.ports.journal.record('fleet.warden_ci_queued', { ...facts, usualMinutes: minutes(wait.usualMs) });
      return true;
    }
    if (leadOf(pull.holder, byId) === undefined) {
      this.ports.journal.record('fleet.warden_ci_no_lead', facts);
      return true;
    }
    const outcome = await this.ports.lead({
      sessionId: pull.holder,
      causeKey: wait.key,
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
    });
    if (outcome === 'unsent') return false;
    this.ports.journal.record('fleet.warden_ci_told', facts);
    return true;
  }

  /**
   * The base rule: a check failing on enough open pull requests of one base is read on the base, and told once, to the top
   * lead, if it fails there too. An episode is one base head and one check (never a pull request): it ends only when a COMPLETE
   * read of the base says that check is green, so a read that did not answer, and a check that is running again, end nothing.
   */
  private async baseLook(look: {
    readonly failing: readonly Failing[];
    readonly pulls: readonly CiPull[];
    readonly room: (kind: string) => boolean;
    readonly byId: ReadonlyMap<string, WardenSessionView>;
    readonly told: ReadonlySet<string>;
    readonly live: Set<string>;
    readonly read: Set<string>;
    readonly unread: Set<string>;
    readonly remember: (key: string) => Promise<void>;
  }): Promise<void> {
    const groups = new Map<string, Failing[]>();
    for (const entry of look.failing) {
      if (entry.pull.base === undefined) continue;
      const scope = `base|${repoOf(entry.pull)}|${entry.pull.base}`;
      groups.set(scope, [...(groups.get(scope) ?? []), entry]);
    }
    // An open episode of a base none of the failing pull requests reads now is still read, through any pull request of its repository:
    // it ends when that check is green on the base, not when the pull requests that failed on it went away.
    const scopes = new Set([...groups.keys(), ...[...look.told].filter(key => key.startsWith('base|')).map(scopeOf)]);
    for (const scope of scopes) {
      const entries = groups.get(scope) ?? [];
      const candidates = widelyFailing(entries.map(entry => entry.names));
      const open = [...look.told].filter(key => key.startsWith(`${scope}|`));
      const [, repo = '', ...branch] = scope.split('|');
      const base = branch.join('|');
      const reader = entries[0]?.pull ?? look.pulls.find(each => repoOf(each) === repo);
      if (reader === undefined || (candidates.length === 0 && open.length === 0)) continue;
      const answer = await this.ports
        .ciRuns(reader, { branch: base })
        .catch((): CiRunsRead => ({ kind: 'unknown', why: 'read failed' }));
      if (answer.kind !== 'read') {
        look.unread.add(scope);
        continue;
      }
      look.read.add(scope);
      const onBase = failedNames(answer.checks);
      // An episode stands until that check is GREEN on a complete read of the base: failing, running, queued or missing keeps it,
      // whatever the pull requests do.
      for (const key of open) {
        const [, , , , ...name] = key.split('|');
        if (!greenOnBase(answer, name.join('|'))) look.live.add(key);
      }
      for (const check of candidates.filter(name => onBase.has(name))) {
        const key = `${scope}|${answer.sha}|${check}`;
        look.live.add(key);
        if (look.told.has(key) || !look.room('base_broken')) continue;
        const failed = answer.checks.find(each => each.name === check && each.status === 'failed');
        const since = failed?.end ?? failed?.start ?? failed?.createdAt ?? '';
        if (await this.tellBase(reader, base, check, since, answer.sha, key, entries, look.byId))
          await look.remember(key);
      }
    }
  }

  /**
   * Tell the top lead the base looks broken, once. The top lead is the one above the holders of the failing pull requests (the first
   * by id when there are several lines); the ferret that speaks for it is the lowest id under it, whatever pull requests there are
   * now, so a restart speaks with the same one. With no lead at all it is an Activity line and nothing else. `true` once settled.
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
  ): Promise<boolean> {
    const tops = entries
      .filter(entry => entry.names.has(check))
      .flatMap(entry => topLeadOf(entry.pull.holder, byId)?.top ?? [])
      .sort();
    const top = tops[0];
    if (top === undefined) {
      this.ports.journal.record('fleet.warden_ci_no_lead', { kind: 'base_broken', repo: repoOf(pull), check });
      return true;
    }
    const sessionId = [...byId.keys()].filter(id => leadOf(id, byId) === top).sort()[0] ?? top;
    const outcome = await this.ports.lead({
      sessionId,
      causeKey: key,
      still: { kind: 'base', project: pull.project, repo: pull.repo, base, sha, check },
      cause: { kind: 'ci_wait', why: { code: 'base_broken', check, repo: repoOf(pull), base, since } },
    });
    if (outcome === 'unsent') return false;
    this.ports.journal.record('fleet.warden_ci_told', { kind: 'base_broken', repo: repoOf(pull), check });
    return true;
  }
}

/** Every ferret above `holder` on its line, live or stopped, nearest first: all that an episode of it could ever have been told to. */
function ancestorsOf(holder: string, byId: ReadonlyMap<string, WardenSessionView>): readonly string[] {
  const line: string[] = [];
  const seen = new Set<string>([holder]);
  let current = byId.get(holder)?.config.parent;
  while (current !== undefined && !seen.has(current) && line.length < MAX_LINE) {
    line.push(current);
    seen.add(current);
    current = byId.get(current)?.config.parent;
  }
  return line;
}

/** The scope an episode key belongs to: `<repo>#<pr>` of a pull request's, `base|<repo>|<base>` of a base's. */
function scopeOf(key: string): string {
  const parts = key.split('|');
  return parts[0] === 'base' ? parts.slice(0, 3).join('|') : (parts[1] ?? '');
}
