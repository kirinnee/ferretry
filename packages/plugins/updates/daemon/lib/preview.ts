import type { PreviewRun } from '@ferretry/kernel/contract';
import {
  DAEMON_UPDATE_CODES,
  type InstallFacts,
  classifyInstallMethod,
  type PreviewBuild,
  type PreviewWay,
  previewWay,
  type UpdateDoor,
  type UpdateReport,
} from '../../contract/index.ts';
import type { InstallFactsSource, UpdateClock, UpdateDocuments, UpdateLaunchOutcome } from './ports.ts';
import { DaemonUpdateRefusal } from './service.ts';

/** How often this computer looks for a newer preview by itself. */
const LOOK_EVERY_MS = 60 * 60_000;
/** A person who looks at the page waits for a fresh look, at most this often. */
const LOOK_AGAIN_MS = 60_000;
/** The service both update scripts stop and start. */
const SERVICE = 'fyd.service';

export interface PreviewUpdatesOptions {
  /** The stamp of this daemon's own build. */
  readonly stamp: number;
  /** Whether this build is one of the rolling preview. */
  readonly previewBuild: boolean;
  /** Off for a source run and under `FY_UPDATE_CHECK=off`: then nothing is asked, and nothing is known. */
  readonly checks: boolean;
  readonly install: InstallFactsSource;
  /** The service this daemon runs in. */
  readonly unit: () => Promise<string | undefined>;
  readonly newest: () => Promise<PreviewBuild | undefined>;
  readonly documents: Pick<UpdateDocuments, 'readReport' | 'removeReport'>;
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
    };
  }

  /** Starts the update. A press while one runs, or at the same moment as another one, starts nothing: the answer says that it runs. */
  async start(): Promise<UpdateDoor> {
    const way = await this.#found(LOOK_AGAIN_MS);
    if (way === undefined || way.kind === 'line')
      throw new DaemonUpdateRefusal(DAEMON_UPDATE_CODES.notSelfUpdatable, 'this computer is updated by hand');
    this.#starting ??= this.#launch().finally(() => {
      this.#starting = undefined;
    });
    await this.#starting;
    // Without another look at GitHub: a press is answered at once, before the daemon is stopped.
    return await this.#say(way);
  }

  async #launch(): Promise<void> {
    if ((await this.#options.launcher.run())?.alive === true) return;
    await this.#options.documents.removeReport();
    const started = await this.#options.launcher.launch();
    if (started.kind === 'failed') throw new Error(`the update could not start: ${started.reason}`);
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

/** How the last one ended: its report, or, when its process is gone and left none, that it was cut off. */
function lastOf(run: PreviewRun | undefined, report: UpdateReport | undefined): UpdateDoor['last'] {
  if (report !== undefined) return { ok: report.outcome === 'succeeded', ended: report.finishedAt };
  return run === undefined || run.alive ? null : { ok: false, ended: run.at };
}
