/**
 * EXPRESS, AS PLAIN VALUES (no React, no calls, no storage): the first run that asks ONE thing, "What do you have?", and does the rest.
 *
 *   - What a person can have: a Claude or ChatGPT plan, or one key. Each names the provider preset its key is filed under, the page where a
 *     key is made, and the tools that can run on it, the one Ferretry takes first. The first tool is said in one line, with Change: no tool
 *     is ever on screen that the person was not told about.
 *   - The words follow the login word list: LOGIN (the account or key that pays), TOOL (the program a ferret runs in), what is LEFT.
 *   - RECOGNITION IS ONLY A HELP. The person already said whose key it is; a pasted key is compared with the prefixes the presets declare
 *     (`detect.keyPrefixes`), and only a key that plainly is another company's changes the page. A key with no known prefix is never tried at
 *     several companies: that would hand it to strangers.
 */
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { toolRank } from '@ferretry/plugin-logins/contract';

/** A tool by its registry key: any harness, not a closed set. One this computer cannot install is refused by name (`getTool`). */
export type ExpressTool = HarnessKey;

/**
 * The tools Express sets up, the one it takes first on top, and what each can run (the ids of `HAVES`). One more tool is one more row
 * here, and nothing else in Express changes.
 */
const TOOLS: readonly { readonly key: ExpressTool; readonly name: string; readonly runs: readonly string[] }[] = [
  {
    key: 'claude-code',
    name: 'Claude Code',
    runs: ['claude', 'deepseek', 'glm', 'minimax', 'kimi', 'openrouter', 'vercel', 'bedrock'],
  },
  {
    key: 'codex',
    name: 'Codex',
    runs: ['chatgpt', 'deepseek', 'minimax', 'kimi', 'openrouter', 'mistral'],
  },
];

/** The tool's name on screen; one Express does not know keeps its key, which is never empty. */
export const toolName = (key: ExpressTool): string => TOOLS.find(tool => tool.key === key)?.name ?? key;

/** The tools that run what a person has, the one Ferretry takes first on top. */
const toolsFor = (id: string): Have['tools'] =>
  TOOLS.filter(tool => tool.runs.includes(id)).map(tool => tool.key) as unknown as Have['tools'];

/** Something a person can have. `plan`: a sign-in (Claude and ChatGPT only); every one of them takes a key. */
export interface Have {
  readonly id: string;
  /** The name of the login: the company or the product, never with a tool in it. */
  readonly name: string;
  /** The provider preset a key of it is filed under (`GET /v1/logins/presets`). */
  readonly preset: string;
  /** What to call the key in a sentence: "your OpenAI key". */
  readonly keyOf: string;
  /** The company sells two kinds of key and only this one works here. */
  readonly keyKind?: string;
  /** The page where a key is made. */
  readonly keyPage: string;
  /** The tools that can run on it, the one Ferretry takes first. */
  readonly tools: readonly [ExpressTool, ...ExpressTool[]];
  readonly plan?: { readonly tool: ExpressTool; readonly line: string };
  /** A cloud: it asks for a profile of this computer (this preset) or a key, and a region (`cloud-page.tsx`). */
  readonly cloud?: { readonly profilePreset: string };
}

const ROWS: readonly Omit<Have, 'tools'>[] = [
  {
    id: 'claude',
    name: 'Claude',
    preset: 'anthropic-api-key',
    keyOf: 'Claude',
    keyPage: 'https://platform.claude.com/settings/keys',
    plan: { tool: 'claude-code', line: 'Pro or Max plan, or an API key' },
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    preset: 'openai-api-key',
    keyOf: 'OpenAI',
    keyPage: 'https://platform.openai.com/api-keys',
    plan: { tool: 'codex', line: 'Plus or Pro plan, or an API key' },
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    preset: 'deepseek',
    keyOf: 'DeepSeek',
    keyPage: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'glm',
    name: 'GLM / Z.ai',
    preset: 'zai-glm',
    keyOf: 'Z.ai',
    keyKind: 'Coding Plan',
    keyPage: 'https://z.ai/manage-apikey/apikey-list',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    preset: 'minimax',
    keyOf: 'MiniMax',
    keyKind: 'Token Plan',
    keyPage: 'https://platform.minimax.io/user-center/payment/token-plan',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    preset: 'kimi',
    keyOf: 'Kimi',
    keyPage: 'https://platform.kimi.ai/console/api-keys',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    preset: 'openrouter',
    keyOf: 'OpenRouter',
    keyPage: 'https://openrouter.ai/settings/keys',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    preset: 'mistral',
    keyOf: 'Mistral',
    keyPage: 'https://console.mistral.ai/api-keys',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    preset: 'vercel-ai-gateway',
    keyOf: 'Vercel',
    // Vercel's own link to the page of whichever team is open (https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys).
    keyPage: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys',
  },
  {
    id: 'bedrock',
    name: 'Amazon Bedrock',
    preset: 'amazon-bedrock-api-key',
    keyOf: 'Amazon Bedrock',
    keyPage: 'https://console.aws.amazon.com/bedrock',
    cloud: { profilePreset: 'amazon-bedrock' },
  },
];

export const HAVES: readonly Have[] = ROWS.map(row => ({ ...row, tools: toolsFor(row.id) }));

export const haveOf = (id: string): Have | undefined => HAVES.find(have => have.id === id);

/**
 * What the person's own Claude Code already runs on, taken over with one press (`found-setup.ts`): a login like any other from there on, under
 * the provider's own name. It is no row of the list: its name is only known where it was found.
 */
const TAKEN = 'taken';
export const takenHave = (name: string): Have => ({
  id: TAKEN,
  name,
  preset: '',
  keyOf: name,
  keyPage: '',
  tools: ['claude-code'],
});

/**
 * What Express itself made for the place it stands on, by name: Back takes exactly that away. A login that was taken over, or that a sign-in
 * made, is the person's own and stays.
 */
export const madeFor = (
  place: Extract<Place, { readonly at: 'ready' }>,
): { readonly login?: string; readonly secret?: string } =>
  place.secret !== undefined
    ? { login: place.login, secret: place.secret }
    : haveOf(place.have)?.cloud === undefined
      ? {}
      : { login: place.login };

/** The thing a place is about. */
export const haveAt = (place: Extract<Place, { readonly have: string }>): Have | undefined =>
  place.at === 'ready' && place.taken !== undefined ? takenHave(place.taken) : haveOf(place.have);

/** The two that can also be a plan, drawn large; the rest are "Or a key from". */
const PLANS = HAVES.filter(have => have.plan !== undefined);
export const KEYS = HAVES.filter(have => have.plan === undefined);

/** One quiet line under "Or a key from": the coding agents Express really runs a key in, named from the same rows it installs by. */
export const KEYS_RUN_LINE = `Runs in ${TOOLS.map(tool => tool.name).join(' or ')}.`;

/**
 * A tile of "What do you have?": FOUR, equal, in the one tool order. A plan Express signs in to itself (`have`), or an account of a coding
 * agent Express does not sign in to (`agent`): that tile leads to the Advanced way with that agent already picked.
 */
export type Tile =
  | { readonly id: string; readonly name: string; readonly line: string; readonly rank: number; readonly have: Have }
  | {
      readonly id: string;
      readonly name: string;
      readonly line: string;
      readonly rank: number;
      readonly agent: string;
    };

const ACCOUNTS: readonly {
  readonly id: string;
  readonly agent: string;
  readonly name: string;
  readonly line: string;
}[] = [
  { id: 'google', agent: 'antigravity', name: 'Google', line: 'Google account, runs Antigravity' },
  { id: 'kiro', agent: 'kiro', name: 'Kiro', line: 'Kiro account' },
];

export const TILES: readonly Tile[] = [
  ...PLANS.map(have => ({
    id: have.id,
    name: have.name,
    line: have.plan?.line ?? '',
    rank: toolRank(have.plan?.tool ?? have.tools[0]),
    have,
  })),
  ...ACCOUNTS.map(account => ({ ...account, rank: toolRank(account.agent) })),
].sort((a, b) => a.rank - b.rank);

/**
 * The setup's memory of what was ticked on the agents page (`agentsPick`), with this agent added. A pick the person already made stays
 * as it is and gains the agent; nothing made yet (or one never decided) becomes just this agent.
 */
export function pickWith(said: unknown, agent: string): string {
  const parsed = ((): { ticked: string[]; others: Record<string, string> } | undefined => {
    if (typeof said !== 'string') return undefined;
    try {
      const value: unknown = JSON.parse(said);
      if (typeof value !== 'object' || value === null) return undefined;
      const { ticked, others, decided } = value as Record<string, unknown>;
      if (decided !== true || !Array.isArray(ticked) || ticked.some(item => typeof item !== 'string')) return undefined;
      return {
        ticked: ticked as string[],
        others: typeof others === 'object' && others !== null ? (others as Record<string, string>) : {},
      };
    } catch {
      return undefined;
    }
  })();
  const ticked = parsed?.ticked ?? [];
  return JSON.stringify({
    ticked: ticked.includes(agent) ? ticked : [...ticked, agent],
    others: parsed?.others ?? {},
    decided: true,
  });
}

/** Where Express stands. Kept for this tab so a reload comes back to the same page; it never holds a key. */
export type Place =
  | { readonly at: 'start' }
  | { readonly at: 'have' }
  /** The computer's password, asked right after the press on Express, only where sudo asks (and only when programs are missing). */
  | { readonly at: 'ask'; readonly restarted?: boolean; readonly from?: Place }
  | { readonly at: 'plan'; readonly have: string }
  | { readonly at: 'cloud'; readonly have: string }
  | { readonly at: 'key'; readonly have: string; readonly tool: ExpressTool }
  | {
      readonly at: 'ready';
      readonly have: string;
      readonly tool: ExpressTool;
      readonly login: string;
      /** The NAME the key was filed under, when Express filed one: Back takes it away with its login. */
      readonly secret?: string;
      /** The provider's name, when this login was taken over from the person's own Claude Code. */
      readonly taken?: string;
    };

export const START: Place = { at: 'start' };

/** The page a choice opens: a plan's sign-in, or the key page that already knows whose key it is. */
export const placeFor = (have: Have): Place =>
  have.plan !== undefined
    ? { at: 'plan', have: have.id }
    : have.cloud !== undefined
      ? { at: 'cloud', have: have.id }
      : { at: 'key', have: have.id, tool: have.tools[0] };

/** Back, always one page. The working page goes back to where its login came from. */
export function backFrom(place: Place): Place | undefined {
  switch (place.at) {
    case 'start':
      return undefined;
    case 'ask':
      return place.from === undefined ? START : { at: 'have' };
    case 'have':
      return START;
    case 'plan':
    case 'cloud':
      return { at: 'have' };
    case 'key':
      return haveOf(place.have)?.plan === undefined ? { at: 'have' } : { at: 'plan', have: place.have };
    case 'ready':
      return { at: 'have' };
  }
}

/** The three stages the bar counts. The first question is before them, so it draws no bar. */
export const STAGES = ['What you have', 'Connect', 'First answer'] as const;

/** A stored place, read back: anything damaged, or about something Express no longer knows, starts over. */
export function readPlace(raw: string | null): Place {
  if (raw === null) return START;
  try {
    const value = JSON.parse(raw) as Partial<Record<'at' | 'have' | 'tool' | 'login' | 'secret', unknown>> | null;
    if (value === null || typeof value !== 'object') return START;
    if (value.at === 'have') return { at: 'have' };
    if (value.at === 'ask') {
      const more = value as { restarted?: unknown; from?: unknown };
      const from = more.from === undefined ? START : readPlace(JSON.stringify(more.from));
      return {
        at: 'ask',
        ...(more.restarted === true ? { restarted: true } : {}),
        // Only a page Express can come back to: never another "ask", never the start.
        ...(from.at === 'have' || from.at === 'plan' || from.at === 'cloud' || from.at === 'key' || from.at === 'ready'
          ? { from }
          : {}),
      };
    }
    const taken = (value as { readonly taken?: unknown }).taken;
    const have =
      value.have === TAKEN && value.at === 'ready' && typeof taken === 'string' && taken !== ''
        ? takenHave(taken)
        : typeof value.have === 'string'
          ? haveOf(value.have)
          : undefined;
    if (have === undefined) return START;
    if (value.at === 'cloud') return have.cloud === undefined ? START : { at: 'cloud', have: have.id };
    if (value.at === 'plan') return have.plan === undefined ? START : { at: 'plan', have: have.id };
    const tool = have.tools.find(key => key === value.tool);
    if (tool === undefined) return START;
    if (value.at === 'key') return { at: 'key', have: have.id, tool };
    if (value.at === 'ready' && typeof value.login === 'string' && value.login !== '')
      return {
        at: 'ready',
        have: have.id,
        tool,
        login: value.login,
        ...(have.id === TAKEN ? { taken: have.name } : {}),
        ...(typeof value.secret === 'string' && value.secret !== '' ? { secret: value.secret } : {}),
      };
    return START;
  } catch {
    return START;
  }
}

/** A pasted key without what a copy brings along: spaces, line breaks, quotes, and `NAME=` or `Bearer ` in front. */
export const cleanKey = (pasted: string): string =>
  pasted
    .trim()
    .replace(/^(?:export\s+)?[A-Z][A-Z0-9_]*\s*=\s*/u, '')
    .replace(/^bearer\s+/iu, '')
    .replace(/^(["'`])(.*)\1$/su, '$2')
    .replace(/\s+/gu, '');

/** What a preset says a key of it starts with. */
export interface KeyPrefixes {
  readonly id: string;
  readonly keyPrefixes: readonly string[];
}

/** Whose key it plainly is, by the longest declared prefix; `undefined` when no company Express knows declares one. */
export function whoseKey(key: string, presets: readonly KeyPrefixes[]): Have | undefined {
  const [best] = presets
    .flatMap(preset => preset.keyPrefixes.map(prefix => ({ preset: preset.id, prefix })))
    .filter(({ prefix }) => key.startsWith(prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  return best === undefined ? undefined : HAVES.find(have => have.preset === best.preset);
}

/** The one line that says which tool runs it, before anything is installed. */
export const toolLine = (have: Have, tool: ExpressTool, installed: boolean | undefined): string =>
  installed === true
    ? `${have.name} will run in ${toolName(tool)}, which is on this computer.`
    : `${have.name} will run in ${toolName(tool)}. We install it for you.`;

/** What a provider answered about a key. */
export type KeyAnswer =
  /** It works; `left` says what is left when the provider tells ("$12.40 left"). */
  | { readonly kind: 'works'; readonly login: string; readonly secret: string; readonly left?: string }
  /** The login is there, but the provider has no free check: the first answer is the check, and nobody says it works before. */
  | { readonly kind: 'unchecked'; readonly login: string; readonly secret: string }
  /** The provider was asked and refused it. */
  | { readonly kind: 'refused' }
  /** Nobody could be asked, or the machine would not take it: the sentence to show. */
  | { readonly kind: 'failed'; readonly words: string };

/**
 * What went wrong when the first words are not words but the tool's report of a refused request, in one plain sentence; `undefined` for a
 * real answer. Claude Code writes such a report as if the model had said it ("API Error: 402 Insufficient Balance").
 */
export function answerProblem(have: Have, said: string): string | undefined {
  if (!/^(?:API Error\b|Invalid API key\b|Credit balance is too low|Failed to authenticate\b)/u.test(said))
    return undefined;
  // A login that was taken over may have no key at all (an AWS profile): only the provider's own words are right about it.
  if (have.id === TAKEN || have.cloud !== undefined)
    return `${have.name} did not answer. It said: ${said.slice(0, 200)}`;
  const status = Number(/\b([45]\d\d)\b/u.exec(said)?.[1]);
  if (status === 402 || /balance|credit/iu.test(said))
    return `There is no money left on your ${have.keyOf} account. Add some there, then try again.`;
  if (status === 401 || status === 403 || /API key|authenticat/iu.test(said))
    return `${have.keyOf} does not accept this key for answers. Check it there, then try again.`;
  if (status === 429) return `${have.keyOf} says it is too much right now. Wait a minute, then try again.`;
  if (status >= 500) return `${have.keyOf} has a problem right now. Wait a minute, then try again.`;
  return `${have.name} did not answer. It said: ${said.slice(0, 200)}`;
}

export const refusedWords = (have: Have): string =>
  have.keyKind === undefined
    ? `${have.keyOf} does not accept this key. Check that you copied all of it, or make a new one.`
    : `${have.keyOf} does not accept this key. It must be a ${have.keyKind} key. Check that you copied all of it.`;

/** One line of the getting-ready list. */
export interface Task {
  readonly id: 'login' | 'nix' | 'tools' | 'tool' | 'answer';
  readonly words: string;
  /** `left-out`: a neutral dash, no check and no alarm: it goes on by itself (Nix was left out, the system's manager took over). */
  readonly state: 'waiting' | 'now' | 'done' | 'failed' | 'left-out';
  /** One plain sentence under the words (why Nix was left out). */
  readonly reason?: string;
}

/** The getting-ready list as it stands: what is done, what runs now, what is still to come. */
export function tasksOf(
  have: Have,
  tool: ExpressTool,
  step: 'tool' | 'answer' | 'done',
  failed: boolean,
  /** The rows of the programs beside: Nix, then "Installing tmux and git" (only while they install). */
  beside: readonly Task[] = [],
): readonly Task[] {
  const order = ['tool', 'answer', 'done'] as const;
  const here = order.indexOf(step);
  const stateOf = (index: number): Task['state'] =>
    index < here ? 'done' : index > here ? 'waiting' : failed ? 'failed' : 'now';
  return [
    {
      id: 'login',
      words:
        have.id === TAKEN
          ? `${have.name} is taken over`
          : have.cloud !== undefined
            ? `${have.name} is set up`
            : have.plan === undefined
              ? `${have.name} key saved`
              : `${have.name} is connected`,
      state: 'done',
    },
    ...beside,
    {
      id: 'tool',
      words: stateOf(0) === 'done' ? `${toolName(tool)} is ready` : `Getting ${toolName(tool)} ready`,
      state: stateOf(0),
    },
    { id: 'answer', words: 'Asking it to say hello', state: stateOf(1) },
  ];
}
