import { err, ok } from '@ferretry/std';
import type { EveryTerminalDocument, EveryTerminalOutcome, SecretName } from '../../../contract/index.ts';

/** Opens ONE entry by name (the composition root's `vault.openEntry`): this class is handed that and never the vault itself. */
export type OpenEntry = (name: SecretName) => Promise<{ readonly value: string } | undefined>;

/** The one place the marks are read and written: a state document of NAMES, never a value. */
export interface EveryTerminalStore {
  read(): Promise<EveryTerminalDocument | undefined>;
  update(change: (current: EveryTerminalDocument) => EveryTerminalDocument): Promise<void>;
  /** Replaces the file, readable or not, with a fresh document that marks no name. */
  reset(): Promise<void>;
}

/**
 * WHICH SECRETS THE OWNER MARKED "IN EVERY TERMINAL", and the environment they make (docs/secrets.md).
 *
 * The marks are names in their own file. They are read afresh at every answer (no cached copy), so a mark turned off lands
 * at the very next open, and a terminal already running keeps what it started with: this resolves for ONE open and keeps
 * nothing. A marked name the store no longer holds, or a store or marks file that cannot be read, answers a refusal that
 * names the secret and never a value: the caller refuses the open, never a shell without what the owner asked it to have.
 */
export class EveryTerminalMarks {
  constructor(
    private readonly store: EveryTerminalStore,
    private readonly open: OpenEntry,
  ) {}

  /** The marked names. Raises when the file cannot be read (a caller that must not guess asks this). */
  async names(): Promise<ReadonlySet<string>> {
    return new Set((await this.store.read())?.names ?? []);
  }

  /** Marks or unmarks one name; answers whether anything changed. The name's existence is the caller's check. */
  async mark(name: SecretName, on: boolean): Promise<boolean> {
    let changed = false;
    await this.store.update(current => {
      const held = current.names.includes(name);
      changed = held !== on;
      if (!changed) return current;
      return { ...current, names: on ? [...current.names, name].sort() : current.names.filter(held => held !== name) };
    });
    return changed;
  }

  /**
   * Turns one mark off, whatever state the file is in. A file that cannot be read is replaced by a fresh one with no
   * names: clearing every mark only tightens, so it needs no passkey, and it is the owner's way back from a damaged file.
   * A failure with a readable file (a write that did not land) is raised as it was, and nothing is cleared.
   */
  async unmark(name: SecretName): Promise<boolean> {
    try {
      return await this.mark(name, false);
    } catch (error) {
      try {
        await this.names();
      } catch {
        await this.store.reset();
        return true;
      }
      throw error;
    }
  }

  /**
   * The name's secret is gone: its mark goes with it, so a removed secret never leaves a terminal refusing to open.
   * BEST EFFORT: a removal never depends on reading the marks. A mark left behind (an unreadable file) already refuses
   * the open by name, and the owner can turn it off.
   */
  async forget(name: SecretName): Promise<void> {
    try {
      await this.mark(name, false);
    } catch {
      // see above
    }
  }

  /** The marked secrets as one open's environment, each opened by its own name; a refusal when one cannot be had. */
  async environment(): Promise<EveryTerminalOutcome> {
    let names: ReadonlySet<string>;
    try {
      names = await this.names();
    } catch {
      return err({ kind: 'unreadable' });
    }
    const environment: Record<string, string> = {};
    for (const name of [...names].sort()) {
      let opened: { readonly value: string } | undefined;
      try {
        opened = await this.open(name as SecretName);
      } catch {
        return err({ kind: 'unreadable' });
      }
      if (opened === undefined) return err({ kind: 'missing', name });
      environment[name] = opened.value;
    }
    return ok(environment);
  }
}
