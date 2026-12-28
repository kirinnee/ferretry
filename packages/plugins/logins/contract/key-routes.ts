/**
 * WHERE A LOGIN'S KEY GOES, read from the login file BY EFFECT (docs: a login's key never goes to a new address without the
 * owner's yes). One pure function owns the rule, so a ferret's write, a hand edit and a staged change are all judged by the same
 * words and there is no way round it by renaming a variable.
 *
 * A login file is read as UNITS: the top level, and each half (`claude:`, `codex:`, `copilot:`, `opencode:`). A unit's places are
 * every way its key may be sent somewhere: the Codex provider's base URL (its `{VARIABLE}`s filled from the unit's own variables,
 * its query parameters), every variable that is an address by its name or its value, and every connection setting that moves a key
 * without being an address (`NODE_OPTIONS`, `HTTPS_PROXY`, …: one name list, in `@ferretry/std`'s `key-address.ts`). Places are
 * compared PAIR by PAIR: a place with the variable that carries it, and a secret with the variable that holds it, never as two
 * sets, so a swap of two hosts or of two keys, a renamed variable and a removed primary address are all seen.
 *
 * A unit holds a key when its file holds a sign-in (the harness's own store or the host's), a token, or a secret reference in
 * its variables. A unit with no key sends nothing, so it asks nothing. A route is judged only against an EARLIER one: the first
 * file of a login asks nothing about its address, unless it is a sign-in's: the person's own sign-in is there before the file is.
 * A unit a file does not write is read as the top level. Pure: no IO, and no secret name or value leaves it in a sentence (a connection setting is named by its variable, never by its value).
 */
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import {
  isBaseAddressName,
  isRemovalHeldVariableName,
  type KeyPlace,
  keyAddressesIn,
  readKeyAddress,
  UNREADABLE_ADDRESS,
  unreadableKeyAddress,
} from '@ferretry/std';
import { PROVIDER_URL_PLACEHOLDER, templatePlaceholders } from './codex-provider.ts';
import { hasTokenShape } from './secret-shape.ts';
import type { LoginFile } from './wire.ts';

type CodexProvider = NonNullable<LoginFile['codexProvider']>;
type Env = Readonly<Record<string, string>>;

/** What a sentence calls the address a program uses when no variable names one. */
const OWN_ADDRESS = 'the program’s own address';

/** The slot of the place a unit has when none of its variables is the program's address. */
const OWN_SLOT = 'own address';

/** The pair name of the key a Codex provider reads from its key variable. */
const PROVIDER_KEY_PAIR = 'provider key';

/** The slot of the Codex provider's base URL. */
const PROVIDER_SLOT = 'provider';

/** The slot of the address a signed-in login names itself. */
const ADDRESS_SLOT = 'address';

/** The slots that say where a unit's key goes in place of the program's own address. */
const isPrimary = (slot: string): boolean => slot === PROVIDER_SLOT || slot === ADDRESS_SLOT || isBaseAddressName(slot);

interface Unit {
  /** By slot: the variable's name, or a fixed word for a place that is no variable. */
  readonly places: ReadonlyMap<string, KeyPlace>;
  readonly keyed: boolean;
  /** Whether a secret reference is in the unit's variables or its token: what a Test or a usage read sends to the preset's host. */
  readonly secret: boolean;
  /** The keys this unit sends, as (variable, secret) pairs (never said in a sentence). */
  readonly pairs: readonly (readonly [string, string])[];
}

/** An address read for a login file: what the std reader gives, with a raw secret by Logins' own rule never said. */
const readAddress = (raw: string, extra: Readonly<Record<string, string>>, slot: string): KeyPlace =>
  readKeyAddress(raw, extra, hasTokenShape, slot);

/** The Codex provider's address: its `{VARIABLE}`s filled from the unit's own variables, left open = unreadable. */
function providerPlace(provider: CodexProvider, env: Env): KeyPlace | undefined {
  const params = provider.queryParams ?? {};
  if (provider.baseUrl === undefined) {
    const names = Object.keys(params).toSorted();
    if (names.length === 0) return undefined;
    return {
      slot: 'provider query',
      identity: `${OWN_ADDRESS}?${names.map(name => `${name}=${params[name]}`).join('&')}`,
      host: OWN_ADDRESS,
      shown: `${OWN_ADDRESS}, query names: ${names.join(', ')} (values hidden)`,
    };
  }
  const open = templatePlaceholders(provider.baseUrl).some(name => {
    const value = env[name];
    return value === undefined || !/^[A-Za-z0-9.-]+$/u.test(value);
  });
  if (open) {
    // A placeholder left open in the PATH does not hide the host: it is read with the placeholder masked. One in the host cannot be read.
    const masked = provider.baseUrl.replace(PROVIDER_URL_PLACEHOLDER, (_all, name: string) =>
      env[name] !== undefined && /^[A-Za-z0-9.-]+$/u.test(env[name]) ? env[name] : '{}',
    );
    const place = readAddress(masked, params, PROVIDER_SLOT);
    return place.host === undefined
      ? unreadableKeyAddress(provider.baseUrl, PROVIDER_SLOT)
      : { ...place, identity: `open:${provider.baseUrl}` };
  }
  return readAddress(
    provider.baseUrl.replace(PROVIDER_URL_PLACEHOLDER, (_, name: string) => env[name] as string),
    params,
    PROVIDER_SLOT,
  );
}

const secretsIn = (value: string | undefined): readonly string[] =>
  value === undefined ? [] : secretReferencesIn(value);

function unitOf(file: LoginFile, env: Env, provider: CodexProvider | undefined, extra: readonly KeyPlace[] = []): Unit {
  // Every variable may send a key (the TOP level is read by every harness); the variable the Codex provider reads its key from is a pair of its own,
  // so moving the provider to another variable is seen too.
  const pairs = [
    ...Object.keys(env).flatMap(name => secretsIn(env[name]).map(secret => [name, secret] as const)),
    ...(provider?.keyVariable === undefined
      ? []
      : secretsIn(env[provider.keyVariable]).map(secret => [PROVIDER_KEY_PAIR, secret] as const)),
    ...secretsIn(file.token).map(secret => ['token', secret] as const),
  ];
  const secret = Object.values(env).some(value => secretsIn(value).length > 0) || file.token !== undefined;
  const own = provider === undefined ? undefined : providerPlace(provider, env);
  const named = file.address === undefined ? [] : [readAddress(file.address, {}, ADDRESS_SLOT)];
  const places = [...(own === undefined ? [] : [own]), ...named, ...keyAddressesIn(env, hasTokenShape), ...extra];
  return {
    places: new Map(places.map(place => [place.slot, place])),
    keyed: file.store !== 'environment' || secret,
    secret,
    pairs,
  };
}

/** OpenCode picks its provider from the variable a key is read from, so each such variable is a place the key may go. */
const PROVIDER_PLACE = 'opencode-provider:';
const providersOf = (env: Env): readonly KeyPlace[] =>
  Object.entries(env).flatMap(([name, value]) =>
    secretsIn(value).length === 0
      ? []
      : [
          {
            slot: `${PROVIDER_PLACE}${name}`,
            identity: `${PROVIDER_PLACE}${name}`,
            host: 'an OpenCode provider',
            shown: 'an OpenCode provider named by its key variable',
          },
        ],
  );

/** The top level's name among the units of a file. */
const TOP = 'login';

/** Every unit of a file, by name: the top level and each half it writes. */
function unitsOf(file: LoginFile): ReadonlyMap<string, Unit> {
  const top = file.env ?? {};
  const half = (env: Env | undefined): Env => ({ ...top, ...env });
  return new Map<string, Unit>([
    [TOP, unitOf(file, top, file.codexProvider)],
    ...(file.claude === undefined
      ? []
      : [['claude', unitOf(file, half(file.claude.env), file.claude.codexProvider)] as const]),
    ...(file.codex === undefined
      ? []
      : [['codex', unitOf(file, half(file.codex.env), file.codex.codexProvider ?? file.codexProvider)] as const]),
    ...(file.copilot === undefined
      ? []
      : [['copilot', unitOf(file, half(file.copilot.env), file.copilot.codexProvider)] as const]),
    ...(file.opencode === undefined
      ? []
      : [
          [
            'opencode',
            unitOf(file, half(file.opencode.env), file.opencode.codexProvider, providersOf(file.opencode.env)),
          ] as const,
        ]),
  ]);
}

/** The place a key goes to when no variable names an address. */
const ownPlace: KeyPlace = { slot: OWN_SLOT, identity: OWN_ADDRESS, host: OWN_ADDRESS, shown: OWN_ADDRESS };

/** The places a unit's key may go: its own, and the program's own address when none of them is its primary address. */
function placesOf(unit: Unit): ReadonlyMap<string, KeyPlace> {
  const primary = [...unit.places.keys()].some(isPrimary);
  return primary ? unit.places : new Map([...unit.places, [OWN_SLOT, ownPlace]]);
}

/** The hosts a unit's key goes to now, said once each (a connection setting is no host). */
const hostsOf = (places: ReadonlyMap<string, KeyPlace>): string =>
  [
    ...new Set(
      [...places.values()].filter(place => place.setting === undefined).map(place => place.host ?? UNREADABLE_ADDRESS),
    ),
  ].join(', ');

/** The sentences for ONE place a key would now go to. Host first, old and new, in full. */
function placeSentences(who: string, now: KeyPlace, before: ReadonlyMap<string, KeyPlace>): readonly string[] {
  if (now.setting !== undefined)
    return [
      `${who} sets the connection setting ${now.setting}, which can send its key somewhere else (the value is not said)`,
    ];
  const was = hostsOf(before);
  if (now.host === undefined) return [`${who} would send its key to ${UNREADABLE_ADDRESS} (now ${was})`];
  // An OpenCode provider is told by its key variable, not by a host: another one is never "the same host".
  const known = now.slot.startsWith(PROVIDER_PLACE)
    ? undefined
    : [...before.values()].find(place => place.setting === undefined && place.host === now.host);
  if (known === undefined)
    return [`${who} would send its key to ${now.host} (now ${was})`, `new address: ${now.shown}`];
  if (known.identity === now.identity)
    return [
      `${who} would send its key to ${now.host} through another variable than before (now ${was})`,
      `address: ${now.shown}`,
    ];
  return [
    `${who} would send its key to the same host (${now.host}) at another address`,
    known.shown === now.shown
      ? `same host, same path, another query value (values hidden); it is ${now.shown}`
      : `now ${now.shown} (before ${known.shown})`,
  ];
}

/** The first file of a login that names an address for a sign-in: a file may name the sign-in this computer already has. */
function firstAddress(who: string, { address }: LoginFile): readonly string[] {
  return address === undefined
    ? []
    : placeSentences(who, readAddress(address, {}, ADDRESS_SLOT), new Map([[OWN_SLOT, ownPlace]]));
}

/**
 * What would send a login's key somewhere it did not go before: a new, moved, renamed or removed place (a removed primary address
 * is the program's own address, which is new too), another secret on a variable (or the same one on another variable), a
 * connection setting that is new or changed, or another `preset` on a login that holds a key. The units of BOTH files are walked:
 * a half one of them does not write reads as its top level. Empty for the first file of a login that names no address of its own (`firstAddress`), and for any
 * change that moves no key (a label, a model, a variable no address uses).
 */
export function keyRouteSentences(
  who: string,
  before: LoginFile | undefined,
  after: LoginFile | undefined,
): readonly string[] {
  if (after === undefined) return [];
  if (before === undefined) return firstAddress(who, after);
  const was = unitsOf(before);
  const now = unitsOf(after);
  const names = new Set([...was.keys(), ...now.keys()]);
  const sentences = [...names].flatMap(name => {
    const unit = now.get(name) ?? (now.get(TOP) as Unit);
    if (!unit.keyed) return [];
    const earlier = was.get(name) ?? (was.get(TOP) as Unit);
    // A login that sent no key before sends this one to every address it already names: a key newly given to it is judged against the
    // program's own address alone.
    const old = earlier.keyed ? placesOf(earlier) : new Map([[OWN_SLOT, ownPlace]]);
    const fresh = [...placesOf(unit).values()].filter(place => old.get(place.slot)?.identity !== place.identity);
    // Taken AWAY: a base address (the key then goes to the program's own address, whatever else stays), or a proxy, socket or
    // `CLAUDE_CODE_USE_*` variable (without `NO_PROXY` the key goes through the proxy again). A last base address is the own
    // address, said by the place above.
    const here = placesOf(unit);
    const gone = [...old.keys()].filter(slot => !here.has(slot) && slot !== OWN_SLOT);
    const dropped = gone.flatMap(slot =>
      isPrimary(slot)
        ? [
            `${who} removes ${slot === PROVIDER_SLOT ? 'its provider address' : slot === ADDRESS_SLOT ? 'its address' : slot}, so its key goes to the program’s own address`,
          ]
        : isRemovalHeldVariableName(slot)
          ? [`${who} removes ${slot}, so its key may go another way than before`]
          : [],
    );
    const said = fresh.filter(place => place.slot !== OWN_SLOT || dropped.length === 0);
    if (said.length + dropped.length > 0)
      return [...said.flatMap(place => placeSentences(who, place, old)), ...dropped];
    // Another key on a variable that held one, or a secret the unit did not hold at all. A variable newly given a secret the unit already
    // sent sends the same key to the same places.
    const had = new Set(earlier.pairs.map(([variable, secret]) => `${variable}\u0000${secret}`));
    const heldVariables = new Set(earlier.pairs.map(([variable]) => variable));
    const heldSecrets = new Set(earlier.pairs.map(([, secret]) => secret));
    // A secret already sent, put on ANOTHER PROGRAM's variable (`OPENAI_API_KEY` beside `ANTHROPIC_AUTH_TOKEN`), goes to another company.
    const family = (variable: string): string => variable.split('_')[0] ?? variable;
    const heldFamilies = new Set(earlier.pairs.map(([variable, secret]) => `${family(variable)}\u0000${secret}`));
    const added = unit.pairs.filter(([variable, secret]) => !had.has(`${variable}\u0000${secret}`));
    const another = added.some(([variable, secret]) => heldVariables.has(variable) || !heldSecrets.has(secret));
    // The SAME key given to another program's variable: it is not another key, it goes to another program.
    const elsewhere = added
      .filter(([variable, secret]) => !heldVariables.has(variable) && heldSecrets.has(secret))
      .filter(([variable, secret]) => !heldFamilies.has(`${family(variable)}\u0000${secret}`))
      .map(([variable]) => `${who} would also give its key to another program (${variable})`);
    return [
      ...(another
        ? [`${who} would send another key to ${hostsOf(placesOf(unit))} (the secret is not named here)`]
        : []),
      ...elsewhere,
    ];
  });
  const sends = [...now.values()].some(unit => unit.secret);
  if (sends && before.preset !== after.preset) {
    sentences.push(
      `${who} changes its preset from ${before.preset ?? 'none'} to ${after.preset ?? 'none'}, so its key goes to the host that preset names`,
    );
  }
  return [...new Set(sentences)];
}
