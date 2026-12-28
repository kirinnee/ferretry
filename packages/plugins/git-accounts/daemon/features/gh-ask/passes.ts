import type { GhRow, GitAccountId, GitRunPass } from '../../../contract/index.ts';

interface Pass {
  readonly account: GitAccountId;
  readonly argv: string;
  readonly rows: readonly GhRow[];
}

/**
 * THE PASS of a command the person said yes to: for one account, one exact command, one use. Only the object {@link make} returned opens
 * anything: what it opens is remembered here and not written on it, so a pass somebody builds, copies or sends in a request is worth nothing.
 */
export class AskPasses {
  readonly #made = new WeakMap<object, Pass>();

  make(account: GitAccountId, argv: readonly string[], rows: readonly GhRow[]): GitRunPass {
    const pass = Object.freeze({}) as GitRunPass;
    this.#made.set(pass, { account, argv: JSON.stringify(argv), rows });
    return pass;
  }

  /** The rows this pass opens for this very command as this account; none for any other. */
  rowsOf(pass: GitRunPass | undefined, account: GitAccountId | undefined, argv: readonly string[]): readonly GhRow[] {
    const made = pass === undefined ? undefined : this.#made.get(pass);
    return made !== undefined && made.account === account && made.argv === JSON.stringify(argv) ? made.rows : [];
  }

  /** The same, and the pass is used up by it, whatever it was shown for. */
  spend(pass: GitRunPass | undefined, account: GitAccountId | undefined, argv: readonly string[]): readonly GhRow[] {
    const rows = this.rowsOf(pass, account, argv);
    if (pass !== undefined) this.#made.delete(pass);
    return rows;
  }
}
