/**
 * THE HALF NOBODY TYPED. A preset writes the maker's address into every half it makes. When a person then types another address for ONE
 * tool, the other halves still stand at the maker, though nobody asked for that. Such a half RESTS: the login file is not changed, the
 * half is not started and gets no key, and one sentence says why with the way out, a key of its own.
 *
 * Only a login of a maker in the table (`maker-hosts.ts`) is judged. A tool's variables are the shared ones on top AND its half's own,
 * the half's winning, exactly as a launch joins them, and of those only the ones the tool sends as its key count: a token on top for the
 * commands a ferret runs decides nothing. An address counts by its name (`holdsAddress`); one that cannot be read is another address.
 *
 *   - A half with an address that is not the maker's is the one that was typed: it starts, and its key is a key that went ELSEWHERE.
 *   - An address on top belongs to the tool its name begins with. When the login has no half of that tool, or the name is the maker's
 *     own, it speaks for the whole login: every key two tools share went elsewhere.
 *   - Any other half rests when its key is one that went elsewhere.
 *   - A half with no address written is judged at the address its tool then uses ({@link DEFAULT_ADDRESS}): when that is no host of the
 *     maker it rests if its key is also another tool's.
 *
 * So a key of its own never rests: it is the person's choice, as for OpenCode. Pure.
 */
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import { codexKeyVariables } from './codex-provider.ts';
import { atMakerHost, hasMaker, holdsAddress, makerName } from './maker-hosts.ts';
import { opencodeAddressChanged, type OpencodeLoginShape } from './opencode-provider.ts';

/** The halves that carry an address of their own, by their key in a login file. OpenCode's carries none and has its own answer. */
const HALVES = ['claude', 'codex', 'copilot'] as const;
export type AddressedHalf = (typeof HALVES)[number];
export const AddressedHalfSchema = z.enum(HALVES);

/** What a person reads for the tool of each half. */
export const HALF_TOOL: Readonly<Record<AddressedHalf, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
};

/** The plugin key of the harness each half starts. */
const HARNESS_OF: Readonly<Record<AddressedHalf, string>> = {
  claude: 'claude-code',
  codex: 'codex',
  copilot: 'copilot',
};

/** Where each tool sends its key when its half writes no address. */
const DEFAULT_ADDRESS: Readonly<Record<AddressedHalf, string>> = {
  claude: 'https://api.anthropic.com',
  codex: 'https://api.openai.com',
  copilot: 'https://api.githubcopilot.com',
};

/** The variable each tool reads its address from. Codex's provider, when it has one, wins over it. */
export const ADDRESS_VARIABLE: Readonly<Record<AddressedHalf, string>> = {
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
  HALVES.find(half => HARNESS_OF[half] === harness);

/** The switches with which Claude Code goes to a cloud's own address instead of one a variable names. */
const CLOUD_SWITCH = /^CLAUDE_CODE_USE_(?:BEDROCK|VERTEX|FOUNDRY|MANTLE|ANTHROPIC_AWS|ANTHROPIC_GOOGLE_CLOUD)$/u;
/** A switch that is on, as Claude Code reads one: any other word is off. */
const SWITCHED_ON = /^\s*(?:1|true|yes|on)\s*$/iu;

/** Claude Code's key at Amazon Bedrock, the one that does not begin with its own word. */
const BEDROCK_KEY = 'AWS_BEARER_TOKEN_BEDROCK';

/** The variables a tool reads its key from. Codex has one; Claude Code and Copilot read theirs under their own names. */
const keyVariablesOf = (
  half: AddressedHalf,
  env: Env,
  preset: string | undefined,
  keyVariable?: string,
): readonly string[] =>
  half === 'codex'
    ? codexKeyVariables(env, keyVariable)
    : Object.keys(env).filter(
        name => (FAMILY[half].test(name) || (half === 'claude' && name === BEDROCK_KEY)) && !holdsAddress(name, preset),
      );

/** The secret NAMES a tool sends as its key. */
const keysOf = (...given: Parameters<typeof keyVariablesOf>): readonly string[] =>
  keyVariablesOf(...given).flatMap(name => [...secretReferencesIn(given[1][name] ?? '')]);

/** Whether these variables send Claude Code to a cloud's own address. */
const goesToCloud = (half: AddressedHalf, env: Env): boolean =>
  half === 'claude' && Object.keys(env).some(name => CLOUD_SWITCH.test(name) && SWITCHED_ON.test(env[name] ?? ''));

/** What a launch gives the tool of one written half: the shared variables and its own, the ones that hold its key, and its address. */
export interface HalfGiven {
  readonly env: Env;
  readonly keyVariables: readonly string[];
  /** The secret names it sends as its key. */
  readonly keys: readonly string[];
  /** The address written for it; `undefined` when none is. */
  readonly address: string | undefined;
  /** Whether it goes to a cloud's own address by a switch, with no address written. */
  readonly cloud: boolean;
}

export function halfGiven(login: OpencodeLoginShape, half: AddressedHalf): HalfGiven {
  const env = { ...login.env, ...login[half]?.env };
  const provider = half === 'codex' ? login.codex?.codexProvider : undefined;
  const keyVariables = keyVariablesOf(half, env, login.preset, provider?.keyVariable);
  const address = provider?.baseUrl || (env[ADDRESS_VARIABLE[half]] ?? '');
  return {
    env,
    keyVariables,
    keys: [...new Set(keyVariables.flatMap(name => [...secretReferencesIn(env[name] ?? '')]))],
    address: address.trim() === '' ? undefined : address,
    cloud: goesToCloud(half, env),
  };
}

/** One tool of a login: what it is given, whether its address was typed elsewhere, and the key it sends. */
interface Unit {
  readonly half: AddressedHalf | undefined;
  readonly env: Env;
  readonly keys: readonly string[];
  readonly typed: boolean;
}

/** The halves of a login that rest, in the order a person reads them. Empty for every login as Add login makes it. */
export function restingHalves(login: OpencodeLoginShape): readonly AddressedHalf[] {
  const { preset } = login;
  if (!hasMaker(preset)) return [];
  const top = login.env ?? {};
  const elsewhere = (address: string | undefined, env: Env): boolean =>
    address !== undefined && address.trim() !== '' && !atMakerHost(preset, address, env);
  const strays = (env: Env, joined: Env): readonly string[] =>
    Object.keys(env).filter(name => holdsAddress(name, preset) && elsewhere(env[name], joined));
  const written = HALVES.filter(half => login[half] !== undefined);
  if (written.length === 0) return [];
  const units: readonly Unit[] = written.map(half => {
    const own = login[half]?.env ?? {};
    const env = { ...top, ...own };
    const provider = half === 'codex' ? login.codex?.codexProvider : undefined;
    // Codex reads its own address variable only while no provider names one.
    const unread = (name: string): boolean => (provider?.baseUrl ?? '') !== '' && FAMILY.codex.test(name);
    const typed =
      elsewhere(provider?.baseUrl, env) ||
      [...strays(own, env), ...strays(top, env).filter(name => FAMILY[half].test(name))].some(name => !unread(name));
    return { half, env, keys: keysOf(half, env, preset, provider?.keyVariable), typed };
  });
  // A login of one tool beside a tool half keeps that tool's variables, and its Codex provider, on top.
  const flat: readonly Unit[] =
    login.claude !== undefined || login.codex !== undefined
      ? []
      : [
          {
            half: undefined,
            env: top,
            keys: [...keysOf('claude', top, preset), ...keysOf('codex', top, preset, login.codexProvider?.keyVariable)],
            typed: elsewhere(login.codexProvider?.baseUrl, top) || strays(top, top).length > 0,
          },
        ];
  const all = [...units, ...flat];
  // An address on top that is no written tool's own speaks for every tool.
  const everyone = strays(top, top).some(name => !written.some(half => FAMILY[half].test(name)));
  const shared = (name: string): boolean => all.filter(unit => unit.keys.includes(name)).length > 1;
  const went = new Set([
    ...all.filter(unit => unit.typed).flatMap(unit => unit.keys),
    ...(everyone ? all.flatMap(unit => unit.keys).filter(shared) : []),
  ]);
  return units.flatMap(({ half, env, keys, typed }) => {
    if (half === undefined || typed) return [];
    const { address, cloud } = halfGiven(login, half);
    const third = address === undefined && !cloud && elsewhere(DEFAULT_ADDRESS[half], env);
    const others = third ? all.filter(unit => unit.half !== half).flatMap(unit => unit.keys) : [];
    return keys.some(name => went.has(name) || others.includes(name)) ? [half] : [];
  });
}

/** The one sentence a start on such a half says, with the way out. */
export const restingHalfSentence = (login: OpencodeLoginShape, half: AddressedHalf): string =>
  `${HALF_TOOL[half]} uses ${makerName(login.preset)}'s own address, this login uses another one, so it gets no key. To use it there too, give its part a key of its own.`;

/** The login without the halves that rest, for what reads every half at once (the built-in agent). */
export function withoutRestingHalves<Login extends OpencodeLoginShape>(login: Login): Login {
  const resting: readonly string[] = restingHalves(login);
  return resting.length === 0
    ? login
    : (Object.fromEntries(Object.entries(login).filter(([name]) => !resting.includes(name))) as Login);
}

/**
 * The login with the KEY of every resting half taken out, for what a person's own wrapper and the model lists are made from: the half
 * stays (a runtime names it), each variable that holds its key is empty, also one that stands on top. A tool half takes no empty key, so
 * Copilot's is left out, and OpenCode's when it does not start either.
 */
export function withRestingKeysTakenOut<Login extends OpencodeLoginShape>(login: Login): Login {
  const resting = restingHalves(login);
  if (resting.length === 0) return login;
  const { opencode, ...others } = login;
  const start = (opencode !== undefined && opencodeAddressChanged(login) ? others : login) as Login;
  return resting.reduce<Login>((file, half) => {
    if (half === 'copilot') {
      const { copilot: _copilot, ...rest } = file;
      return rest as Login;
    }
    const own = file[half];
    const env = { ...file.env, ...own?.env };
    const provider = half === 'codex' ? file.codex?.codexProvider : undefined;
    const keys = new Set(keysOf(half, env, file.preset, provider?.keyVariable));
    const emptied = Object.fromEntries(
      Object.entries(env).flatMap(([name, value]) =>
        secretReferencesIn(value).some(key => keys.has(key)) ? [[name, '']] : [],
      ),
    );
    return { ...file, [half]: { ...own, env: { ...own?.env, ...emptied } } };
  }, start);
}
