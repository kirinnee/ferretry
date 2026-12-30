/**
 * ONE ADDRESS, ONE KEY, for a runtime: what of its profile does not count beside its login (the harness owns the names, `KitOnePair`),
 * for its home, its launch file and its page. The profile itself is never changed.
 */
import { type LoginStanding, placeOfStore, type StoreKind } from '@ferretry/plugin-logins/contract';
import type { KitOnePair, RuntimesHarnessKit } from '../../../contract/index.ts';
import type { HarnessKind } from '../manifest.ts';
import { deepMergeSettings, type SettingsObject } from '../settings.ts';
import { credentialHalf } from './halves.ts';
import type { FlagContribution, ResolvedProfile } from './layering.ts';
import type { Credential } from './schema.ts';

/** What the rule says of one runtime. */
export interface BesideLogin extends LoginStanding {
  /** The names of the profile that do not count, in name order. */
  readonly leftOut: readonly string[];
}

/** Where the runtime's login sends its key by itself: what a sign-in's store holds decides, as it does for a ferret. */
function credentialStanding(
  credential: Credential,
  harness: HarnessKind,
  pair: KitOnePair,
  kind: StoreKind,
): LoginStanding {
  if (credential.address !== undefined) return { place: 'own-address', address: credential.address };
  if (credential.store !== 'environment') return { place: placeOfStore(kind) };
  const half = credentialHalf(credential, harness);
  return { place: pair.place({ env: half?.env ?? {}, hasProvider: half?.codexProvider !== undefined }) };
}

/** The flags that are still there, each with the layer that added it: `words` is `flags` with some taken out. */
function keptFlags(flags: readonly FlagContribution[], words: readonly string[]): readonly FlagContribution[] {
  let at = 0;
  return flags.filter(({ flag }) => {
    if (flag !== words[at]) return false;
    at += 1;
    return true;
  });
}

/** The lines that send a signed-in login to the address it names itself. */
const goingTo = (pair: KitOnePair, { address }: LoginStanding): SettingsObject =>
  address === undefined ? {} : (pair.goTo(address) as SettingsObject);

/** What the store of a login holds, from the words Logins gave; a build wired without them knows an account only. */
export const kindOfLogin = (kinds: Readonly<Record<string, StoreKind>> | undefined, login: string): StoreKind =>
  kinds === undefined ? 'account' : (kinds[login] ?? 'unclear');

const itemOf = ({ settings, flags }: ResolvedProfile) => ({
  settings: settings.value,
  flags: flags.map(({ flag }) => flag),
});

/** Whether the store could not be read and the answer hangs on it: such a runtime is not started. */
export const isInDoubt = (resolved: ResolvedProfile, beside: BesideLogin | undefined, pair: KitOnePair | undefined) =>
  beside?.place === 'unclear' && pair?.dependsOnStore(itemOf(resolved)) === true;

/** The profile as this runtime runs it, and what was left out. A harness with no such rule takes the profile as it is. */
export function besideLogin(
  resolved: ResolvedProfile,
  credential: Credential,
  kit: RuntimesHarnessKit | undefined,
  kind: StoreKind,
): { readonly resolved: ResolvedProfile; readonly beside?: BesideLogin } {
  const pair = kit?.onePair;
  if (pair === undefined) return { resolved };
  const standing = credentialStanding(credential, resolved.harness, pair, kind);
  const item = itemOf(resolved);
  const leftOut = pair.leftOut(item, standing.place);
  const beside = { ...standing, leftOut };
  if (leftOut.length === 0 && standing.address === undefined) return { resolved, beside };
  const kept = pair.without(item, leftOut);
  return {
    resolved: {
      ...resolved,
      settings: {
        ...resolved.settings,
        value: deepMergeSettings(kept.settings as SettingsObject, goingTo(pair, standing)),
      },
      flags: keptFlags(resolved.flags, kept.flags ?? []),
    },
    beside,
  };
}

/**
 * When a launch file has Ferretry settle the home before it starts the tool, as a ferret's home is settled at each start: `always` where
 * what the login's store holds decides about the profile, else when the home's own file names a place (one of `words`) the profile does
 * not, and whenever a publish left something waiting (`WAITING_MARK`).
 */
export type SettleFirst = { readonly when: 'always' } | { readonly when: 'asked'; readonly words: readonly string[] };

export function settleFirst(
  profile: ResolvedProfile,
  credential: Credential,
  kit: RuntimesHarnessKit | undefined,
): SettleFirst | undefined {
  const pair = kit?.onePair;
  if (pair === undefined) return undefined;
  const item = itemOf(profile);
  // Its variables, or the address it names itself, go before whatever the home's file says.
  if (credential.store === 'environment' || credential.address !== undefined) return { when: 'asked', words: [] };
  if (pair.dependsOnStore(item)) return { when: 'always' };
  return { when: 'asked', words: Object.keys(pair.lines(item.settings)).length > 0 ? [] : pair.words };
}

/** What the rule needs where a home's settings file is written over what stands there. Data: the harness's own part is asked at the write. */
export interface HomePair extends LoginStanding {
  readonly harness: HarnessKind;
  /** The runtime's home, and its launch file. */
  readonly home: string;
  readonly wrapper: string;
  /** The runtime's launch flags: a provider chosen there belongs to the document's. */
  readonly flags: readonly string[];
}

/** {@link HomePair} of one runtime. */
export const homePairOf = (
  at: Pick<HomePair, 'harness' | 'home' | 'wrapper'>,
  { leftOut: _said, ...standing }: BesideLogin,
  { flags }: ResolvedProfile,
): HomePair => ({ ...at, ...standing, flags: flags.map(({ flag }) => flag) });

/** What an apply did with the lines of a home that name a place or bring a key and are not in the profile. */
export interface HomeLines {
  readonly takenOut: readonly string[];
  /** Still there: nobody can say who wrote them. */
  readonly kept: readonly string[];
  /** Where the file lies as it was before lines were taken out. */
  readonly copy?: string;
  /** What the profile says now waits: a window is open there, or nobody can tell what the login is signed in with. */
  readonly waits?: 'window' | 'doubt';
}

/** The mark in a home whose lines wait: its launch file has them settled first. */
export const waitingMarkOf = (home: string): string => `${home}/.fy/settle-first`;

/**
 * The settings a home gets: `merged` is what stands there with the plan over it. A line an earlier apply wrote (`wrote` says so) and
 * the plan no longer has goes, and so does every line that does not count beside this login, whoever wrote it: a home never sends a
 * login's key to another place. Any other line that is not the plan's stays and is named.
 *
 * MEASURED on Claude Code 2.1.358: it reads the file again while it runs. An address that comes into it takes the open window's account
 * there, and a key that leaves with its address leaves the address in the window. So a file with such lines before or after (`holdsPair`)
 * is not touched while a window runs, and none at all where the store decides and nobody can tell (`doubt`).
 */
export function homeBesideLogin(
  pair: KitOnePair,
  home: HomePair,
  sources: { readonly standing: SettingsObject; readonly planned: SettingsObject; readonly merged: SettingsObject },
  wrote: (name: string, value: unknown) => boolean,
): {
  readonly doubt: boolean;
  readonly holdsPair: boolean;
  readonly settings: SettingsObject;
  readonly planned: Readonly<Record<string, unknown>>;
  readonly lines: HomeLines;
} {
  const planned = pair.lines(sources.planned);
  const old = Object.entries(pair.lines(sources.standing))
    .filter(([name, value]) => !(name in planned) && wrote(name, value))
    .map(([name]) => name);
  const cleared = pair.without({ settings: sources.merged }, old).settings;
  const item = { settings: cleared, flags: [...home.flags] };
  const beside = pair.leftOut(item, home.place);
  const settings = deepMergeSettings(
    pair.without({ settings: cleared }, beside).settings as SettingsObject,
    goingTo(pair, home),
  );
  const next = pair.lines(settings);
  const kept = Object.keys(next).filter(name => !(name in planned));
  return {
    doubt: home.place === 'unclear' && pair.dependsOnStore(item),
    holdsPair: Object.keys(next).length + Object.keys(pair.lines(sources.standing)).length > 0,
    settings,
    planned,
    lines: { takenOut: beside.filter(name => !(name in planned)), kept },
  };
}
