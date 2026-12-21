import { z } from 'zod';
import { BROWSER_MAX_PAGE_ID_LENGTH } from '../../contract/index.ts';

/**
 * WHAT A BROWSER'S NEXT WORKER MUST BE TOLD. A worker that dies takes only itself with it when the close gate keeps its Chrome
 * (`../pages/close-gate.ts`): a new worker then drives the same Chrome, and these are the facts that died with the old one.
 *
 * - Which page is which. Ids are minted by the worker; Chrome's own target id outlives it, so each page keeps its id, and with it
 *   its owner, its name and any hold on it. Every other page gets a new id, one no page of this Chrome ever had (below).
 * - That a secret was in there. The masks that keep a typed secret out of what a ferret reads live in the worker's memory, and
 *   the values are never sent here. So the next worker FAILS CLOSED: it shows nothing of the shared profile's pages.
 */
export const WorkerMemorySchema = z.strictObject({
  /** Chrome's target id → the page id the daemon knows it by. */
  pages: z.record(z.string().min(1).max(128), z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH)),
  /** The serial this worker's page ids follow: the start of a block no other worker was ever given. */
  serial: z.number().int().nonnegative(),
  /** The last worker held the mask of a secret in the shared profile's pages. */
  secrets: z.boolean(),
});
export type WorkerMemory = z.infer<typeof WorkerMemorySchema>;

/** Carries a {@link WorkerMemory} to a worker that drives a Chrome another worker drove before. It holds ids, never a value. */
export const WORKER_MEMORY_ENVIRONMENT = 'FY_BROWSER_WORKER_MEMORY';

/** The request a worker machine's browser host answers itself: start a new worker over the Chrome that is still running. */
export const REATTACH_METHOD = 'reattach';

/**
 * PAGE IDS COME FROM ONE COUNTER THE DAEMON KEEPS, A WHOLE BLOCK PER WORKER. A block is taken before its worker starts and is never
 * given out again, also when that worker failed, so no id is issued twice in one Chrome's life, whatever the dead worker issued
 * without saying (a throwaway tab, a popup). No worker can use a block up: it is four billion pages.
 */
export const PAGE_SERIAL_BLOCK = 2 ** 32;

/**
 * What the last worker left for this one; `undefined` for a Chrome's first worker. One that cannot be read throws, and the worker does
 * not start: it would not know which ids are taken, nor what must not be shown.
 */
export function readWorkerMemory(text: string | undefined): WorkerMemory | undefined {
  if (text === undefined) return undefined;
  try {
    return WorkerMemorySchema.parse(JSON.parse(text));
  } catch {
    throw new Error('what the last browser worker left could not be read');
  }
}

/** The daemon's side: what the worker driving a browser has said so far. */
export class WorkerMemoryLedger {
  private readonly pages = new Map<string, string>();
  /** The last serial of the newest block given out. */
  private serial: number;
  private secrets: boolean;

  constructor(before?: WorkerMemory) {
    for (const [target, page] of Object.entries(before?.pages ?? {})) this.pages.set(target, page);
    this.serial = before?.serial ?? 0;
    this.secrets = before?.secrets ?? false;
  }

  page(targetId: string, pageId: string): void {
    this.pages.set(targetId, pageId);
  }

  closed(pageId: string): void {
    for (const [target, page] of this.pages) if (page === pageId) this.pages.delete(target);
  }

  /** Never unset: the value may still be echoed by any page of the profile. */
  secret(): void {
    this.secrets = true;
  }

  /** For ONE worker about to start: each call takes another block of page ids. */
  forNext(): WorkerMemory {
    this.serial += PAGE_SERIAL_BLOCK;
    return { pages: Object.fromEntries(this.pages), serial: this.serial, secrets: this.secrets };
  }
}
