import type { Log, PreviewRun } from '@ferretry/kernel/contract';
import {
  DAEMON_UPDATE_CODES,
  type InstallFacts,
  classifyInstallMethod,
  type PreviewBuild,
  type PreviewWay,
  previewWay,
  type PublicBuild,
  type UpdateDoor,
  type UpdateReport,
} from '../../contract/index.ts';
import type { InstallFactsSource, UpdateClock, UpdateDocuments, UpdateLaunchOutcome, UpdatePresses } from './ports.ts';
import { DaemonUpdateRefusal } from './service.ts';

/** How often this computer looks for a newer preview by itself. */
const LOOK_EVERY_MS = 60 * 60_000;
/** A person who looks at the page waits for a fresh look, at most this often. */
const LOOK_AGAIN_MS = 60_000;
/** Starts by the press in one hour, for the whole computer: a press asks no passkey, and each one can download the whole release. */
const STARTS_AN_HOUR = 3;
const HOUR_MS = 60 * 60_000;
/** The service both update scripts stop and start. */
const SERVICE = 'fyd.service';

export interface PreviewUpdatesOptions {
  /** The stamp of this daemon's own build. */
  readonly stamp: number;
  /** Its public number; absent in a release and in a run from source. */
  readonly number?: string | undefined;
  /** Whether this build is one of the rolling preview. */
  readonly previewBuild: boolean;
  /** Off for a source run and under `FY_UPDATE_CHECK=off`: then nothing is asked, and nothing is known. */
  readonly checks: boolean;
  readonly install: InstallFactsSource;
  /** The service this daemon runs in. */
  readonly unit: () => Promise<string | undefined>;
  readonly newest: () => Promise<PreviewBuild | undefined>;
  readonly documents: Pick<UpdateDocuments, 'readReport' | 'removeReport'>;
  readonly presses: UpdatePresses;
  readonly log: Pick<Log, 'warn'>;
  readonly launcher: { launch(): Promise<UpdateLaunchOutcome>; run(): Promise<PreviewRun | undefined> };
  readonly clock: UpdateClock;
  /** A newer preview was found that was not known before. */
  readonly onBehind?: () => void;
}

/**
 * THE ROLLING PREVIEW'S UPDATE (docs/updating.md): whether a newer build is there, and the one press that puts it in. The press starts
 * `fy update`, which stops this daemon; what is true afterwards is read from its report and its process, by whichever daemon runs then.
 */
export class PreviewUpdates {
  readonly #options: PreviewUpdatesOptions;
  #way: PreviewWay | undefined;
  #finding: Promise<void> | undefined;
  #soughtAt = Number.NEGATIVE_INFINITY;
  #starting: Promise<void> | undefined;
  #newest: PreviewBuild | undefined;
  #lookedAt = Number.NEGATIVE_INFINITY;
  #looking: Promise<void> | undefined;

  constructor(options: PreviewUpdatesOptions) {
    this.#options = options;
  }

  /**
   * The way of this install; `undefined` when it does not follow the preview, and then nothing here does anything. Only an answer that
   * is there is kept: `nix profile list` can be too slow on a small computer that is just starting, so none is asked for again.
   */
  async #found(age: number): Promise<PreviewWay | undefined> {
    if (this.#way === undefined && this.#options.clock.now() - this.#soughtAt >= age) {
      this.#finding ??= this.#findWay().then(way => {
        this.#way = way;
        this.#soughtAt = this.#options.clock.now();
        this.#finding = undefined;
      });
      await this.#finding;
    }
    return this.#way;
  }

  /** The scheduled look, at most once an hour. */
  async tick(): Promise<void> {
    if ((await this.#found(LOOK_EVERY_MS)) !== undefined) await this.#look(LOOK_EVERY_MS);
  }

  /** Whether a newer preview is known, without asking anybody. `undefined` off the preview. */
  async behind(): Promise<boolean | null | undefined> {
    return (await this.#found(LOOK_EVERY_MS)) === undefined ? undefined : this.#behind();
  }

  async door(): Promise<UpdateDoor> {
    const way = await this.#found(LOOK_AGAIN_MS);
    if (way !== undefined) await this.#look(LOOK_AGAIN_MS);
    return await this.#say(way);
  }

  async #say(way: PreviewWay | undefined): Promise<UpdateDoor> {
    const [run, report] = await Promise.all([this.#options.launcher.run(), this.#options.documents.readReport()]);
    return {
      door: 1,
      can: way === undefined || way.kind === 'line' ? 'line' : 'press',
      way: way === undefined ? 'other' : way.kind === 'line' ? way.on : way.kind,
      behind: way === undefined ? null : this.#behind(),
      running: run?.alive === true,
      last: lastOf(run, report),
      ...(way === undefined ? {} : buildsOf(this.#options, this.#newest)),
    };
  }

  /**
   * Starts the update. A press while one runs, or at the same moment as another one, starts nothing: the answer says that it runs. A
   * locked device may press, so whatever goes wrong is answered in a fixed sentence; what it was is in the log alone.
   */
  async start(): Promise<UpdateDoor> {
    const way = await this.#found(LOOK_AGAIN_MS);
    if (way === undefined || way.kind === 'line')
      throw new DaemonUpdateRefusal(DAEMON_UPDATE_CODES.notSelfUpdatable, 'this computer is updated by hand');
    this.#starting ??= this.#launch().finally(() => {
      this.#starting = undefined;
    });
    try {
      await this.#starting;
      return await this.#say(way);
    } catch (error) {
      if (error instanceof DaemonUpdateRefusal) throw error;
      this.#options.log.warn('the update asked for in the app did not start', {
        reason: error instanceof Error ? error.message : String(error),
      });
      throw new DaemonUpdateRefusal(
        DAEMON_UPDATE_CODES.notStarted,
        'it could not be started on the computer. Run fy update there: it says what is wrong',
      );
    }
  }

  async #launch(): Promise<void> {
    if ((await this.#options.launcher.run())?.alive === true) return;
    // Only a build that is KNOWN to be newer is worth a download. A person who has just looked at the page waits for no second look.
    await this.#look(LOOK_AGAIN_MS);
    if (this.#behind() !== true)
      throw new DaemonUpdateRefusal(
        DAEMON_UPDATE_CODES.notAvailable,
        this.#behind() === false
          ? 'there is no newer version to take yet'
          : 'the computer could not see whether there is a newer version',
      );
    await this.#count();
    await this.#options.documents.removeReport();
    const started = await this.#options.launcher.launch();
    if (started.kind === 'failed') throw new Error(started.reason);
  }

  /** Takes one of the starts of this hour, on the disk before anything is started: the update ends the daemon that counts. */
  async #count(): Promise<void> {
    const now = this.#options.clock.now();
    const kept = await this.#options.presses.read();
    // A file that cannot be read counts as a full hour ONCE: it is replaced by a file that says so, so the press starts nothing for that
    // hour (also over a restart) and works again after it; `fy update` on the computer works throughout. A start in the future (the
    // clock was moved) counts as one of now.
    const starts = (kept ?? Array.from({ length: STARTS_AN_HOUR }, () => now))
      .map(at => Math.min(at, now))
      .filter(at => now - at < HOUR_MS)
      .sort((one, other) => one - other)
      .slice(-STARTS_AN_HOUR);
    // A start whose update ENDED WELL is not one of the hour: the press did what it is for, and the next build is a new thing to press for.
    // The update leaves a report; a "succeeded" one frees the newest start not later than its end, and only ONCE: the press that starts
    // something removes the report. A failed or rolled-back one, no report and one that cannot be read count as before, so a broken
    // update cannot loop. A damaged file frees nothing.
    const endedWell = kept === undefined ? Number.NaN : await this.#endedWell();
    const freed = Number.isNaN(endedWell) ? -1 : lastAtOrBefore(starts, endedWell);
    const counted = freed === -1 ? starts : starts.filter((_, index) => index !== freed);
    const oldest = counted[0];
    const full = counted.length === STARTS_AN_HOUR && oldest !== undefined;
    const next = full ? starts : [...counted, now];
    if (kept === undefined) await this.#options.presses.replaceDamaged(next);
    else await this.#options.presses.write(next);
    if (!full) return;
    const minutes = Math.ceil((oldest + HOUR_MS - now) / 60_000);
    throw new DaemonUpdateRefusal(
      DAEMON_UPDATE_CODES.tooOften,
      `tried ${String(STARTS_AN_HOUR)} times in the last hour. Try again in ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}, or run fy update on the computer`,
    );
  }

  /** When the last update ended WELL (its report says so), or NaN: no report, one that cannot be read, a failed or a rolled-back one. */
  async #endedWell(): Promise<number> {
    const report = await this.#options.documents.readReport().catch(() => undefined);
    return report?.outcome === 'succeeded' ? Date.parse(report.finishedAt) : Number.NaN;
  }

  #behind(): boolean | null {
    return this.#newest === undefined ? null : this.#newest.stamp > this.#options.stamp;
  }

  async #findWay(): Promise<PreviewWay | undefined> {
    const facts: InstallFacts = await this.#options.install.facts();
    const way = previewWay(facts, classifyInstallMethod(facts), this.#options.previewBuild);
    if (way === undefined || way.kind === 'line') return way;
    // The scripts stop and start `fyd.service`. A daemon that is not that one would go on running beside the one they put in.
    return (await this.#options.unit()) === SERVICE ? way : { kind: 'line', on: 'other' };
  }

  /** Asks for the newest preview when the last look is older than `age`. One that failed changes nothing that is known. */
  async #look(age: number): Promise<void> {
    if (!this.#options.checks || this.#options.clock.now() - this.#lookedAt < age) return;
    this.#looking ??= this.#ask().finally(() => {
      this.#looking = undefined;
    });
    await this.#looking;
  }

  async #ask(): Promise<void> {
    const before = this.#behind();
    const newest = await this.#options.newest();
    this.#lookedAt = this.#options.clock.now();
    if (newest === undefined) return;
    this.#newest = newest;
    if (before !== true && this.#behind() === true) this.#options.onBehind?.();
  }
}

const publicBuild = (build: { readonly stamp: number; readonly number?: string | undefined }): PublicBuild => ({
  ...(build.number === undefined ? {} : { number: build.number }),
  at: new Date(build.stamp * 1000).toISOString(),
});

/** The version that runs, unless this is a run from source, and the newest one once it is known. */
const buildsOf = (
  own: Pick<PreviewUpdatesOptions, 'stamp' | 'number'>,
  newest: PreviewBuild | undefined,
): Pick<UpdateDoor, 'runs' | 'newest'> => ({
  ...(own.stamp === 0 ? {} : { runs: publicBuild(own) }),
  ...(newest === undefined ? {} : { newest: publicBuild(newest) }),
});

/** The index of the newest start that is not later than `end`, or -1 when none is (the starts are sorted, oldest first). */
function lastAtOrBefore(starts: readonly number[], end: number): number {
  for (let index = starts.length - 1; index >= 0; index -= 1)
    if ((starts[index] ?? Number.POSITIVE_INFINITY) <= end) return index;
  return -1;
}

/**
 * How the last one ended: its report, or, when its process is gone and left none, that it was cut off. After a way back this says
 * `ok: false` of an update that went well: the copy is made in the middle of it, with its note and without its report, and nothing in
 * the folder tells the two apart. The app shows an end only to a page that followed that update, so nobody reads it there.
 */
function lastOf(run: PreviewRun | undefined, report: UpdateReport | undefined): UpdateDoor['last'] {
  if (report !== undefined) return { ok: report.outcome === 'succeeded', ended: report.finishedAt };
  return run === undefined || run.alive ? null : { ok: false, ended: run.at };
}
