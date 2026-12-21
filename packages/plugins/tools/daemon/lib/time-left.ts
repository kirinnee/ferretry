import type { JobSpec } from '@ferretry/kernel/contract';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
import {
  credentialTimeOf,
  installLabel,
  parseSecondsLeft,
  readingOf,
  type ScriptReading,
  TIME_LEFT_EVERY_MS,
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

export interface TimeLeftDeps {
  readonly installs: Pick<InstallFiles, 'all'>;
  readonly packages: Pick<PackageFiles, 'read'>;
  /** THE one way a tool starts with an install's secrets (`runToolCommand`); this runner only ever asks it, in `quiet` mode. */
  readonly run: (command: ToolCommand) => Promise<ToolCommandResult>;
  /** The kernel's clock. */
  readonly nowMs: () => number;
  /** The daemon's log: names only. */
  readonly log: (line: string) => void;
}

/** `<project id>/<tool>/<install>`: the id the sign-in list gives an install. */
export const installId = (project: string, tool: string, install: string): string => `${project}/${tool}/${install}`;

/** A reading belongs to one install as it was added: removed and added again, an install starts with none. */
const readingKey = (entry: WatchedInstall): string => `${entry.id}@${entry.record.addedAt}`;

/** One install, as the watch and the sign-in list both walk them. */
export interface WatchedInstall {
  readonly id: string;
  readonly project: string;
  readonly tool: string;
  readonly install: string;
  readonly label: string;
  readonly record: ToolInstall;
  readonly pkg: ToolPackage;
}

/**
 * The time-left runner (REG-W4c). Every minute (the kernel's job, on the kernel's clock) each install whose package declares a
 * time-left script runs it through the shared run path: with that install's secrets only, a short timeout, `quiet`. What it
 * prints must be a plain count of seconds; anything else (a token, a sentence, a crash, a refusal) is recorded as "could not read
 * time left" and the text is dropped on the spot: it is never logged, stored or published. An install with no script is counted from
 * its sign-in date and the package's expiry rule, on demand, with nothing run.
 */
export class TimeLeftWatch {
  readonly #readings = new Map<string, ScriptReading>();

  constructor(private readonly deps: TimeLeftDeps) {}

  /** Every install of every project, with its package: the stored package a project's install file selects. */
  async installs(): Promise<readonly WatchedInstall[]> {
    const found: WatchedInstall[] = [];
    for (const [project, file] of [...this.deps.installs.all()].toSorted(([a], [b]) => a.localeCompare(b)))
      for (const [tool, entry] of Object.entries(file.tools).toSorted(([a], [b]) => a.localeCompare(b))) {
        const pkg = (await this.deps.packages.read(tool, entry.packageRevision))?.package;
        if (pkg === undefined) continue;
        for (const [install, record] of Object.entries(entry.installs).toSorted(([a], [b]) => a.localeCompare(b)))
          found.push({
            id: installId(project, tool, install),
            project,
            tool,
            install,
            label: installLabel(tool, install),
            record,
            pkg,
          });
      }
    return found;
  }

  /** Reads the script of every install that has one. One at a time: each is a short child, and a machine has a handful of installs. */
  async check(): Promise<void> {
    const all = await this.installs();
    const alive = new Set(all.map(readingKey));
    for (const id of this.#readings.keys()) if (!alive.has(id)) this.#readings.delete(id);
    for (const entry of all) {
      const { timeLeft } = entry.pkg;
      // A sign-in that waits cannot run its tool (the shared path refuses it), so there is nothing to read yet.
      if (timeLeft === undefined || entry.record.signIn === 'needed') {
        this.#readings.delete(readingKey(entry));
        continue;
      }
      const before = this.#readings.get(readingKey(entry));
      const now = this.deps.nowMs();
      const seconds = await this.#seconds(entry, timeLeft.command);
      const reading: ScriptReading =
        seconds === undefined ? { kind: 'unreadable', at: instantFromEpochMs(now) } : readingOf(seconds, now);
      this.#readings.set(readingKey(entry), reading);
      // Said once per change, not once a minute.
      if (reading.kind === 'unreadable' && before?.kind !== 'unreadable')
        this.deps.log(`Tools: could not read time left of ${entry.label}`);
    }
  }

  async #seconds(entry: WatchedInstall, command: readonly string[]): Promise<number | undefined> {
    let result: ToolCommandResult;
    try {
      result = await this.deps.run({
        project: entry.project,
        tool: entry.tool,
        install: entry.install,
        argv: command,
        timeoutMs: TIME_LEFT_TIMEOUT_MS,
        quiet: true,
      });
    } catch {
      return undefined;
    }
    // A refusal is a sentence, a crash a nonzero exit, a timeout a `null` one: none of them is a reading.
    if (!result.ran || result.exitCode !== 0) return undefined;
    return parseSecondsLeft(result.stdout);
  }

  /** One install's time left now. */
  timeLeft(entry: WatchedInstall): TimeLeft {
    return timeLeftOf(
      {
        expiry: entry.pkg.expiry,
        script: entry.pkg.timeLeft !== undefined,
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
  run: async () => await watch.check(),
});
