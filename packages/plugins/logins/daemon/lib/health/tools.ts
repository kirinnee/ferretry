/**
 * The refresher's SECOND group (W1-20 part B, Registry REG-W4c): the installed tools, walked once a pass (every minute) after the
 * agent logins. Design: https://ferretry-secrets.pages.dev/refresher/ "Tools tell it how".
 *
 * ## What it does, per installed tool
 * 1. {@link toolSkip}: a sign-in that is not `ok`, a self-maintaining tool and a tool that never expires are walked past.
 * 2. A tool whose Registry entry has a time-left command runs it THROUGH THE REGISTRY'S SHARED RUNNER (`ToolsApi.runCommand`, REG-W4b:
 *    argv only, no shell, one install's secrets in that child's environment, masked output, never a ferret, `quiet`). The answer is
 *    read strictly ({@link parseSecondsLeft}); a refusal, a failure, a timeout or any other output is "unknown", never "fine".
 *    A tool with no command but an `every` rule is estimated from its last sign-in.
 * 3. When it is due ({@link toolDueAt}: 80 % of the life or 10 minutes before the end) the tool is marked `needs_you`.
 *
 * ## Why every due tool is `needs_you` today (declared GAP)
 * A quiet renewal would need a non-interactive renew command in the Registry entry. The entry has none: a tool signs in by `oauth`
 * or by a `token` the person pastes, and both are a person's step. Nothing is faked: the mark says so, and asking ahead (W1-21)
 * is what acts on it. The day the Registry adds a renew command, only {@link ToolRenewals} `#due` changes.
 *
 * ## Safe to run
 * One run per installed tool per minute at most, and one at a time ({@link TIME_LEFT_MIN_GAP_MS}, single flight); each run has
 * {@link TIME_LEFT_RUN_MS}; a pass stops at {@link TOOLS_BUDGET_MS} and goes on from where it stopped. Nothing the command printed
 * and no secret is ever logged or kept: only a number of seconds, an instant and a closed word. A tool with no entry is not touched.
 */
import type { Clock } from '@ferretry/kernel/contract';
import type { ToolCommand, ToolCommandResult, ToolListAnswer } from '@ferretry/plugin-tools/contract';
import { milliseconds } from '@ferretry/std';
import { SingleFlight } from '../credentials/token-refresh.ts';
import type { AskItem } from './ask-ahead-plan.ts';
import type { RenewalGroup } from './health.ts';
import { parseSecondsLeft, toolDueAt, expiresAtOf, type ToolFacts, toolSkip, type ToolSkip } from './tool-renewal.ts';

/** A tool's time-left command runs at most this often (one a minute), whatever else asks. */
export const TIME_LEFT_MIN_GAP_MS = 60 * 1_000;
/** One whole time-left reading, including package IO, Vault, the child and masking. */
export const TIME_LEFT_RUN_MS = 20 * 1_000;
/** One pass's time for this group; what is left goes to the next pass. */
export const TOOLS_BUDGET_MS = 40_000;
/** Listing the installs is given this long; no list in time is a pass that read nothing. */
const LIST_DEADLINE_MS = 5_000;

/**
 * What one tool's walk came to, as one closed word:
 * `skipped` (see {@link ToolSkip}), `ok` (not due yet), `needs_you` (due, and the renewal is a person's step), `unknown` (its time left
 * could not be read or estimated: NEVER read as fine).
 */
export type ToolRenewalState = 'skipped' | 'ok' | 'needs_you' | 'unknown';

export interface ToolRenewalStatus {
  readonly key: string;
  readonly label: string;
  readonly state: ToolRenewalState;
  readonly skip?: ToolSkip;
  /** When the sign-in ends (epoch ms), when it could be told. */
  readonly expiresAt?: number;
  /** When a renewal is due (epoch ms), when it could be told. */
  readonly dueAt?: number;
  /** When this tool was last looked at (epoch ms). */
  readonly checkedAt: number;
}

/** The two members of the Tools port this group uses: the list of installs, and the Registry's shared runner (REG-W4b). */
export interface ToolsRunner {
  list(): Promise<ToolListAnswer>;
  runCommand(command: ToolCommand): Promise<ToolCommandResult>;
}

export interface ToolRenewalPorts {
  /** Lists and runs through the Tools plugin; `undefined` while it is not there (a machine without Tools has nothing to renew). */
  readonly tools: () => ToolsRunner | undefined;
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  /** Names only: a tool's label, never the command's output. */
  warn(message: string, fields?: Record<string, string | number>): void;
}

/** What one reading of a tool's time left remembers: the absolute end, so it stays true between runs. */
interface Reading {
  readonly at: number;
  /** A kept reading belongs only to the revision, rule and command that produced it. */
  readonly source: string;
  /** Seconds left at `at`; `undefined` when the run said nothing readable. */
  readonly secondsLeft: number | undefined;
}

const factsOf = (answer: ToolListAnswer): readonly ToolFacts[] =>
  answer.installs.map(
    row =>
      ({
        key: `${row.project.id}/${row.tool}/${row.install}`,
        label: row.label,
        project: row.project.id,
        tool: row.tool,
        install: row.install,
        signIn: row.signIn,
        ...(row.signedInAt === undefined ? {} : { signedInAt: Date.parse(row.signedInAt) }),
        expiry: row.expiry,
        selfMaintaining: row.selfMaintaining,
        ...(row.packageRevision === undefined ? {} : { packageRevision: row.packageRevision }),
        ...(row.timeLeft === undefined ? {} : { timeLeft: row.timeLeft.command }),
      }) satisfies ToolFacts,
  );

export class ToolRenewals implements RenewalGroup {
  readonly id = 'tools' as const;
  readonly #flight = new SingleFlight<Reading>();
  readonly #readings = new Map<string, Reading>();
  readonly #statuses = new Map<string, ToolRenewalStatus>();
  #cursor = 0;

  constructor(private readonly ports: ToolRenewalPorts) {}

  /** Every tool the last pass looked at, in order: the surfaces and the asking-ahead piece read this. */
  snapshot(): readonly ToolRenewalStatus[] {
    return [...this.#statuses.values()];
  }

  /**
   * The tools whose renewal is a person's step and whose end is known, for asking ahead (W1-21): every tool the last pass found `ok`
   * or `needs_you` (an unknown one has no end to ask about, a skipped one nothing to renew). A cache read.
   */
  askItems(): readonly AskItem[] {
    return this.snapshot().flatMap(status =>
      (status.state === 'ok' || status.state === 'needs_you') && status.expiresAt !== undefined
        ? [{ group: 'tool' as const, key: `tool:${status.key}`, label: status.label, expiresAt: status.expiresAt }]
        : [],
    );
  }

  async pass(signal: AbortSignal): Promise<void> {
    const tools = this.ports.tools();
    if (tools === undefined) return;
    const started = this.ports.clock.nowMs();
    const listed = await this.#within(() => tools.list(), LIST_DEADLINE_MS);
    if (listed === undefined) {
      this.ports.warn('the tools list did not answer in time; no tool was checked this pass');
      return;
    }
    const all = factsOf(listed).toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    // A tool that is gone from the list is forgotten, so a new install of the same name starts clean.
    const present = new Set(all.map(facts => facts.key));
    for (const key of [...this.#statuses.keys()]) {
      if (present.has(key)) continue;
      this.#statuses.delete(key);
      this.#readings.delete(key);
    }
    if (all.length === 0) return;
    const first = this.#cursor % all.length;
    for (let offset = 0; offset < all.length; offset += 1) {
      if (signal.aborted || this.ports.clock.nowMs() - started >= TOOLS_BUDGET_MS) break;
      const facts = all[(first + offset) % all.length] as ToolFacts;
      this.#cursor = first + offset + 1;
      await this.#walk(tools, facts, started + TOOLS_BUDGET_MS).catch(() => {
        // A tool whose walk threw is "unknown": never fine, never fatal to the next tool.
        this.ports.warn('a tool could not be checked; the next pass tries again', { tool: facts.label });
        this.#set(facts, { state: 'unknown' });
      });
    }
  }

  async #walk(tools: ToolsRunner, facts: ToolFacts, deadline: number): Promise<void> {
    const skip = toolSkip(facts);
    if (skip !== undefined) {
      this.#readings.delete(facts.key);
      this.#set(facts, { state: 'skipped', skip });
      return;
    }
    const now = this.ports.clock.nowMs();
    let secondsLeft: number | undefined;
    let readAt = now;
    if (facts.timeLeft !== undefined) {
      const reading = await this.#reading(tools, facts, facts.timeLeft, deadline);
      secondsLeft = reading.secondsLeft;
      readAt = reading.at;
      if (secondsLeft === undefined) {
        this.#set(facts, { state: 'unknown' });
        return;
      }
    }
    const expiresAt = expiresAtOf(facts, secondsLeft, readAt);
    if (expiresAt === undefined) {
      this.#set(facts, { state: 'unknown' });
      return;
    }
    const dueAt = toolDueAt(facts, expiresAt);
    this.#set(facts, { state: this.#due(this.ports.clock.nowMs(), dueAt), expiresAt, dueAt });
  }

  /** Due, and the renewal is a person's step (the Registry entry names no renew command): see the declared GAP above. */
  #due(now: number, dueAt: number): ToolRenewalState {
    return now >= dueAt ? 'needs_you' : 'ok';
  }

  /**
   * The tool's time left: a kept reading while the last run is younger than {@link TIME_LEFT_MIN_GAP_MS}, else ONE run (a run
   * already going is joined, never doubled). A failed run is kept too, so a broken command is not retried inside the minute.
   */
  async #reading(tools: ToolsRunner, facts: ToolFacts, argv: readonly string[], deadline: number): Promise<Reading> {
    const source = JSON.stringify([facts.packageRevision, facts.expiry, facts.selfMaintaining, argv]);
    const kept = this.#readings.get(facts.key);
    const at = this.ports.clock.nowMs();
    if (kept !== undefined && kept.source === source && at - kept.at < TIME_LEFT_MIN_GAP_MS) return kept;
    const timeoutMs = Math.min(TIME_LEFT_RUN_MS, deadline - at);
    // The deadline wraps the WHOLE call. SingleFlight owns the underlying promise until it settles, even after this
    // waiter times out: a stalled Vault or mask frees the worker lane without starting duplicate work for this install.
    const found = await this.#within(
      () =>
        this.#flight.run(facts.key, async () => {
          // The runner is the Registry's own (REG-W4b): argv only, this install's secrets in that child alone, masked output. `quiet`:
          // a background run, and no ferret is named.
          const ran = await tools
            .runCommand({
              project: facts.project,
              tool: facts.tool,
              install: facts.install,
              argv,
              timeoutMs,
              quiet: true,
              renewal: {
                deadlineMs: at + timeoutMs,
                ...(facts.packageRevision === undefined ? {} : { packageRevision: facts.packageRevision }),
                expiry: facts.expiry,
                selfMaintaining: facts.selfMaintaining,
              },
            })
            .catch((): ToolCommandResult => ({ ran: false, refused: 'the run could not be made' }));
          const secondsLeft =
            this.ports.clock.nowMs() < at + timeoutMs && ran.ran && ran.exitCode === 0 && !ran.truncated
              ? parseSecondsLeft(ran.stdout)
              : undefined;
          return { at, source, secondsLeft };
        }),
      timeoutMs,
    );
    // Nothing inside the underlying promise publishes a result. A late answer or one for a previous revision stays unknown.
    const reading = found?.source === source ? found : { at, source, secondsLeft: undefined };
    this.#readings.set(facts.key, reading);
    // Said when a readable tool turns unreadable (or is first seen so), not once a minute.
    if (reading.secondsLeft === undefined && (kept === undefined || kept.secondsLeft !== undefined))
      this.ports.warn('a tool’s time left could not be read; it counts as unknown', { tool: facts.label });
    return reading;
  }

  #set(facts: ToolFacts, found: Pick<ToolRenewalStatus, 'state' | 'skip' | 'expiresAt' | 'dueAt'>): void {
    this.#statuses.set(facts.key, {
      key: facts.key,
      label: facts.label,
      checkedAt: this.ports.clock.nowMs(),
      ...found,
    });
  }

  /** Runs `work` against a deadline; `undefined` on a timeout or a throw (a late answer is ignored). */
  async #within<T>(work: () => Promise<T>, deadlineMs: number): Promise<T | undefined> {
    const running = work().catch(() => undefined);
    let cancel: () => void = () => undefined;
    const timeout = new Promise<undefined>(resolve => {
      cancel = this.ports.clock.after(milliseconds(deadlineMs), () => resolve(undefined));
    });
    try {
      return await Promise.race([running, timeout]);
    } finally {
      cancel();
    }
  }
}
