import { err, ok } from '@ferretry/std';
import { UnknownSecretError } from './types.ts';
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
  /** The paused names already reported: a name is said once, and again only after it was last in effect. */
  readonly #said = new Set<string>();
  #turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: EveryTerminalStore,
    private readonly open: OpenEntry,
    /** Whether a secret has any limit (or unreadable limits). A terminal is an unrestricted shell, so such a secret is never given. */
    private readonly limited: (name: SecretName) => boolean,
    /** Told the NAMES (never a value) of marked secrets this open skipped because they have limits, once each. */
    private readonly paused: (names: readonly string[]) => void = () => undefined,
    private readonly exists?: (name: SecretName) => Promise<boolean>,
  ) {}

  /** Whether the secret has limits, so a mark of it is refused (and one already on is paused). */
  hasLimits(name: SecretName): boolean {
    return this.limited(name);
  }

  /** The marked names. Raises when the file cannot be read (a caller that must not guess asks this). */
  async names(): Promise<ReadonlySet<string>> {
    return new Set((await this.store.read())?.names ?? []);
  }

  /** Marks or unmarks one name; answers whether anything changed. The name's existence is the caller's check. */
  async mark(name: SecretName, on: boolean): Promise<boolean> {
    return await this.withTurn(async () => await this.#mark(name, on));
  }

  async #mark(name: SecretName, on: boolean): Promise<boolean> {
    if (on && this.exists !== undefined && !(await this.exists(name))) throw new UnknownSecretError([name]);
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
    return await this.withTurn(async () => {
      try {
        return await this.#mark(name, false);
      } catch (error) {
        try {
          await this.names();
        } catch {
          await this.store.reset();
          return true;
        }
        throw error;
      }
    });
  }

  /**
   * The name's secret is gone: its mark goes with it, so a removed secret never leaves a terminal refusing to open.
   * BEST EFFORT: a removal never depends on reading the marks. A mark left behind (an unreadable file) already refuses
   * the open by name, and the owner can turn it off.
   */
  async forget(name: SecretName): Promise<void> {
    await this.withTurn(async () => await this.#forget(name));
  }

  async #forget(name: SecretName): Promise<void> {
    try {
      await this.#mark(name, false);
    } catch {
      // see above
    }
  }

  /** Serializes marks with conditional automatic deletion and owner removal. Never re-enter this turn. */
  async withTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(work, work);
    this.#turn = run.catch(() => undefined);
    return await run;
  }

  async removeWith<T>(name: SecretName, remove: () => Promise<T>): Promise<T> {
    return await this.withTurn(async () => {
      await this.#forget(name);
      return await remove();
    });
  }

  /** `complete`: `skipped` is every paused name of one open, so a name absent from it was in effect and may be said again later. */
  #report(skipped: readonly string[], complete: boolean): void {
    if (complete) for (const name of [...this.#said]) if (!skipped.includes(name)) this.#said.delete(name);
    const fresh = skipped.filter(name => !this.#said.has(name));
    for (const name of fresh) this.#said.add(name);
    if (fresh.length > 0) this.paused(fresh);
  }

  /**
   * The marked secrets as one open's environment, each opened by its own name; a refusal when one cannot be had.
   * A marked secret that has limits (or whose limits cannot be read) is SKIPPED, never opened: the terminal still opens
   * and the skip is reported by name once. The limit is read afresh at every open, so one added later takes effect at once.
   */
  async environment(): Promise<EveryTerminalOutcome> {
    let names: ReadonlySet<string>;
    try {
      names = await this.names();
    } catch {
      return err({ kind: 'unreadable' });
    }
    const environment: Record<string, string> = {};
    const skipped: string[] = [];
    for (const name of [...names].sort()) {
      if (this.limited(name as SecretName)) {
        skipped.push(name);
        continue;
      }
      let opened: { readonly value: string } | undefined;
      try {
        opened = await this.open(name as SecretName);
      } catch {
        return err({ kind: 'unreadable' });
      }
      if (opened === undefined) return err({ kind: 'missing', name });
      environment[name] = opened.value;
    }
    // The limits are read once more IMMEDIATELY before the snapshot is returned: one saved while the Vault was being read
    // drops its secret here, so a limit in force by this point never reaches the new shell.
    return this.#settle(ok(environment), skipped, true);
  }

  /**
   * The LAST check before an environment is handed to a launcher: every secret that has a limit NOW is dropped (and reported
   * by name, once), so what the launcher consumes is only ever this final snapshot. The caller runs it again after any await
   * it makes between assembling and returning (the audit write), because a limit saved during that await must win too.
   */
  settle(outcome: EveryTerminalOutcome): EveryTerminalOutcome {
    return this.#settle(outcome, [], false);
  }

  #settle(outcome: EveryTerminalOutcome, already: readonly string[], complete: boolean): EveryTerminalOutcome {
    if (!outcome.ok) return outcome;
    const kept: Record<string, string> = {};
    const skipped = [...already];
    for (const [name, value] of Object.entries(outcome.value)) {
      if (this.limited(name as SecretName)) skipped.push(name);
      else kept[name] = value;
    }
    this.#report(skipped, complete);
    return ok(kept);
  }
}
