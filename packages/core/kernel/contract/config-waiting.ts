/**
 * What every surface says when a SAVE of a configuration file did not take effect because a change is waiting for the
 * owner (docs/config-files.md rule 3). Pure words, one place: a form and an `fy` verb that said "Saved" over a waiting
 * change would hide the one thing the person has to do next, so none writes its own sentence.
 *
 * The person's own change is in the file but waits WITH the waiting one: a whole text saved over a waiting change that
 * still loosens is held whole, whoever saves. A ferret is never named here, because the record does not always know
 * which one it was; a value is never named, because the sentences say what loosens and the key paths say where, never
 * what it is set to. There are two real ways out and no more: confirm the waiting text (`fy config confirm <file>`, or
 * Settings › Files in the app), or take the waiting lines out of the file and save again.
 */

/**
 * What a form says when it was only told that the save is held (no sentences or key paths to show, and not whether a
 * change was already waiting): it never says that the person's own change waits with another one, because it cannot know.
 */
export const HELD_SAVE_WORDS =
  'Not in effect yet: this change waits for your confirmation. Confirm it in Settings › Files (or with `config confirm`), or take it out of the file and save again.';

/** At most this many key paths are named; the rest are counted. */
const MAX_KEY_PATHS = 6;

const joinKeys = (keys: readonly string[], more = 0): string =>
  keys.length + more <= MAX_KEY_PATHS
    ? keys.join(', ')
    : `${keys.slice(0, MAX_KEY_PATHS).join(', ')} and ${String(keys.length + more - MAX_KEY_PATHS)} more`;

/**
 * The waiting sentences the daemon gave (`pending.changes`), then the two ways out, naming the key paths to take out
 * when they are known. `joined` is true ONLY when the file was already waiting when the person's save came (so their
 * change waits with it); otherwise the person's own loosening is what waits, and nothing is said about another. Never a value.
 */
export const waitingChangeWords = (
  sentences: readonly string[],
  keys: readonly string[] = [],
  joined = false,
): string =>
  sentences.length === 0
    ? HELD_SAVE_WORDS
    : `A change is waiting: ${sentences.join('; ')}.${joined ? ' Your change waits with it.' : ''} Confirm it in Settings › Files (or with \`config confirm\`), or take it out of the file${keys.length === 0 ? '' : ` (${joinKeys(keys)})`} and save again.`;

/**
 * A terminal's version: what did not happen, and the two ways out by name. `binary` is the program's own name (`fy`),
 * `file` the file under `config/`, `keys` the key paths that differ. `joined`: see {@link waitingChangeWords}.
 */
export const heldSaveInTerminal = (input: {
  readonly file: string;
  readonly binary: string;
  readonly sentences?: readonly string[];
  readonly keys?: readonly string[];
  readonly keysMore?: number;
  readonly joined?: boolean;
}): string =>
  `Wrote ${input.file}, but it is not in effect yet: ${
    input.joined === true
      ? 'a change in it was already waiting for your confirmation'
      : 'this change needs your confirmation'
  }${input.sentences === undefined || input.sentences.length === 0 ? '' : `: ${input.sentences.join('; ')}`}.${
    input.joined === true ? ' What you saved waits with it.' : ''
  }\n  confirm it: ${input.binary} config confirm ${input.file}\n  or take it out of ${input.file}${
    input.keys === undefined || input.keys.length === 0 ? '' : ` (${joinKeys(input.keys, input.keysMore)})`
  } and save again`;

const isMapping = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * WHICH keys differ between what is in effect and the waiting text, as dotted key paths in the order a file spells
 * them, never a value (j's longer confirm view builds on this). A mapping is compared key by key; a list or a scalar as
 * a whole, so a list that changed is named by its own key. A key only one side has is named too. Pure and total: any
 * two values compare, the same value gives none, and a side that is not a mapping is one whole value at the root
 * (named `(the whole file)`).
 */
export function changedKeyPaths(inEffect: unknown, waiting: unknown): readonly string[] {
  const found: string[] = [];
  const walk = (was: unknown, now: unknown, path: string): void => {
    // A mapping against nothing is a mapping against an empty one, so the key that is new is named, not its parent.
    const before = was === undefined && isMapping(now) ? {} : was;
    const after = now === undefined && isMapping(was) ? {} : now;
    if (isMapping(before) && isMapping(after)) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
        walk(before[key], after[key], path === '' ? key : `${path}.${key}`);
      return;
    }
    if (JSON.stringify(before) !== JSON.stringify(after)) found.push(path === '' ? '(the whole file)' : path);
  };
  walk(inEffect, waiting, '');
  return found;
}
