/**
 * Terminals' port (§2.3): the terminals a ferret holds, by id and title, for the screens and plugins that list them,
 * and two read-only looks at the pane a ferret itself runs in (the Warden's liveness sample, and the browsers left
 * under it). Pane text leaves only through an act (`kernel.act`): the viewer stream, a tool's read, or the liveness
 * sample's screen, each masked inside one `Redaction.read`.
 */
import { defineEvent, definePort, type FerretId } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import { z } from 'zod';
import type { CallMeterApi } from './call-meter.ts';
import type { FerretMemoryView } from './ferret-memory.ts';
import { type TerminalHoldersView, TerminalIdSchema, type TerminalView } from './wire.ts';

/**
 * One look at the pane a ferret runs in, as the Warden's liveness monitor folds it (today's
 * `InlineObserverHost.liveness`, less the transcript: a ferret's transcript is Conversation's, so its digest is the
 * reader's to take). Read only: nothing is typed, resized or signalled. Each field is total: one that could not be
 * read this time is absent, and is no evidence either way.
 */
export interface LivenessSample {
  /** A digest of the visible screen (masked), so a reader learns that it changed and nothing more. */
  readonly paneHash?: string;
  /**
   * The visible screen, masked inside one `Redaction.read` (every value the Vault knows replaced), carried so the
   * reader can take the harness's work counters from it. A reader keeps only what it derives, never the text.
   */
  readonly pane?: string;
  /** A tool command runs under the pane, or the harness's footer reports a background terminal. */
  readonly subprocessAlive?: boolean;
  /** Which tool command is the youngest running one (`pid:<n>`): a different one starts a new episode. */
  readonly subprocessKey?: string;
  /** A top-level browser the agent launched (not a helper's) still runs under the pane. */
  readonly leftoverBrowser?: boolean;
  /**
   * Processor time (user + system) of that tool command and everything under it, in milliseconds, summed over the same tree the look
   * already read. Absent when any row of the tree could not report it (a host that cannot read it): then it is no evidence either way.
   */
  readonly treeCpuMs?: number;
  /** The PROGRAM name of that tool command (`bun`, `cargo`), never its command line: a secret can stand in an argument. */
  readonly subprocessName?: string;
}

/**
 * One browser under a ferret's pane, by its process identity: the pid AND the start the attach proof already tells
 * one incarnation of a pid from a later one by (`ProcessIncarnation`'s start value: Linux `/proc/<pid>/stat` start
 * ticks, macOS epoch seconds). A pid alone is not proof: it can be reused once the browser exits.
 */
export interface PaneBrowser {
  readonly pid: number;
  readonly start: number;
}

/**
 * The browsers left under a ferret's pane, read at the moment of asking (today's `classifyPaneProcesses` over a fresh
 * walk of the pane's process tree). `observed` lists only top-level browsers the agent launched — never the harness,
 * a helper's browser, or anything outside that pane's tree; `unobservable` says why the tree could not be read.
 */
export type PaneBrowsers =
  | {
      readonly kind: 'observed';
      /** A tool command runs under the pane now: it may be using a browser, so none is a leftover. */
      readonly toolCommandRunning: boolean;
      readonly browsers: readonly PaneBrowser[];
    }
  | { readonly kind: 'unobservable'; readonly reason: string };

/**
 * Whether one browser is STILL what `paneBrowsers` found, re-proved by a fresh walk (nothing cached): the same pid
 * with the same start, still a top-level browser in that ferret's proved pane tree, and no tool command running.
 * Otherwise why not: `gone` (no such process now), `tool-running` (a tool command runs under the pane), or
 * `not-proved` (anything else — another process now holds the pid, it is no longer under that pane, or the pane
 * could not be proved).
 */
export type PaneBrowserStill =
  | { readonly still: true }
  | { readonly still: false; readonly why: 'gone' | 'tool-running' | 'not-proved' };

/** A background job of a ferret that runs now, by its name: its command is never in it. */
export interface NamedJob {
  readonly id: string;
  readonly name: string;
  /** When it started, as an instant. */
  readonly startedAt: string;
}

/**
 * Whether a person has a ferret's OWN pane open right now (the Warden's "held" read for an interactive ferret): the app's
 * Console, which polls the pane's live snapshot while it is on screen, or any non-control `tmux attach` client on the
 * ferret's session. `watchers` counts them. The daemon's own control-mode clients are never counted. `unreadable` is NOT
 * "nobody": the caller must treat it as a screen somebody may hold.
 */
export type PaneWatchers =
  | { readonly kind: 'read'; readonly watchers: number }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** A terminal of a ferret's that stands on another computer: what its pane here runs is one verb of Ferretry's own `fy`. */
export interface BridgeRequest {
  /** The words after `fy`. */
  readonly words: readonly string[];
  /** That computer, as this daemon knows it. The title always ends with it, whatever a later rename says. */
  readonly on: string;
  /** The name the ferret's tools know it by. */
  readonly name: string;
}

export interface TerminalsApi {
  /** The terminals one ferret holds. */
  of(ferret: FerretId): Promise<readonly TerminalView[]>;
  /** The jobs (`fy job`) a ferret has running now, the newest first. Rejects when the keeper cannot be asked: no answer is never "none". Additive. */
  runningJobs?(ferret: FerretId): Promise<readonly NamedJob[]>;
  /** Who holds terminals across the machine, against its limit. */
  holders(): Promise<TerminalHoldersView>;
  /**
   * One liveness look at the pane the ferret runs in. Total: it never throws, and never touches the pane.
   * `screenOnly` takes the screen alone (its digest, the masked text for the work counters and the background-terminal footer):
   * no process tree is walked, so the sample says nothing of any command (the fields are absent, which is no evidence either way).
   */
  liveness(ferret: FerretId, options?: { readonly screenOnly?: boolean }): Promise<LivenessSample>;
  /** The top-level browsers under the pane the ferret runs in, read afresh. Read only: closing them is Browsers'. */
  paneBrowsers(ferret: FerretId): Promise<PaneBrowsers>;
  /**
   * Re-prove one browser `paneBrowsers` listed, immediately before it is signalled (see {@link PaneBrowserStill}).
   * Read only. Browsers signals a pid only on `{ still: true }`.
   */
  paneBrowserStill(ferret: FerretId, browser: PaneBrowser): Promise<PaneBrowserStill>;
  /** Who has the ferret's own pane open (see {@link PaneWatchers}). Read only, total: it never throws. */
  paneWatchers(ferret: FerretId): Promise<PaneWatchers>;
  /** The CPU and memory of a ferret's calls (docs/call-meter.md). Absent: nothing is measured. */
  readonly callMeter?: CallMeterApi;
  /**
   * What the ferret-limits watcher kept at its last look (every 30 seconds): each running ferret's memory, its cap, whether it is slowed,
   * and who was stopped for memory. Hands out what is already held and reads nothing. It does NOT check who asks: the route that
   * serves it must (a ferret may not read other ferrets' names). Absent on a host with no limits at all.
   */
  ferretMemory?(): Promise<FerretMemoryView>;
  /**
   * Opens a terminal that is a ferret's in every way (its tools, the tab, the limits, its end) but runs no shell of this computer. The ONE road to such
   * a pane: no route and no tool takes a program. The error is one sentence for the ferret.
   */
  bridge?(ferret: FerretId, request: BridgeRequest): Promise<Result<TerminalView, string>>;
}

export const TerminalsPort = definePort<TerminalsApi>('terminals');

/** A terminal opened or closed, or a person took one over or handed it back. Read the port for the truth. */
export const TerminalChanged = defineEvent(
  'terminals.changed',
  z.strictObject({
    ferret: z.string().min(1),
    terminal: TerminalIdSchema,
    change: z.enum(['opened', 'closed', 'taken-over', 'handed-back', 'handed-over', 'asked']),
  }),
);

/** Where the voice host may start: in a slice that is ready for it, or as any child, and why. */
export type VoicePlace =
  | {
      readonly kind: 'slice';
      /** The unit for `SpawnOptions.slice`. */
      readonly slice: string;
      readonly memoryMaxBytes: number;
      readonly cpus: number;
    }
  | { readonly kind: 'open'; readonly because: string };

/** How much voice may still take on this computer. */
export interface VoiceRoom {
  /** Memory a model may still take now. What only keeps files at hand counts as free. */
  readonly bytes: number;
  /** What voice itself holds now; absent where it cannot be told. What a loaded model was promised and does not hold yet is still to come. */
  readonly held?: number;
  readonly cores: number;
  /** The kernel holds these numbers. Without: no fence on this computer, only this daemon looks. */
  readonly hard: boolean;
  /** Voice must end now: the ferrets and voice stand at their soft edge, or voice (without a fence) above its own cap. */
  readonly over?: 'ferrets' | 'voice';
}

/**
 * Terminals' PLACEMENT port: where a child of a ferret may run. Terminals owns the ferret limits (docs/ferret-limits.md), so it
 * alone knows how a command is put in the ferret's own memory-capped slice (Linux: `systemd-run --user --scope` in
 * `<product>_fleet-<ferret>.slice`, behind `ionice`) or run at a lowered CPU and disk priority (macOS: `taskpolicy`, `nice`).
 * A plugin that starts its own children for a ferret (the ACP runner) asks here instead of building a second wrapper.
 */
export interface PlacementApi {
  /**
   * Makes the voice host's slice ready (docs/ferret-limits.md § Voice): below the ferrets' one, with a hard memory edge and a processor
   * cap. Asked before EACH start of the host. An error is a one-sentence refusal, only when the owner wrote `enabled: true` and this
   * computer cannot honour it: the host must then not start.
   */
  voice(): Promise<Result<VoicePlace, string>>;
  /** The room voice has now. Never throws: what cannot be read holds nothing back. `hostPid`: the running voice host. */
  voiceRoom(hostPid?: number): Promise<VoiceRoom>;
  /**
   * The argv `command` must exec to run inside `ferret`'s allowance: the same command wrapped, or unchanged when limits are off,
   * not enforceable on this host (said in the daemon log) or the ferret is exempt (the Warden). The wrapper execs in place, so the
   * child keeps the pid and the process group the caller gave it. An error is a ONE-sentence refusal, only when the owner wrote
   * `enabled: true` and the host cannot honour it: the child must then not be started at all.
   */
  place(ferret: FerretId, command: readonly string[]): Promise<Result<readonly string[], string>>;
  /**
   * The agent of `ferret` runs as process `pid`: kept with its start mark, and with the group its placed `command` names, for
   * {@link end}. Without a command (an agent a new daemon joined again) the group kept at the launch stays. Never fails a start.
   */
  began(ferret: FerretId, agent: { readonly pid: number; readonly command?: readonly string[] }): Promise<void>;
  /**
   * The end of a ferret whose agent is not in a terminal window of its own. `endAgent` ends the agent; around it everything the agent
   * started is named and then ended, by the one rule and the guards of a ferret in a window (docs/ferret-limits.md): what stands below
   * the agent or in the ferret's own group, never another ferret, this daemon or a browser of the person's. Rejects, saying which
   * process still runs, or that nothing could be read (`endAgent` is then not called): the ferret must not be called stopped.
   */
  end(ferret: FerretId, endAgent: () => Promise<void>): Promise<void>;
}

export const PlacementPort = definePort<PlacementApi>('placement');
