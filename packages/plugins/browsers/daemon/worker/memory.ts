import { z } from 'zod';
import { BROWSER_MAX_PAGE_ID_LENGTH } from '../../contract/index.ts';

/**
 * WHAT A BROWSER'S NEXT WORKER MUST BE TOLD. A worker that dies takes only itself with it when the close gate keeps its Chrome
 * (`../pages/close-gate.ts`): a new worker then drives the same Chrome, and these are the facts that died with the old one.
 *
 * - Which page is which. Ids are minted by the worker; Chrome's own target id outlives it, so each page keeps its id, and with it
 *   its owner, its name and any hold on it. A page nobody could be told about gets a new id, owned by no ferret.
 * - That a secret was in there. The masks that keep a typed secret out of what a ferret reads live in the worker's memory, and
 *   the values are never sent here. So the next worker FAILS CLOSED: it shows nothing of the shared profile's pages.
 */
export const WorkerMemorySchema = z.strictObject({
  /** Chrome's target id → the page id the daemon knows it by. */
  pages: z.record(z.string().min(1).max(128), z.string().min(1).max(BROWSER_MAX_PAGE_ID_LENGTH)),
  /** The serial the next page id follows. */
  serial: z.number().int().nonnegative(),
  /** The last worker held the mask of a secret in the shared profile's pages. */
  secrets: z.boolean(),
});
export type WorkerMemory = z.infer<typeof WorkerMemorySchema>;

/** Carries a {@link WorkerMemory} to a worker that drives a Chrome another worker drove before. It holds ids, never a value. */
export const WORKER_MEMORY_ENVIRONMENT = 'FY_BROWSER_WORKER_MEMORY';

/** The request a worker machine's browser host answers itself: start a new worker over the Chrome that is still running. */
export const REATTACH_METHOD = 'reattach';

/** Past every page id the dead worker can have minted and not yet told anybody about. */
const SERIAL_GAP = 1_000;

export function readWorkerMemory(text: string | undefined): WorkerMemory | undefined {
  if (text === undefined) return undefined;
  // One that cannot be read is a worker that knows nothing of the last one: it must still fail closed.
  try {
    return WorkerMemorySchema.parse(JSON.parse(text));
  } catch {
    return { pages: {}, serial: SERIAL_GAP, secrets: true };
  }
}

/** The daemon's side: what the worker driving a browser has said so far. */
export class WorkerMemoryLedger {
  private readonly pages = new Map<string, string>();
  private serial: number;
  private secrets: boolean;

  constructor(before?: WorkerMemory) {
    for (const [target, page] of Object.entries(before?.pages ?? {})) this.pages.set(target, page);
    this.serial = before?.serial ?? 0;
    this.secrets = before?.secrets ?? false;
  }

  page(targetId: string, pageId: string, serial: number): void {
    this.pages.set(targetId, pageId);
    this.serial = Math.max(this.serial, serial);
  }

  closed(pageId: string): void {
    for (const [target, page] of this.pages) if (page === pageId) this.pages.delete(target);
  }

  /** Never unset: the value may still be echoed by any page of the profile. */
  secret(): void {
    this.secrets = true;
  }

  forNext(): WorkerMemory {
    return { pages: Object.fromEntries(this.pages), serial: this.serial + SERIAL_GAP, secrets: this.secrets };
  }
}
