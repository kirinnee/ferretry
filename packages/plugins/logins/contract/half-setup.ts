/**
 * THE PRESS THAT SETS UP A HALF NOBODY TYPED (`resting-halves.ts` says which halves rest and why). A person chooses one of two things for
 * ONE tool: the same key at an address of the tool's own, or a key of its own at the maker. This makes the login that choice stands for;
 * whether it may be written is judged on the result, by the same rule that made the half rest. Nothing is guessed: an address is only
 * ever the one typed, or the maker's own. Pure.
 */
import { SecretNameSchema, secretReference, type SecretName } from '@ferretry/core-vault/contract';
import { NonEmptyStringSchema } from '@ferretry/std';
import { z } from 'zod';
import { hostOfAddress, plainValuesOf } from './maker-address.ts';
import { makerName } from './maker-hosts.ts';
import type { OpencodeLoginShape } from './opencode-provider.ts';
import {
  ADDRESS_VARIABLE,
  type AddressedHalf,
  AddressedHalfSchema,
  HALF_TOOL,
  type HalfGiven,
  halfGiven,
  restingHalfSentence,
  restingHalves,
} from './resting-halves.ts';

/** What the person chose for the half. `keys` are the secret names they were shown: a login that changed since is not written. */
export const HalfChoiceSchema = z.union([
  z.strictObject({ address: NonEmptyStringSchema.max(512), keys: z.array(SecretNameSchema).min(1).readonly() }),
  /** `fresh`: a new key, sent with the APPLY and stored under this name in the same act; a name the store holds is refused. */
  z.strictObject({ secret: SecretNameSchema, fresh: z.literal(true).optional() }),
]);
export type HalfChoice = z.infer<typeof HalfChoiceSchema>;

/** One tool that gets no key from the login, as its page shows it. */
export const RestingHalfSchema = z.strictObject({
  half: AddressedHalfSchema,
  /** "Codex". */
  tool: NonEmptyStringSchema,
  /** "DeepSeek". */
  maker: NonEmptyStringSchema,
  /** Why it gets none, and the way out. */
  sentence: NonEmptyStringSchema,
  /** The secret names it would send. */
  keys: z.array(SecretNameSchema).min(1).readonly(),
  /** Where a key of its own goes: the maker's host, or the maker's name when no address says it. */
  place: NonEmptyStringSchema,
});
export type RestingHalf = z.infer<typeof RestingHalfSchema>;

/** The address the maker's preset writes for a half; `undefined` when it writes none. */
export type MakerAddress = (half: AddressedHalf) => string | undefined;

/** Where the half goes with a key of its own: the address it has, a cloud's, or the maker's own where it has none. */
const makersOwn = (given: HalfGiven, half: AddressedHalf, address: MakerAddress): string | undefined =>
  given.address ?? (given.cloud ? undefined : address(half));

/** Where the half's key goes: the host, or the maker's name when no address says it (a cloud's switch). */
export function halfPlace(login: OpencodeLoginShape, half: AddressedHalf, address: MakerAddress): string {
  const given = halfGiven(login, half);
  const at = makersOwn(given, half, address);
  const plain = plainValuesOf(
    Object.entries(given.env).map(([name, value]) => ({ name, kind: 'plain' as const, value })),
  );
  return (at === undefined ? undefined : hostOfAddress(at, plain)) ?? makerName(login.preset);
}

/** Every tool of the login that rests, in the order a person reads them. */
export const restingParts = (login: OpencodeLoginShape, address: MakerAddress): readonly RestingHalf[] =>
  restingHalves(login).map(half => ({
    half,
    tool: HALF_TOOL[half],
    maker: makerName(login.preset),
    sentence: restingHalfSentence(login, half),
    keys: halfGiven(login, half).keys as readonly SecretName[],
    place: halfPlace(login, half, address),
  }));

/** The half as the choice makes it, whole: address and key together. A string is the sentence it cannot be made for. */
export function halfSetUp<Login extends OpencodeLoginShape>(
  login: Login,
  half: AddressedHalf,
  choice: HalfChoice,
  address: MakerAddress,
): NonNullable<Login[AddressedHalf]> | string {
  const given = halfGiven(login, half);
  const own = login[half];
  if ('address' in choice) {
    if ([...choice.keys].toSorted().join() !== [...given.keys].toSorted().join())
      return 'this login changed since you looked at it; open it again and choose once more';
    if (given.cloud)
      return `${HALF_TOOL[half]} goes to ${makerName(login.preset)} by a switch, so an address changes nothing. Give its part a key of its own.`;
  }
  const to = 'address' in choice ? choice.address.trim() : makersOwn(given, half, address);
  if (to === undefined && !given.cloud)
    return `Ferretry does not know ${makerName(login.preset)}'s own address for ${HALF_TOOL[half]}; write its part in the login's file`;
  const provider = half === 'codex' ? login.codex?.codexProvider : undefined;
  const written = to === undefined || to === given.address ? {} : { [ADDRESS_VARIABLE[half]]: to };
  const keys =
    'secret' in choice
      ? Object.fromEntries(
          given.keyVariables
            .filter(name => /\$\{secret:/u.test(given.env[name] ?? ''))
            .map(name => [name, secretReference(choice.secret)]),
        )
      : {};
  return {
    ...own,
    ...(provider === undefined || to === undefined
      ? { env: { ...own?.env, ...written, ...keys } }
      : { env: { ...own?.env, ...keys }, codexProvider: { ...provider, baseUrl: to } }),
  } as NonNullable<Login[AddressedHalf]>;
}

/** The secret names this plugin writes by itself (a Claude 1-year token). The manifest declares them, and no key a person brings gets one. */
export const OWN_SECRET_NAMES = 'CLAUDE_TOKEN_[A-Z0-9_]+';

/** The number behind a name. */
const NUMBERED = /_[1-9]\d{0,3}$/u;
const stemOf = (name: string): string => name.replace(NUMBERED, '');

/**
 * Whether a new key for the half may be stored under `name`: the name of a key the half shares, with a number behind it
 * (`DEEPSEEK_API_KEY_2`), and none this plugin writes by itself.
 */
export const mayNameNewKey = (login: OpencodeLoginShape, half: AddressedHalf, name: string): boolean =>
  !new RegExp(`^(?:${OWN_SECRET_NAMES})$`, 'u').test(name) &&
  NUMBERED.test(name) &&
  halfGiven(login, half).keys.some(key => stemOf(key) === stemOf(name));

/** The name a new key gets: the shared key's, with the first free number behind it (`DEEPSEEK_API_KEY_2`, then `_3`, never `_2_2`). */
export const newKeyName = (key: string, taken: ReadonlySet<string>): string => {
  const stem = stemOf(key);
  for (let number = 2; ; number += 1) if (!taken.has(`${stem}_${String(number)}`)) return `${stem}_${String(number)}`;
};

/** The words of the second choice. */
export const ownKeyChoice = (maker: string): string => `At ${maker}, with a key of its own`;

/** Why the shared key is not sent to the maker's own address, and what to do here. */
export const makersAddressSentence = (maker: string): string =>
  `That is ${maker}'s own address, and this key belongs to another one. Choose "${ownKeyChoice(maker)}".`;

/** What the half sends and where, in the words that stand beside Save and in the change's preview. */
export const halfSendsSentence = (tool: string, key: string, place: string): string =>
  `${tool} will send ${key} to ${place}. The rest of this login stays as it is.`;
