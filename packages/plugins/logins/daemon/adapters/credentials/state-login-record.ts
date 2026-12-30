import type { StatePort } from '@ferretry/kernel/contract';
import { StoreDamagedError } from '@ferretry/kernel/worker-db';
import { LOGINS_RECORD } from '../../../contract/index.ts';
import type { LoginRecordState } from '../../../contract/record-state.ts';
import type { CredentialRecordStore, RecordedReading } from '../../lib/credentials/credential-status.ts';

/** The damage that is only a number's: a file that does not parse, has the wrong shape or is too old to read. */
const REPLACEABLE = new Set<string>(['unparsable', 'no_format', 'schema', 'too_old']);

/**
 * Logins' own durable record of the last free read of each login it holds, in `state/logins/record.json` (the kernel's private,
 * atomic file). Ids, percentages and instants only. A document that is missing or damaged reads as NEVER READ: every number is
 * asked for again, which only ever says less, never wrong, and the plugin is never taken down for it (`onDamaged: narrower`).
 * A file the code cannot read (broken, wrong shape, too old) holds nothing the next read will not say again, so the next write
 * REPLACES it; a disk fault, or a file of a newer Ferretry, is passed on and never written over.
 *
 * The document is read ONCE, on first use, which is before the first list is answered; after that it is held here and every
 * write is the whole document, one at a time.
 */
export class StateLoginRecord implements CredentialRecordStore {
  #loaded: Promise<Map<string, RecordedReading>> | undefined;
  #writes: Promise<void> = Promise.resolve();

  constructor(private readonly state: Pick<StatePort, 'read' | 'write' | 'remove'>) {}

  async read(id: string): Promise<RecordedReading | undefined> {
    return (await this.#held()).get(id);
  }

  async write(id: string, reading: RecordedReading): Promise<void> {
    const held = await this.#held();
    held.set(id, reading);
    await this.#queue(held);
  }

  /** The login's number goes: it was removed, or signed in again (maybe as another account), so what was read is not its number. */
  async forget(id: string): Promise<void> {
    const held = await this.#held();
    if (held.delete(id)) await this.#queue(held);
  }

  async #queue(held: ReadonlyMap<string, RecordedReading>): Promise<void> {
    const turn = this.#writes.then(async () => await this.#save(held));
    this.#writes = turn.catch(() => undefined);
    await turn;
  }

  #held(): Promise<Map<string, RecordedReading>> {
    this.#loaded ??= this.#load();
    return this.#loaded;
  }

  async #load(): Promise<Map<string, RecordedReading>> {
    const read = await this.state.read(LOGINS_RECORD).catch(() => undefined);
    const logins = read === undefined || !read.ok || read.value === undefined ? {} : read.value.logins;
    return new Map(Object.entries(logins));
  }

  async #save(held: ReadonlyMap<string, RecordedReading>): Promise<void> {
    const document: LoginRecordState = { format: 1, logins: Object.fromEntries(held) };
    try {
      await this.state.write(LOGINS_RECORD, document);
    } catch (cause) {
      if (!(cause instanceof StoreDamagedError) || !REPLACEABLE.has(cause.damage.reason)) throw cause;
      await this.state.remove(LOGINS_RECORD);
      await this.state.write(LOGINS_RECORD, document);
    }
  }
}
