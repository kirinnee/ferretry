import type { Log, StatePort } from '@ferretry/kernel/contract';
import { epochMs, instantFromEpochMs } from '@ferretry/std';
import {
  type UpdateCheck,
  UPDATES_LATEST,
  UPDATES_PRESSES,
  UPDATES_REPORT,
  type UpdateReport,
} from '../../contract/index.ts';
import type { UpdateDocuments, UpdatePresses } from '../lib/ports.ts';

/**
 * The update's documents, inside this plugin's state folder: the last check, and the report the update leaves when it
 * finishes. A damaged file reads as absent (the worst it can do is ask GitHub again) and is said once in the log.
 */
export class StateUpdateDocuments implements UpdateDocuments {
  constructor(
    private readonly state: StatePort,
    private readonly log: Log,
  ) {}

  async readLatest(): Promise<UpdateCheck | undefined> {
    return await this.#read(UPDATES_LATEST);
  }

  async writeLatest(check: UpdateCheck): Promise<void> {
    await this.state.write(UPDATES_LATEST, check);
  }

  async readReport(): Promise<UpdateReport | undefined> {
    return await this.#read(UPDATES_REPORT);
  }

  async removeReport(): Promise<void> {
    await this.state.remove(UPDATES_REPORT);
  }

  async #read<Shape>(
    file: Parameters<StatePort['read']>[0] & { readonly schema?: unknown },
  ): Promise<Shape | undefined> {
    const read = await this.state.read(file);
    if (!read.ok) {
      this.log.warn('an update document could not be read; treating it as never written', { file: read.error.file });
      return undefined;
    }
    return read.value as Shape | undefined;
  }
}

/** The starts of the press on the preview. Unlike the documents above, a damaged file here is not "never written": the caller is told. */
export class StateUpdatePresses implements UpdatePresses {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<readonly number[] | undefined> {
    const read = await this.state.read(UPDATES_PRESSES);
    return read.ok ? (read.value?.starts ?? []).map(at => epochMs(at)) : undefined;
  }

  async write(starts: readonly number[]): Promise<void> {
    await this.state.write(UPDATES_PRESSES, { starts: starts.map(at => instantFromEpochMs(at)) });
  }

  /** The port never writes over a damaged file, so it is removed (its own file, holding nothing but these starts) and the count begun again. */
  async replaceDamaged(starts: readonly number[]): Promise<void> {
    await this.state.remove(UPDATES_PRESSES);
    await this.write(starts);
  }
}
