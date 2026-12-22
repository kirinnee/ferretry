/**
 * What every surface says when a SAVE of a configuration file did not take effect because a change is waiting for the
 * owner (docs/config-files.md rule 3). Pure words, one place: a form and an `fy` verb that said "Saved" over a waiting
 * change would hide the one thing the person has to do next, so none writes its own sentence.
 *
 * The person's own change is in the file but waits WITH the waiting one: a whole text saved over a waiting change that
 * still loosens is held whole, whoever saves. A ferret is never named here, because the record does not always know
 * which one it was; a value is never named, because the sentences say what loosens, not what it is set to.
 */

/** The same, for a surface that was only told that the save is held (no sentences to show). */
export const HELD_SAVE_WORDS =
  'Not in effect yet: a change is waiting for you to confirm it, and your change waits with it. Confirm or discard it first.';

/** The waiting sentences the daemon gave (`pending.changes`), then what the person has to do. */
export const waitingChangeWords = (sentences: readonly string[]): string =>
  sentences.length === 0
    ? HELD_SAVE_WORDS
    : `A change is waiting: ${sentences.join('; ')}. Confirm or discard it first. Your change waits with it.`;

/**
 * A terminal's version: what did not happen, and the two ways out by name. `binary` is the program's own name (`fy`),
 * `file` the file under `config/`.
 */
export const heldSaveInTerminal = (input: {
  readonly file: string;
  readonly binary: string;
  readonly sentences?: readonly string[];
}): string =>
  `Wrote ${input.file}, but it is not in effect yet: a change in it waits for your confirmation${
    input.sentences === undefined || input.sentences.length === 0 ? '' : `: ${input.sentences.join('; ')}`
  }. What you saved waits with it.\n  confirm: ${input.binary} config confirm ${input.file}\n  or take the waiting lines out of ${input.file} and save again`;
