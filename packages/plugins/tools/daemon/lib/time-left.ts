import type { JobSpec } from '@ferretry/kernel/contract';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
import {
  credentialTimeOf,
  installLabel,
  parseSecondsLeft,
  readingOf,
  type ScriptReading,
  TIME_LEFT_CONCURRENCY,
  TIME_LEFT_EVERY_MS,
  TIME_LEFT_PASS_MS,
  TIME_LEFT_TIMEOUT_MS,
  type TimeLeft,
  timeLeftOf,
  type ToolCommand,
  type ToolCommandResult,
  type ToolCredentialTime,
  type ToolInstall,
  type ToolPackage,
} from '../../contract/index.ts';
import type { InstallFiles, PackageFiles } from './ports.ts';
import type { ExpectedToolInstall } from './run-command.ts';

export interface TimeLeftDeps {
  readonly installs: Pick<InstallFiles, 'all'>;
  readonly packages: Pick<PackageFiles, 'read'>;
  /**
   * THE one way a tool starts with an install's secrets (`runToolCommand`); this runner only ever asks it, in `quiet` mode, and names
   * the package it chose the command from: the run refuses when that is no longer the install's package.
   */
  readonly run: (
    command: ToolCommand,
    expectedPackage?: ToolPackage,
    expectedInstall?: ExpectedToolInstall,
  ) => Promise<ToolCommandResult>;
  /** The kernel's clock. */
  readonly nowMs: () => number;
  /** The daemon's log: names only. */
  readonly log: (line: string) => void;
}

/** `<project id>/<tool>/<install>`: the id the sign-in list gives an install. */
const installId = (project: string, tool: string, install: string): string => `${project}/${tool}/${install}`;

/**
 * A reading belongs to one install as it was added, with the package revision and time-left command it was read by and the
 * pointers it holds: removed and added again, or replaced under the same name, an install starts with none. Pointers are names, never values.
 */
const identityOf = (id: string, record: ToolInstall, revision: string | undefined, pkg: ToolPackage): string =>
  JSON.stringify([id, record.addedAt, revision ?? null, pkg.timeLeft ?? null, record.secrets]);
const readingKey = (entry: WatchedInstall): string => identityOf(entry.id, entry.record, entry.revision, entry.pkg);

/** What one run of a script came to: seconds, a check that could not be read, or a run held off for a moment (nothing to record). */
type Outcome =
  | { readonly kind: 'seconds'; readonly seconds: number }
  | { readonly kind: 'failed' }
  | { readonly kind: 'later' };

/** One install, as the watch and the sign-in list both walk them. */
export interface WatchedInstall {
  readonly id: string;
  readonly project: string;
  readonly tool: string;
  readonly install: string;
  readonly label: string;
  readonly record: ToolInstall;
  /** The revision of the stored package the project's install file selects. */
  readonly revision: string | undefined;
  readonly pkg: ToolPackage;
}

/**
 * The time-left runner (REG-W4c). Every minute (the kernel's job, on the kernel's clock) each install whose package declares a
 * time-left script runs it through the shared run path: with that install's secrets only, a short timeout, `quiet`. What it
 * prints must be a plain count of seconds; anything else (a token, a sentence, a crash, a refusal) is recorded as "could not read
 * time left" and the text is dropped on the spot: it is never logged, stored or published. A failed check keeps the last good
 * reading for its remaining time. A run held off for a moment (still building, an install that changed under it) records nothing.
 * Scripts are read a few at a time and a pass starts none past its budget, so a slow one never delays the next pass. An install with
 * no script is counted from its sign-in date and the package's expiry rule, on demand, with nothing run.
 */
export class TimeLeftWatch {
  readonly #readings = new Map<string, ScriptReading>();
  /** When each install was last started, so a pass cut short by its budget reads the ones it skipped first. */
  readonly #attempted = new Map<string, number>();

  constructor(private readonly deps: TimeLeftDeps) {}

  /** Every install of every project, with its package: the stored package a project's install file selects. */
  async installs(): Promise<readonly WatchedInstall[]> {
    const found: WatchedInstall[] = [];
    for (const [project, file] of [...this.deps.installs.all()].toSorted(([a], [b]) => a.localeCompare(b)))
      for (const [tool, live] of Object.entries(file.tools).toSorted(([a], [b]) => a.localeCompare(b))) {
        const entry = structuredClone(live);
        const pkg = (await this.deps.packages.read(tool, entry.packageRevision))?.package;
        if (pkg === undefined) continue;
        for (const [install, record] of Object.entries(entry.installs).toSorted(([a], [b]) => a.localeCompare(b)))
          found.push({
            id: installId(project, tool, install),
            project,
            tool,
            install,
            label: installLabel(tool, install),
            record: structuredClone(record),
            revision: entry.packageRevision,
            pkg,
          });
      }
    return found;
  }

  /**
   * Reads the script of every install that has one, {@link TIME_LEFT_CONCURRENCY} at a time, and starts none after
   * {@link TIME_LEFT_PASS_MS} or once `signal` aborts (the daemon is stopping).
   */
  async check(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) return;
    const began = this.deps.nowMs();
    const all = await this.installs();
    const alive = new Set(all.map(readingKey));
    for (const key of this.#readings.keys()) if (!alive.has(key)) this.#readings.delete(key);
    for (const key of this.#attempted.keys()) if (!alive.has(key)) this.#attempted.delete(key);
    const due: WatchedInstall[] = [];
    for (const entry of all) {
      // A sign-in that waits cannot run its tool (the shared path refuses it), so there is nothing to read yet.
      if (entry.pkg.timeLeft === undefined || entry.record.signIn === 'needed') {
        this.#readings.delete(readingKey(entry));
        continue;
      }
      due.push(entry);
    }
    due.sort((a, b) => (this.#attempted.get(readingKey(a)) ?? 0) - (this.#attempted.get(readingKey(b)) ?? 0));
    let next = 0;
    const worker = async (): Promise<void> => {
      while (signal?.aborted !== true && this.deps.nowMs() - began < TIME_LEFT_PASS_MS) {
        const entry = due[next++];
        if (entry === undefined) return;
        await this.#read(entry, signal);
      }
    };
    await Promise.all(Array.from({ length: Math.min(TIME_LEFT_CONCURRENCY, due.length) }, worker));
  }

  async #read(entry: WatchedInstall, signal: AbortSignal | undefined): Promise<void> {
    const key = readingKey(entry);
    this.#attempted.set(key, this.deps.nowMs());
    const outcome = await this.#seconds(entry, signal);
    // A stopping daemon, a run held off, or an install replaced while it ran (what the script said is another install's now): nothing to record.
    if (outcome.kind === 'later' || signal?.aborted === true || !(await this.#unchanged(entry, key))) return;
    const before = this.#readings.get(key);
    // The count is taken when the script has answered: what it measured is that moment's.
    const now = this.deps.nowMs();
    const kept = before?.kind === 'left' ? before.endsAt : before?.endsAt;
    const reading: ScriptReading =
      outcome.kind === 'seconds'
        ? readingOf(outcome.seconds, now)
        : { kind: 'unreadable', at: instantFromEpochMs(now), ...(kept === undefined ? {} : { endsAt: kept }) };
    this.#readings.set(key, reading);
    // Said once per change, not once a minute.
    const was = before?.kind === 'unreadable';
    if (reading.kind === 'unreadable' && !was) this.deps.log(`Tools: could not read time left of ${entry.label}`);
    if (reading.kind === 'left' && was) this.deps.log(`Tools: can read time left of ${entry.label} again`);
  }

  /** Whether the install is still the one `key` names: the same install file, the same package. */
  async #unchanged(entry: WatchedInstall, key: string): Promise<boolean> {
    const stored = this.deps.installs.all().get(entry.project)?.tools[entry.tool];
    const record = stored?.installs[entry.install];
    if (stored === undefined || record === undefined) return false;
    const pkg = (await this.deps.packages.read(entry.tool, stored.packageRevision))?.package;
    return pkg !== undefined && identityOf(entry.id, record, stored.packageRevision, pkg) === key;
  }

  async #seconds(entry: WatchedInstall, signal: AbortSignal | undefined): Promise<Outcome> {
    const command = entry.pkg.timeLeft?.command;
    if (command === undefined) return { kind: 'failed' };
    let result: ToolCommandResult;
    try {
      result = await this.deps.run(
        {
          project: entry.project,
          tool: entry.tool,
          install: entry.install,
          argv: command,
          timeoutMs: TIME_LEFT_TIMEOUT_MS,
          quiet: true,
          ...(signal === undefined ? {} : { signal }),
        },
        entry.pkg,
        { install: entry.install, record: entry.record, revision: entry.revision },
      );
    } catch {
      return { kind: 'failed' };
    }
    // A run held off for a moment (still building at boot, the install changed under it) is not a failure: the last reading stands.
    if (!result.ran && result.transient === true) return { kind: 'later' };
    // A refusal is a sentence, a crash a nonzero exit, a timeout a `null` one: none of them is a reading.
    if (!result.ran || result.exitCode !== 0) return { kind: 'failed' };
    const seconds = parseSecondsLeft(result.stdout);
    return seconds === undefined ? { kind: 'failed' } : { kind: 'seconds', seconds };
  }

  /** One install's time left now. */
  timeLeft(entry: WatchedInstall): TimeLeft {
    return timeLeftOf(
      {
        expiry: entry.pkg.expiry,
        script: entry.pkg.timeLeft !== undefined,
        selfMaintaining: entry.pkg.selfMaintaining,
        hasSignIn: entry.pkg.setup.kind !== 'none',
        signIn: entry.record.signIn,
        signedInAt: entry.record.signedInAt,
        reading: this.#readings.get(readingKey(entry)),
      },
      this.deps.nowMs(),
    );
  }

  /** What the evening list reads: one entry per install with a time to name. */
  async credentialTimes(): Promise<readonly ToolCredentialTime[]> {
    const times: ToolCredentialTime[] = [];
    for (const entry of await this.installs()) {
      if (
        entry.pkg.timeLeft !== undefined &&
        entry.record.signIn !== 'needed' &&
        !this.#readings.has(readingKey(entry))
      ) {
        times.push({ id: entry.id, name: entry.label, renewable: false, pending: true });
        continue;
      }
      const time = credentialTimeOf(entry.id, entry.label, entry.pkg.selfMaintaining, this.timeLeft(entry));
      if (time !== undefined) times.push(time);
    }
    return times;
  }
}

/** The kernel job that reads every install's time left once a minute (the kernel's scheduler and clock; no timer of this plugin's own). */
export const timeLeftJob = (watch: Pick<TimeLeftWatch, 'check'>): JobSpec => ({
  id: 'time-left',
  schedule: { every: milliseconds(TIME_LEFT_EVERY_MS) },
  run: async signal => await watch.check(signal),
});
