/**
 * THE HALF NOBODY TYPED. A preset writes the maker's address into every half it makes. When a person then types another address for ONE
 * tool, the other halves still stand at the maker, though nobody asked for that. Such a half RESTS: the login file is
 * not changed, the half is not started and gets no key, and one sentence says why with the way out, a key of its own.
 *
 * Only a login of a maker in the table (`maker-hosts.ts`) is judged. A tool's variables are the shared ones on top AND its half's own,
 * the half's winning, exactly as a launch joins them. A half with no address written is judged at the address its tool then uses
 * ({@link DEFAULT_ADDRESS}). A half rests when it would go to
 *
 *   - the maker, while the login writes an address somewhere that is not the maker's (one that cannot be read is another address), or
 *   - its tool's default that is no host of the maker,
 *
 * unless every secret it names is one no other tool of the login uses: a key of its own is the person's choice, as for OpenCode. The
 * tool a stray address was written for (in its own half, or on top under its own name) is not judged by it: it starts as it always did.
 * Pure.
 */
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { codexKeyVariables } from './codex-provider.ts';
import { holdsAddress } from './maker-address.ts';
import { atMakerHost, hasMaker, makerName } from './maker-hosts.ts';
import type { OpencodeLoginShape } from './opencode-provider.ts';

/** The halves that carry an address of their own, by their key in a login file. OpenCode's carries none and has its own answer. */
const HALVES = ['claude', 'codex', 'copilot'] as const;
export type AddressedHalf = (typeof HALVES)[number];

/** What a person reads for the tool of each half. */
const TOOL: Readonly<Record<AddressedHalf, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
};

/** Where each tool sends its key when its half writes no address. */
const DEFAULT_ADDRESS: Readonly<Record<AddressedHalf, string>> = {
  claude: 'https://api.anthropic.com',
  codex: 'https://api.openai.com',
  copilot: 'https://api.githubcopilot.com',
};

/** The variable each tool reads its address from. Codex's provider, when it has one, wins over it. */
const ADDRESS_VARIABLE: Readonly<Record<AddressedHalf, string>> = {
  claude: 'ANTHROPIC_BASE_URL',
  codex: 'OPENAI_BASE_URL',
  copilot: 'COPILOT_PROVIDER_BASE_URL',
};

/** The first word of the variables on top that are written for one tool. */
const FAMILY: Readonly<Record<AddressedHalf, RegExp>> = {
  claude: /^ANTHROPIC_/u,
  codex: /^OPENAI_/u,
  copilot: /^COPILOT_/u,
};

type Env = Readonly<Record<string, string>>;

/** The half a harness (its plugin key) is started from; `undefined` for a tool with no half of its own address. */
export const halfOfHarness = (harness: string): AddressedHalf | undefined =>
  harness === 'claude-code' ? 'claude' : harness === 'codex' ? 'codex' : harness === 'copilot' ? 'copilot' : undefined;

const written = (env: Env | undefined): readonly (readonly [string, string])[] =>
  Object.entries(env ?? {}).filter(([name, value]) => holdsAddress(name) && value.trim() !== '');

/** The secret NAMES a set of variables spends as a key: an address that is a secret is no key. */
const keysIn = (env: Env): readonly string[] =>
  Object.entries(env).flatMap(([name, value]) => (holdsAddress(name) ? [] : [...secretReferencesIn(value)]));

/** The halves of a login that rest, in the order a person reads them. Empty for every login as Add login makes it. */
export function restingHalves(login: OpencodeLoginShape): readonly AddressedHalf[] {
  if (!hasMaker(login.preset)) return [];
  const halves = HALVES.flatMap(half => {
    const own = login[half];
    return own === undefined ? [] : [{ half, own: own.env ?? {}, env: { ...login.env, ...own.env } }];
  });
  if (halves.length === 0) return [];
  const isMakers = (address: string, env: Env): boolean => atMakerHost(login.preset, address, env);
  const providerOf = (half: AddressedHalf): string =>
    half === 'codex' ? (login.codex?.codexProvider?.baseUrl ?? '').trim() : '';
  // A login of one tool beside a tool half keeps that tool's variables, and its Codex provider, on top.
  const top = [...written(login.env).map(([, address]) => address), login.codexProvider?.baseUrl ?? ''];
  const elsewhere =
    top.some(address => address.trim() !== '' && !isMakers(address, login.env ?? {})) ||
    halves.some(({ half, own, env }) =>
      [...written(own).map(([, address]) => address), providerOf(half)].some(
        address => address !== '' && !isMakers(address, env),
      ),
    );
  return halves.flatMap(({ half, own, env }) => {
    const address = providerOf(half) || (env[ADDRESS_VARIABLE[half]] ?? '').trim();
    const goesTo = address === '' ? DEFAULT_ADDRESS[half] : address;
    const atMaker = isMakers(goesTo, env);
    // It goes where its address was written: the half that was typed.
    if (!atMaker && address !== '') return [];
    if (atMaker && !elsewhere) return [];
    // Codex without a provider sends a key only from its own variables; one under a maker's name stays in its environment, unsent.
    if (half === 'codex' && login.codex?.codexProvider === undefined && codexKeyVariables(env).length === 0) return [];
    const itsOwnStray = [...written(own), ...written(login.env).filter(([name]) => FAMILY[half].test(name))].some(
      ([, value]) => !isMakers(value, env),
    );
    if (itsOwnStray) return [];
    // Without a key there is nothing to keep back; a key of its own, used by no other tool of the login, is a choice.
    const keys = keysIn(env);
    const others = new Set([
      ...keysIn(login.env ?? {}),
      ...halves.filter(other => other.half !== half).flatMap(other => keysIn(other.own)),
    ]);
    return keys.length === 0 || keys.every(name => !others.has(name)) ? [] : [half];
  });
}

/** The one sentence a start on such a half says, with the way out. */
export const restingHalfSentence = (login: OpencodeLoginShape, half: AddressedHalf): string =>
  `${TOOL[half]} uses ${makerName(login.preset)}'s own address, this login uses another one, so it gets no key. To use it there too, give its part a key of its own.`;

/** The login without the halves that rest, for what reads every half at once (the built-in agent). */
export function withoutRestingHalves<Login extends OpencodeLoginShape>(login: Login): Login {
  const resting: readonly string[] = restingHalves(login);
  return resting.length === 0
    ? login
    : (Object.fromEntries(Object.entries(login).filter(([name]) => !resting.includes(name))) as Login);
}

/**
 * The login with the KEY of every resting half taken out, for what a person's own wrapper and the model lists are made from: the half
 * stays (a runtime names it), each of its keys is empty, also one that stands on top. Copilot's half takes no empty key, so it is left out.
 */
export function withRestingKeysTakenOut<Login extends OpencodeLoginShape>(login: Login): Login {
  return restingHalves(login).reduce<Login>((file, half) => {
    if (half === 'copilot') {
      const { copilot: _copilot, ...rest } = file;
      return rest as Login;
    }
    const own = file[half];
    const env = { ...file.env, ...own?.env };
    const emptied = Object.fromEntries(
      Object.entries(env).flatMap(([name, value]) => (secretReferencesIn(value).length === 0 ? [] : [[name, '']])),
    );
    return { ...file, [half]: { ...own, env: { ...own?.env, ...emptied } } };
  }, login);
}
