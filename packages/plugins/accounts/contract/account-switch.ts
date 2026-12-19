import { type AccountDefaultsFile, type AccountDefaultsRepoint, accountDefaultLines } from './routes/accounts.ts';
import { type AccountId, type AccountSwitch } from './wire.ts';

/**
 * THE ACCOUNT SWITCH AS PURE FUNCTIONS (W1-10; owner ruling 17 Dec, docs/input-requests.md "The account switch").
 * Nothing here reads a store or a clock: the caller hands in the file and gets the file, or a sentence, back.
 *
 * - {@link accountSwitchOf}: the switch in effect. The owner's own entry wins; with none, an account the owner already
 *   marked "always use" (a default line names it) reads as Use automatically, and any other as Ask first. That is the
 *   UPGRADE STEP: nothing is written, so a machine upgraded from the old setting keeps what its owner already proved
 *   with a passkey and asks nothing again, and every other account stays on the safe side.
 * - Turning an account to `auto` is the loosening ({@link accountSwitchDifferences}); turning it down never is.
 */

/** Whether a defaults line names `handle`: the old "always use", which the upgrade reads as Use automatically. */
const namedByDefault = (file: AccountDefaultsFile, handle: AccountId): boolean =>
  accountDefaultLines(file).some(line => line.account === handle);

/** The switch in effect for `handle`: the owner's entry, else the upgrade reading. */
export const accountSwitchOf = (file: AccountDefaultsFile | undefined, handle: AccountId): AccountSwitch =>
  file?.switches?.[handle] ?? (file !== undefined && namedByDefault(file, handle) ? 'auto' : 'ask-first');

/** Every account's switch in effect, by handle. */
export const accountSwitchesOf = (
  file: AccountDefaultsFile | undefined,
  handles: readonly AccountId[],
): Readonly<Record<AccountId, AccountSwitch>> =>
  Object.fromEntries(handles.map(handle => [handle, accountSwitchOf(file, handle)]));

/** The file after the owner sets `handle` to `value`. Always an entry of its own, so it beats the upgrade reading. */
export const withAccountSwitch = (
  file: AccountDefaultsFile,
  handle: AccountId,
  value: AccountSwitch,
): AccountDefaultsFile => ({ ...file, switches: { ...file.switches, [handle]: value } });

/** The file with the owner's entry for `handle` gone, so the switch reads as the rule or the upgrade reading says. */
export const withoutAccountSwitch = (file: AccountDefaultsFile, handle: AccountId): AccountDefaultsFile => {
  const { [handle]: _gone, ...kept } = file.switches ?? {};
  const { switches: _was, ...rest } = file;
  return Object.keys(kept).length === 0 ? rest : { ...rest, switches: kept };
};

/**
 * The file after an account's handle changed hands. A switch is a lasting choice made for ONE account, so none is ever
 * handed on to a different one: a new handle starts clean; a rename keeps Never and Ask first but a Use automatically
 * pauses (the account is not the one the owner passed with a passkey); a removed account's goes; a merge keeps
 * Never if either side had it, and pauses a Use automatically (the kept account now holds sign-ins it was not passed for).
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
        if (was !== undefined && was !== 'auto') kept[change.to] = was;
        break;
      }
      case 'merge': {
        const gone = kept[change.from];
        delete kept[change.from];
        if (gone === 'never') kept[change.keep] = 'never';
        else if (kept[change.keep] === 'auto') delete kept[change.keep];
        break;
      }
    }
  }
  const { switches: _was, ...rest } = file;
  return Object.keys(kept).length === 0 ? rest : { ...rest, switches: kept };
}

/**
 * What a write of the file loosens: an account the owner's own entries now say `auto` that did not before. The upgrade
 * reading is no entry, so a default line following a rename is never taken for it.
 */
export function accountSwitchDifferences(
  before: Pick<AccountDefaultsFile, 'switches'>,
  after: Pick<AccountDefaultsFile, 'switches'> | undefined,
): readonly string[] {
  return Object.entries(after?.switches ?? {})
    .filter(([handle, value]) => value === 'auto' && before.switches?.[handle] !== 'auto')
    .map(([handle]) => `lets ferrets use ${handle} with no ask`);
}
