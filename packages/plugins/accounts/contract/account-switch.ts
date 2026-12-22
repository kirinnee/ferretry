import { type AccountDefaultsFile, type AccountDefaultsRepoint } from './routes/accounts.ts';
import { type AccountId, type AccountSwitch } from './wire.ts';

/**
 * THE ACCOUNT SWITCH AS PURE FUNCTIONS (W1-10; owner ruling 17 Dec, docs/input-requests.md "The account switch").
 * Nothing here reads a store or a clock: the caller hands in the file and gets the file, or a sentence, back.
 *
 * - {@link accountSwitchOf}: the switch in effect. It is the owner's entry and nothing else: no entry reads as Ask
 *   first. A default line grants NOTHING by itself, so removing an entry or moving a line can never produce Use
 *   automatically.
 * - Turning an account to `auto` is the loosening ({@link accountSwitchDifferences}); turning it down never is.
 */

/** The one-factor warning, in the owner's words (design page "Code seeds: two factors become one"). */
export const ONE_FACTOR_WARNING = 'Codes are made here: one factor.';

/** The switch in effect for `handle`: the owner's entry, else Ask first. */
export const accountSwitchOf = (file: AccountDefaultsFile | undefined, handle: AccountId): AccountSwitch =>
  file?.switches?.[handle] ?? 'ask-first';

/** Every account's switch in effect, by handle. */
export const accountSwitchesOf = (
  file: AccountDefaultsFile | undefined,
  handles: readonly AccountId[],
): Readonly<Record<AccountId, AccountSwitch>> =>
  Object.fromEntries(handles.map(handle => [handle, accountSwitchOf(file, handle)]));

/** The file after the owner sets `handle` to `value`. */
export const withAccountSwitch = (
  file: AccountDefaultsFile,
  handle: AccountId,
  value: AccountSwitch,
): AccountDefaultsFile => ({ ...file, switches: { ...file.switches, [handle]: value } });

/** The file with the owner's entry for `handle` gone, so the switch reads as the account's rule says (or Ask first with none). */
export const withoutAccountSwitch = (file: AccountDefaultsFile, handle: AccountId): AccountDefaultsFile => {
  const { [handle]: _gone, ...kept } = file.switches ?? {};
  const { switches: _was, ...rest } = file;
  return Object.keys(kept).length === 0 ? rest : { ...rest, switches: kept };
};

/**
 * The file after an account's handle changed hands. A switch is a lasting choice made for ONE account, so none is ever
 * handed on to a different one, and nobody ever gets Use automatically from a moved line: a new handle starts clean; a
 * rename keeps the explicit state but writes a Use automatically down to an explicit Ask first; a removed account's
 * goes; a merge keeps Never if either side had it, and writes the kept account's Use automatically down to an explicit
 * Ask first (it now holds sign-ins it was not passed for).
 */
export function repointAccountSwitches(
  file: AccountDefaultsFile,
  changes: readonly AccountDefaultsRepoint[],
): AccountDefaultsFile {
  const kept: Record<string, AccountSwitch> = { ...file.switches };
  for (const change of changes) {
    switch (change.kind) {
      case 'fresh':
      case 'remove':
        delete kept[change.handle];
        break;
      case 'rename': {
        const was = kept[change.from];
        delete kept[change.from];
        if (was !== undefined) kept[change.to] = was === 'auto' ? 'ask-first' : was;
        break;
      }
      case 'merge': {
        const gone = kept[change.from];
        delete kept[change.from];
        const own = kept[change.keep];
        if (gone === 'never') kept[change.keep] = 'never';
        else if (own !== undefined && own !== 'never') kept[change.keep] = 'ask-first';
        break;
      }
    }
  }
  const { switches: _was, ...rest } = file;
  return Object.keys(kept).length === 0 ? rest : { ...rest, switches: kept };
}

/**
 * What a write of the file loosens: every account whose switch IN EFFECT was not `auto` and now is. The comparison is of
 * the reading, not of the entries, so a ferret that deletes an entry or rewrites the file cannot slip one through.
 */
export function accountSwitchDifferences(
  before: AccountDefaultsFile,
  after: AccountDefaultsFile | undefined,
): readonly string[] {
  const handles = new Set([...Object.keys(before.switches ?? {}), ...Object.keys(after?.switches ?? {})]);
  return [...handles]
    .filter(handle => accountSwitchOf(before, handle) !== 'auto' && accountSwitchOf(after, handle) === 'auto')
    .map(handle => `lets ferrets use ${handle} with no ask`);
}
