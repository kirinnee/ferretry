import type { FerretId } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { RestartQueueEntry } from '../session-restart.ts';
import type { TurnUsage } from '../kinds.ts';
import type { LaunchRecord } from '../state/launch-record.state.ts';
import type { AgentControl, LimitsFile } from '../state.ts';

/** What one auto-resume pass did: how many ferrets came back, and which could not, each with the reason a person can act on. */
export interface AutoResumeReport {
  /** When the pass ran (an ISO instant). */
  readonly at: string;
  readonly resumed: number;
  readonly skipped: readonly { readonly sessionId: string; readonly reason: string }[];
}

/** From `at` on, a ferret spends `login` (`undefined`: the sign-in cannot be established from what was recorded). */
export interface FerretLoginChange {
  readonly at: Instant;
  readonly login: string | undefined;
}

/**
 * WHICH SIGN-IN A FERRET SPENT, over time, read from the launches its record keeps (written by the write that publishes each launch): the login it started on
 * (`undefined`: not established) and each time it changed to another, oldest first. LOGIN ids only (never a runtime name, which may share a login or differ from it), and
 * an entry that stays on the same login is not a change. Ids and instants: no value, no path.
 */
export interface FerretLoginTimeline {
  readonly first: string | undefined;
  readonly changes: readonly FerretLoginChange[];
  /**
   * How many separate conversations (transcripts) the launches name. More than one means the ferret's current transcript
   * does not hold what it spent before a fresh conversation, so a reader of that transcript is reading only part of it.
   */
  readonly transcripts: number;
  /** How many launches have succeeded, every one (a same-login resume included): the generation a cached figure is read under. */
  readonly launches: number;
}

/**
 * What a ferret's own documents say about it that the insights index needs and its transcript cannot give (today's
 * `createAnalyticsCandidateSource`): the model the operator SELECTED (never the one the harness observed, which is
 * transcript evidence), the daemon's send counter, and the readings its state recorded. Every member is `null` when the
 * document does not say; a null is "not stated", never zero. Read from `config.json` and `state.json`, so a ferret
 * converted from v4 carries it exactly as it was.
 */
export interface FerretIngestEvidence {
  readonly selectedModel: string | null;
  readonly turns: number | null;
  readonly startedAt: string | null;
  readonly contextWindow: number | null;
  readonly contextEndPercent: number | null;
  /** The used-token count the harness last reported for the context (`state.contextTokens`); the live read serves it. */
  readonly contextTokens: number | null;
}

/**
 * A limit a LIVE ferret's pane proves its login has reached (today's `storagePaneLimits` row): the harness announced a
 * usage or spend limit that the provider's own reading cannot see. One row per limited live ferret, derived from its
 * state each time it is read and kept nowhere, so it ends the moment the ferret is released (the pane shows no limit
 * any more, or it is stopped) or its reset time passes.
 *
 * `notice` is the harness's own sentence, read from a masked screen. `login` is the login the ferret launched on;
 * `runtime` is the runtime it was started on, for a ferret whose record names no login.
 */
export interface FerretPaneLimit {
  readonly ferret: FerretId;
  readonly runtime?: string;
  readonly login?: string;
  readonly notice: string;
  /** Whether it is a spend limit (money), as opposed to a usage window. */
  readonly spend: boolean;
  /** When the login is usable again, epoch milliseconds; absent when the harness gave no time. */
  readonly retryAt?: number;
}

/** What a ferret spent, limits and displayed facts other plugins read: limits, agent control, usage, ingest evidence, pane limits. */
export interface InsightsApi {
  /** The effective `limits.yaml` settings, read fresh on every call; Ferrets serves it (a consumer may still bind it optionally). */
  effectiveLimits?(): Promise<LimitsFile>;
  /**
   * What this ferret may control right now (today's "What agents may control"): `limits.yaml`'s `agentControl` over
   * today's defaults, read fresh on every call so a change applies to the ferret's very next action. A ferret this
   * daemon does not know may control nothing.
   */
  agentControl(ferret: FerretId): Promise<AgentControl>;
  /**
   * What the last "Auto-resume after restart" pass did (today's `machine.lastAutoResume`), for the Machine view's
   * "Last restart" lines: `null` when none has run or it could not be read. Optional, so it is additive: a Ferrets
   * that keeps none reads as no pass.
   */
  lastAutoResume?(): Promise<AutoResumeReport | null>;
  /**
   * The model a ferret is actually running, for display (today's `displayModel`): what the harness last reported, else the
   * model it was configured with, else the wrapper's declared hint, else `default`. A launch option (`FerretSummary.model`)
   * is only what was ASKED for: it goes stale after a switch inside the session. `undefined` for a ferret this daemon does
   * not know. Optional, so it is additive: absent reads as the launch option.
   */
  displayModel?(ferret: FerretId): Promise<string | undefined>;
  /**
   * What the ferret's LAST launch loaded, as names and sizes (`launch-record.json`): instruction sections, MCP servers,
   * skills, instruction files and the brief. `undefined` when it has none (launched before it existed, never started, or a
   * damaged file): no reader may stand in today's settings. Optional, so it is additive.
   */
  launchRecord?(ferret: FerretId): Promise<LaunchRecord | undefined>;
  /**
   * Has the one line left for a running ferret whose rules of Ferretry's were reworded since it read them, or nothing when they are the same or the line was
   * left for these words already. `leave` gets an id of the change and answers whether the line is kept for the ferret's next message.
   */
  tellChangedRules?(ferret: FerretId, leave: (change: string) => Promise<boolean>): Promise<void>;
  /**
   * What the ferret's own documents say that the insights index needs (see {@link FerretIngestEvidence}): the selected
   * model and the send counter. `undefined` for a ferret this daemon does not know or whose documents do not parse.
   * Optional, so it is additive: absent reads as no evidence beyond the summary.
   */
  ingestEvidence?(ferret: FerretId): Promise<FerretIngestEvidence | undefined>;
  /**
   * Which sign-in the ferret spent over time (see {@link FerretLoginTimeline}), from the logins each launch and move
   * recorded in its session document, so a reader can say which login a request ran on. No changes is a ferret that stayed
   * on one login; history written before logins were recorded is an unestablished (`undefined`) login, never a runtime
   * name. `undefined` means PARTIAL — the ferret is unknown or its document cannot be read — and is never read as "never
   * moved". Optional, so it is additive: a Ferrets that keeps none reads as no attribution.
   */
  loginTimeline?(ferret: FerretId): Promise<FerretLoginTimeline | undefined>;
  /**
   * What a ferret spent, turn by turn, read through ITS harness (`Harness.usage`; Ferrets owns which harness a ferret
   * runs, so Usage never reaches one). Token counts only, never transcript text. `undefined` means PARTIAL: the ferret is
   * unknown, its harness is off, or the reader threw. It is never counted as zero; an empty list is a ferret that spent
   * nothing yet.
   */
  turnUsage(ferret: FerretId, since?: Instant): Promise<readonly TurnUsage[] | undefined>;
  /**
   * Additive (usage and Packs read it): the limits live ferrets' panes prove, one row per limited ferret, derived from
   * their state now (see {@link FerretPaneLimit}). A reader that wants them by login aggregates them (Usage owns that).
   */
  paneLimits?(): Promise<readonly FerretPaneLimit[]>;
  /**
   * Additive (Usage reads it): the ids of the ferrets the archive took out of the live list and a purge has not removed
   * (docs/session-archive.md), the one archived last first, from the lineage index IN MEMORY: no disk walk, one sort of the ids.
   * `sinceMs` keeps only those archived at or after that instant (a ferret archived earlier ended earlier still). `undefined` when the index is not known yet (still loading, or it could not be read): that is never an empty archive, so a
   * reader must decide nothing about a session it cannot find in the live list. A Ferrets that keeps none reads as no archive.
   */
  archivedFerrets?(sinceMs?: number): readonly FerretId[] | undefined;
  /**
   * Additive (Usage reads it): the restarts that wait for their ferret's next idle moment, from the queue held in memory (the
   * first call loads `restarts.json` once). Unlike `GET /v1/restarts` it asks no ferret whether it is outdated, so it is cheap to
   * poll. It does NOT check who asks: no route may hand it to a ferret, which may not read other ferrets' names.
   */
  waitingRestarts?(): Promise<readonly RestartQueueEntry[]>;
  /**
   * Additive (Usage reads it): of these ferrets, the ones whose folder is REALLY gone — a purge that finished, or an id this
   * machine holds no record of at all. A ferret the index knows and has not purged is not in the answer, whatever its record says
   * (a record that could not be loaded at boot is still a folder on disk). `undefined` is "no answer" (the index is not read yet):
   * a reader keeps what it holds. Only ids a reader is about to forget are asked, so the read is bounded by that list.
   */
  foldersGone?(ferrets: readonly FerretId[]): Promise<readonly FerretId[] | undefined>;
}
