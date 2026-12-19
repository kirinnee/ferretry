import { type AccountDefaultsFile, type AccountDefaultsRepoint, accountDefaultLines } from './routes/accounts.ts';
import { type AccountId, type AccountSwitch } from './wire.ts';

/** The one-factor warning, in the owner's words (design page "Code seeds: two factors become one"). */
export const ONE_FACTOR_WARNING = 'Codes are made here: one factor.';

/**
 * THE ACCOUNT SWITCH AS PURE FUNCTIONS (W1-10; owner ruling 17 Dec, docs/input-requests.md "The account switch").
 * Nothing here reads a store or a clock: the caller hands in the file and gets the file, or a sentence, back.
 *
 * - {@link accountSwitchOf}: the switch in effect. It is the owner's entry and nothing else: no entry reads as Ask
 *   first. A default line grants NOTHING by itself, so removing an entry or moving a line can never produce Use
 *   automatically. An account the owner had already marked "always use" before this switch existed is carried over ONCE
 *   by {@link upgradedSwitches}, which writes the explicit entry (boot step, guarded by a marker in `state/`).
 * - Turning an account to `auto` is the loosening ({@link accountSwitchDifferences}); turning it down never is.
 */

/** The switch in effect for `handle`: the owner's entry, else Ask first. */
export const accountSwitchOf = (file: AccountDefaultsFile | undefined, handle: AccountId): AccountSwitch =>
  file?.switches?.[handle] ?? 'ask-first';

/**
 * Whether Use automatically for `handle` also lets Ferretry type the codes its saved seeds make (W1-19). It reads as on
 * only beside `auto`, so a pin left in the file by hand never outlives the switch it belongs to.
 */
export const accountCodesHereOf = (file: AccountDefaultsFile | undefined, handle: AccountId): boolean =>
  accountSwitchOf(file, handle) === 'auto' && file?.codesHere?.[handle] === true;

/** Every account's "codes made here" reading, by handle. */
export const accountCodesHereReading = (
  file: AccountDefaultsFile | undefined,
  handles: readonly AccountId[],
): Readonly<Record<AccountId, boolean>> =>
  Object.fromEntries(handles.map(handle => [handle, accountCodesHereOf(file, handle)]));

/** Every account's switch in effect, by handle. */
export const accountSwitchesOf = (
  file: AccountDefaultsFile | undefined,
  handles: readonly AccountId[],
): Readonly<Record<AccountId, AccountSwitch>> =>
  Object.fromEntries(handles.map(handle => [handle, accountSwitchOf(file, handle)]));

/**
 * The file after the owner sets `handle` to `value`. Every change drops the handle's "codes made here" pin, so turning
 * Use automatically on always starts with the pin off: a pin planted while the account was on Ask first can never ride in
 * on the switch's own passkey (the pin has its own).
 */
export const withAccountSwitch = (
  file: AccountDefaultsFile,
  handle: AccountId,
  value: AccountSwitch,
): AccountDefaultsFile => withoutCodesHere({ ...file, switches: { ...file.switches, [handle]: value } }, [handle]);

/** The file without the "codes made here" pin of each of `handles`, and no empty map left behind. */
const withoutCodesHere = (file: AccountDefaultsFile, handles: readonly AccountId[]): AccountDefaultsFile => {
  if (file.codesHere === undefined || handles.every(handle => file.codesHere?.[handle] === undefined)) return file;
  const kept = Object.fromEntries(Object.entries(file.codesHere).filter(([handle]) => !handles.includes(handle)));
  const { codesHere: _was, ...rest } = file;
  return Object.keys(kept).length === 0 ? rest : { ...rest, codesHere: kept as Record<string, true> };
};

/** The file after the owner turns "codes made here" on or off for `handle`. */
export const withAccountCodesHere = (file: AccountDefaultsFile, handle: AccountId, on: boolean): AccountDefaultsFile =>
  on ? { ...file, codesHere: { ...file.codesHere, [handle]: true } } : withoutCodesHere(file, [handle]);

/**
 * The accounts a default line names that have no entry of their own: what the one-time upgrade turns to Use
 * automatically (the owner proved each line with a passkey when they marked it "always use").
 */
export const accountsToUpgrade = (file: AccountDefaultsFile): readonly AccountId[] => [
  ...new Set(
    accountDefaultLines(file)
      .map(line => line.account)
      .filter(handle => file.switches?.[handle] === undefined),
  ),
];

/** The file after the one-time upgrade: an explicit `auto` for each account {@link accountsToUpgrade} names. */
export const upgradedSwitches = (file: AccountDefaultsFile): AccountDefaultsFile => {
  const handles = accountsToUpgrade(file);
  return handles.length === 0
    ? file
    : {
        ...file,
        switches: { ...file.switches, ...Object.fromEntries(handles.map(handle => [handle, 'auto' as const])) },
      };
};

/**
 * The accounts the upgrade is turning to `auto` RIGHT NOW. An upgrade carries over a choice the owner already proved, so
 * it is no new loosening; the judge skips exactly these handles, for the one write, like a line that only follows a rename.
 */
const upgrading: AccountId[] = [];

/** Announces `handles` as the upgrade's, until the returned release runs. */
export function announceUpgradedSwitches(handles: readonly AccountId[]): () => void {
  const mine = [...handles];
  upgrading.push(...mine);
  return () => {
    for (const handle of mine) upgrading.splice(upgrading.indexOf(handle), 1);
  };
}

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
  const { switches: _was, ...rest } = withoutCodesHere(
    file,
    changes.flatMap(change =>
      change.kind === 'merge' || change.kind === 'rename'
        ? [change.from, change.kind === 'merge' ? change.keep : change.to]
        : [change.handle],
    ),
  );
  return Object.keys(kept).length === 0 ? rest : { ...rest, switches: kept };
}

/**
 * What a write of the file loosens: every account whose switch IN EFFECT was not `auto` and now is. The comparison is of
 * the reading, not of the entries, so a ferret that deletes an entry or rewrites the file cannot slip one through; the
 * accounts of an announced upgrade are the only ones skipped.
 */
export function accountSwitchDifferences(
  before: AccountDefaultsFile,
  after: AccountDefaultsFile | undefined,
): readonly string[] {
  const handles = new Set([
    ...Object.keys(before.switches ?? {}),
    ...Object.keys(after?.switches ?? {}),
    ...Object.keys(before.codesHere ?? {}),
    ...Object.keys(after?.codesHere ?? {}),
  ]);
  return [...handles].flatMap(handle => [
    ...(accountSwitchOf(before, handle) !== 'auto' &&
    accountSwitchOf(after, handle) === 'auto' &&
    !upgrading.includes(handle)
      ? [`lets ferrets use ${handle} with no ask`]
      : []),
    // The RAW pin counts too: one planted under Ask first reads as off, but must not come alive on the switch's proof.
    ...((!accountCodesHereOf(before, handle) && accountCodesHereOf(after, handle)) ||
    (before.codesHere?.[handle] !== true && after?.codesHere?.[handle] === true)
      ? [`lets ferrets finish a sign-in to ${handle} with codes made here`]
      : []),
  ]);
}
