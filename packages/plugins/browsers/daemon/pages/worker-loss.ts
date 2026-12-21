import type { BrowserViewport } from '../../contract/wire/browser.ts';
import type { AskHeld, BrowserCloseGate } from './close-gate.ts';
import type { Running, Viewer } from './runtime-state.ts';

/**
 * THE WORKER THAT DRIVES A CHROME DIED, AND CHROME DID NOT. Nothing here closes a browser: the close gate is asked
 * (`./close-gate.ts`), exactly as a ferret's end asks it.
 *
 * 1. A NEW WORKER is started over the same Chrome, so the gate judges what is really open and not a list from before. The pages
 *    keep their ids, owners, names and holds, and the screens on them go on.
 * 2. The gate is asked. Nothing protects the browser: it is closed, and the next need starts a fresh one. Something does: it goes on.
 *
 * While no worker can be started, the gate judges it by the pages it last listed (only a ferret's act can have opened another since,
 * because a person's is marked as it arrives). A browser that is kept stays up undriven, and whatever needs it next tries again.
 */

/** How long after one try the next may start: a worker that dies at once on some page must not be started in a loop. */
const RETRY_AFTER_MS = 30_000;

const UNDRIVEN =
  'This browser is still open, but the program that drives it stopped and could not be started again. Ferretry will try again; ' +
  'to start over, stop this browser in Settings › Browser.';

export interface WorkerLossPorts {
  readonly gate: Pick<BrowserCloseGate, 'reclaim'>;
  readonly now: () => number;
  readonly held: () => AskHeld | undefined;
  /** The ferret each page belongs to is written on the page itself, and who its pages sign in is no longer known. */
  readonly settle: (run: Running) => void;
  readonly refresh: (run: Running) => Promise<void>;
  readonly cast: (run: Running, viewer: Viewer) => Promise<void>;
  readonly refused: (sentence: string) => Error;
}

export class WorkerLoss {
  constructor(private readonly ports: WorkerLossPorts) {}

  /** Told by the driver as its worker dies. */
  async lost(run: Running): Promise<void> {
    if (run.closed) return;
    run.undriven = true;
    run.lostWorkers = (run.lostWorkers ?? 0) + 1;
    this.ports.settle(run);
    // Nobody can watch one that is not driven, so a screen is no reason to keep it any more. What else protects it is.
    await this.recover(run).catch(() => undefined);
    if (run.undriven) this.endScreens(run);
    await this.ports.gate.reclaim(run, 'lost', { held: this.ports.held() });
  }

  /** A worker over the same Chrome again, if it has none. Whoever needs the browser shares one try. */
  async recover(run: Running): Promise<void> {
    if (run.undriven !== true) return;
    run.recovering ??= this.reattach(run).finally(() => {
      run.recovering = undefined;
    });
    await run.recovering;
  }

  private async reattach(run: Running): Promise<void> {
    const now = this.ports.now();
    if (run.driver.reattach === undefined || (run.retryAt !== undefined && now < run.retryAt))
      throw this.ports.refused(UNDRIVEN);
    run.retryAt = now + RETRY_AFTER_MS;
    const lost = run.lostWorkers;
    await run.driver.reattach().catch(() => {
      throw this.ports.refused(UNDRIVEN);
    });
    if (run.closed) throw this.ports.refused('the browser is not running');
    // The one that just answered can be dead already, and its loss told before its start was: nothing drives this browser.
    if (run.lostWorkers !== lost) throw this.ports.refused(UNDRIVEN);
    run.undriven = false;
    // Pages that went while nobody looked, a throwaway context's among them (Chrome ends those with the worker's connection).
    await this.ports.refresh(run).catch(() => undefined);
    const sized = [...run.viewports].map(async ([page, size]: [string, BrowserViewport]) => {
      await run.driver.resize(page, size);
    });
    await Promise.allSettled(sized);
    for (const viewer of [...run.viewers])
      await this.ports.cast(run, viewer).catch(() => {
        this.endScreen(run, viewer);
      });
  }

  private endScreens(run: Running): void {
    for (const viewer of [...run.viewers]) this.endScreen(run, viewer);
  }

  private endScreen(run: Running, viewer: Viewer): void {
    if (run.viewers.delete(viewer)) viewer.terminal({ code: 1011, reason: 'browser worker exited' });
  }
}
