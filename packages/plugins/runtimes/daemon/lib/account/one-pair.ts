/**
 * ONE ADDRESS, ONE KEY, for a runtime: what of its profile does not count beside its login (the harness owns the names, `KitOnePair`),
 * for its home, its launch file and its page. The profile itself is never changed.
 */
import type { LoginStanding } from '@ferretry/plugin-logins/contract';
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

/** Where the runtime's login sends its key by itself. */
function credentialStanding(credential: Credential, harness: HarnessKind, pair: KitOnePair): LoginStanding {
  if (credential.address !== undefined) return { place: 'own-address', address: credential.address };
  if (credential.store !== 'environment') return { place: 'signed-in' };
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

/** The profile as this runtime runs it, and what was left out. A harness with no such rule takes the profile as it is. */
export function besideLogin(
  resolved: ResolvedProfile,
  credential: Credential,
  kit: RuntimesHarnessKit | undefined,
): { readonly resolved: ResolvedProfile; readonly beside?: BesideLogin } {
  const pair = kit?.onePair;
  if (pair === undefined) return { resolved };
  const standing = credentialStanding(credential, resolved.harness, pair);
  const item = { settings: resolved.settings.value, flags: resolved.flags.map(({ flag }) => flag) };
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

/** What the rule needs where a home's settings file is written over what stands there. Data: the harness's own part is asked at the write. */
export interface HomePair extends LoginStanding {
  readonly harness: HarnessKind;
  /** The runtime's launch flags: a provider chosen there belongs to the document's. */
  readonly flags: readonly string[];
}

/** {@link HomePair} of one runtime. */
export const homePairOf = (
  harness: HarnessKind,
  { leftOut: _said, ...standing }: BesideLogin,
  { flags }: ResolvedProfile,
): HomePair => ({ harness, ...standing, flags: flags.map(({ flag }) => flag) });

/** What an apply did with the lines of a home that name a place or bring a key and are not in the profile. */
export interface HomeLines {
  readonly takenOut: readonly string[];
  /** Still there: nobody can say who wrote them. */
  readonly kept: readonly string[];
  /** Where the file lies as it was before lines were taken out. */
  readonly copy?: string;
}

/**
 * The settings a home gets: `merged` is what stands there with the plan over it. A line an earlier apply wrote (`wrote` says so) and
 * the plan no longer has goes, and so does every line that does not count beside this login, whoever wrote it: a home never sends a
 * login's key to another place. Any other line that is not the plan's stays and is named.
 */
export function homeBesideLogin(
  pair: KitOnePair,
  home: HomePair,
  sources: { readonly standing: SettingsObject; readonly planned: SettingsObject; readonly merged: SettingsObject },
  wrote: (name: string, value: unknown) => boolean,
): {
  readonly settings: SettingsObject;
  readonly planned: Readonly<Record<string, unknown>>;
  readonly lines: HomeLines;
} {
  const planned = pair.lines(sources.planned);
  const old = Object.entries(pair.lines(sources.standing))
    .filter(([name, value]) => !(name in planned) && wrote(name, value))
    .map(([name]) => name);
  const cleared = pair.without({ settings: sources.merged }, old).settings;
  const beside = pair.leftOut({ settings: cleared, flags: [...home.flags] }, home.place);
  const settings = deepMergeSettings(
    pair.without({ settings: cleared }, beside).settings as SettingsObject,
    goingTo(pair, home),
  );
  const kept = Object.keys(pair.lines(settings)).filter(name => !(name in planned));
  return { settings, planned, lines: { takenOut: beside.filter(name => !(name in planned)), kept } };
}
