import type { FerretId } from '@ferretry/kernel/contract';
import type { SealedDocumentHandle, SealedName } from '@ferretry/core-vault/contract';

/**
 * The MCP values of a held run, SEALED under the Vault's own key (docs/secrets.md: the daemon writes no plain text file for a
 * secret), one entry per ferret named after it, whose value is a JSON array of strings. It goes with the run: {@link forget} at its
 * end, when it is replaced, and for any entry whose run file is gone ({@link names} lists them for the sweep).
 *
 * No value is ever in an error: a failure is said as a fixed word.
 */
export class RunSecrets {
  constructor(private readonly document: SealedDocumentHandle) {}

  /** The values of this run, replacing what was there; never rejects with a value in its words. */
  async keep(ferret: FerretId, values: readonly string[]): Promise<boolean> {
    try {
      await this.document.put(ferret as SealedName, JSON.stringify([...new Set(values)]));
      return true;
    } catch {
      return false;
    }
  }

  /** The values of this run: `undefined` when the Vault cannot be opened or the entry is gone (a run without them reads nothing). */
  async read(ferret: FerretId): Promise<readonly string[] | undefined> {
    try {
      const text = await this.document.get(ferret as SealedName);
      if (text === undefined) return undefined;
      const parsed: unknown = JSON.parse(text);
      return Array.isArray(parsed) && parsed.every(value => typeof value === 'string')
        ? (parsed as string[])
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** The new values joined to the old: old AND new stay masked to the end of the run. `false`: the entry is gone or cannot be written. */
  async add(ferret: FerretId, values: readonly string[]): Promise<readonly string[] | undefined> {
    const known = await this.read(ferret);
    if (known === undefined) return undefined;
    const all = [...new Set([...known, ...values])];
    return (await this.keep(ferret, all)) ? all : undefined;
  }

  /** The entry goes; no error when it was not there or the Vault cannot be opened (the sweep takes it later). */
  async forget(ferret: FerretId): Promise<boolean> {
    try {
      await this.document.delete(ferret as SealedName);
      return true;
    } catch {
      return false;
    }
  }

  /** The ferrets that have an entry, never a value; `undefined` when the Vault cannot be opened. */
  async names(): Promise<readonly string[] | undefined> {
    try {
      return await this.document.names();
    } catch {
      return undefined;
    }
  }
}
