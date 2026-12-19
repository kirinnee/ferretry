import type { ImportOutcome, ImportResponse } from '../../contract/index.ts';
import type { Holder } from './offer.ts';
import { RelocateRefused } from './relocation.ts';

interface Outcome {
  readonly holder: Holder;
  until: number;
  result: ImportOutcome;
  failure?: unknown;
}

/** Receipts survive a dropped session, never a daemon restart. No keys, chunks or transcript are retained. */
export class ImportOutcomes {
  readonly #entries = new Map<string, Outcome>();
  constructor(private readonly now: () => number) {}

  expire(): void {
    for (const [id, outcome] of this.#entries) if (outcome.until <= this.now()) this.#entries.delete(id);
  }

  get(id: string, holder: Holder): ImportOutcome | undefined {
    this.expire();
    const found = this.#entries.get(id);
    if (found === undefined) return undefined;
    if (found.holder !== holder) throw new RelocateRefused(403, 'this move belongs to another device', 'wrong_device');
    if (found.failure !== undefined) throw found.failure;
    return found.result;
  }

  /** Reserve BEFORE spending an offer or writing. A full receipt book refuses new imports, never evicts an uncertain one. */
  async run(id: string, holder: Holder, work: () => Promise<ImportResponse>): Promise<ImportResponse> {
    this.expire();
    if (this.#entries.size >= 128)
      throw new RelocateRefused(409, 'this machine is holding too many move receipts; try later', 'import_busy');
    const entry: Outcome = { holder, until: Infinity, result: { state: 'pending' } };
    this.#entries.set(id, entry);
    try {
      const received = await work();
      entry.result = { state: 'imported', received };
      return received;
    } catch (error) {
      entry.failure = error;
      throw error;
    } finally {
      // Two hours AFTER completion, so a slow import cannot age its receipt out while committing.
      entry.until = this.now() + 2 * 60 * 60_000;
    }
  }
}
