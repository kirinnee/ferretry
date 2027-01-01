import type { Clock } from '@ferretry/kernel/contract';
import type { BrowserPlace } from '../../contract/port.ts';
import type { BrowserAutomation } from '../pages/automation.ts';
import { BrowserWorkerClient, type WorkerClientOptions } from './client.ts';
import { BrowserControlError, RemoteLaunchFailed } from './control/index.ts';
import { RemoteBrowser } from './launcher.ts';
import { remoteChild } from './remote.ts';

/** How long the program there may take to answer the client, after the worker said that a page has opened. */
const READY_WITHIN_MS = 15_000;

/**
 * Starts the browser of one yes. Everything about it is the other computer's: this side sends a size and the beginning of the page names, and
 * neither a profile nor a proxy.
 */
export class PlaceLauncher {
  #started = 0;

  constructor(
    private readonly place: () => BrowserPlace,
    private readonly tag: string,
    private readonly clock: Clock,
    private readonly connect: (options: WorkerClientOptions) => Promise<BrowserWorkerClient> = options =>
      BrowserWorkerClient.connect(options),
  ) {}

  async launch(view: { readonly width: number; readonly height: number }): Promise<BrowserAutomation> {
    const place = this.place();
    this.#started += 1;
    const opened = await place.start({
      view: { width: view.width, height: view.height },
      prefix: `${this.tag}-${this.#started}-`,
    });
    if (!opened.ok) throw new RemoteLaunchFailed(new BrowserControlError('launch_failed', opened.sentence));
    try {
      const worker = await this.connect({
        start: () => remoteChild(opened.process),
        clock: this.clock,
        endpoint: 'remote',
        readyTimeoutMs: READY_WITHIN_MS,
        lostSentence: `The browser on ${place.name} has ended.`,
      });
      return new RemoteBrowser(place.name, worker, this.clock, undefined, undefined);
    } catch (error) {
      opened.process.close();
      throw new RemoteLaunchFailed(error);
    }
  }
}
