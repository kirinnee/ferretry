/**
 * A FERRET ASKS FOR A PLUGIN (docs/config-files.md "A ferret asks for a plugin"). A ferret may not write `plugins.yaml`; it may ASK, with
 * the tool `plugin_ask` or `fy plugin on|off` in its own pane. Nothing changes until a person says yes on the request, with the passkey.
 *
 * ONE TABLE SAYS WHAT MAY BE ASKED ({@link PLUGIN_ASKS}), for on and off apart, because off is not always the careful side: a plugin that
 * guards something is never asked off. A PLUGIN NOBODY HAS SORTED IS NEVER ASKED FOR, either way: a new one is added here on purpose.
 * What a plugin brings (a right, a cost) is said in the program's own words from the same table, never in the ferret's.
 */
import { z } from 'zod';

interface PluginAskRule {
  /** Whether a ferret may ask to have it turned on. */
  readonly on: boolean;
  /** Whether a ferret may ask to have it turned off. */
  readonly off: boolean;
  /** What it lets ferrets do, reach or spend once it is on: one sentence. Absent: nothing of the kind. */
  readonly brings?: string;
}

/** Never asked for: it decides who gets in, what is allowed, or how the machine is reached and kept. */
const NEVER: PluginAskRule = { on: false, off: false };
/** An agent a ferret can run on. Never asked off: ferrets run on it. */
const agent = (name: string): PluginAskRule => ({
  on: true,
  off: false,
  brings: `Ferrets can then be started on ${name}, which spends your plan or key.`,
});

export const PLUGIN_ASKS: Readonly<Record<string, PluginAskRule>> = {
  access: NEVER,
  connections: NEVER,
  conversation: NEVER,
  logins: NEVER,
  onboarding: NEVER,
  'plugin-host': NEVER,
  relocate: NEVER,
  remotes: NEVER,
  runtimes: NEVER,
  updates: NEVER,
  // These watch, limit or guard: a ferret may ask for them, never against them.
  accounts: {
    on: true,
    off: false,
    brings: 'Ferrets can then use the website sign-ins you saved, as far as you allow each one.',
  },
  agenda: { on: true, off: false },
  'git-accounts': {
    on: true,
    off: false,
    brings: 'Ferrets can then use your Git accounts, as far as you allow each one.',
  },
  proxies: { on: true, off: false, brings: 'Browser pages can then reach the internet through the proxies you add.' },
  usage: { on: true, off: false },
  warden: { on: true, off: false, brings: 'It watches ferrets by itself, which spends a little.' },
  // Agents.
  acp: agent('agents that speak ACP'),
  antigravity: agent('Google Antigravity'),
  'chatgpt-signin': agent('your ChatGPT plan'),
  'claude-code': agent('Claude Code'),
  codex: agent('Codex'),
  copilot: agent('GitHub Copilot'),
  dsh: agent('DeepSeek dsh'),
  'ferretry-harness': agent('Ferretry’s own agent'),
  kiro: agent('Kiro'),
  opencode: agent('OpenCode'),
  // What ferrets do more with.
  browsers: { on: true, off: true, brings: 'Ferrets can then open and use web pages.' },
  connector: { on: true, off: true, brings: 'The Claude app can then reach your ferrets, once you connect it.' },
  create: { on: true, off: true, brings: 'Ferrets can then make images, voice and video, which costs money.' },
  devices: { on: true, off: true, brings: 'Ferrets can then see and use the phones on your workers.' },
  loops: { on: true, off: true, brings: 'It wakes ferrets by itself, which spends more.' },
  mcp: { on: true, off: true, brings: 'Ferrets can then use the MCP servers you set up, and what those can reach.' },
  packs: { on: true, off: true, brings: 'A ferret can then start other ferrets, which spends more.' },
  rounds: { on: true, off: true, brings: 'Several ferrets then work on one task, which spends more.' },
  search: {
    on: true,
    off: true,
    brings: 'Ferrets can then search the web with the keys you set, which can cost money.',
  },
  shells: { on: true, off: true, brings: 'Ferrets then start inside the shells you allow.' },
  skills: { on: true, off: true, brings: 'Ferrets can then use the skills you add, scripts included.' },
  terminals: { on: true, off: true, brings: 'Ferrets can then run commands in terminals you can watch.' },
  tools: { on: true, off: true, brings: 'Ferrets can then ask to install command-line tools.' },
  voice: { on: true, off: true, brings: 'Talking and spoken replies can use the paid voices you set.' },
  // Nothing more is allowed or spent by these.
  board: { on: true, off: true },
  feed: { on: true, off: true },
  layouts: { on: true, off: true },
  lessons: { on: true, off: true },
  projects: { on: true, off: true },
  pulls: { on: true, off: true },
  registry: {
    on: true,
    off: true,
    brings: 'Setups can then be shared with others and installed from them, each by your own yes.',
  },
  'registry-mcp': { on: true, off: true },
  streaming: { on: true, off: true },
  tidy: { on: true, off: true },
  topics: { on: true, off: true },
  writing: { on: true, off: true },
};

/** Whether a ferret may ask to have this plugin turned `to`. A plugin that is not in the table: never. */
export const mayAskPlugin = (id: string, to: 'on' | 'off'): boolean =>
  Object.hasOwn(PLUGIN_ASKS, id) && PLUGIN_ASKS[id]?.[to] === true;

/** What the plugin brings once it is on; `undefined` when nothing is written. */
export const pluginBrings = (id: string): string | undefined =>
  Object.hasOwn(PLUGIN_ASKS, id) ? PLUGIN_ASKS[id]?.brings : undefined;

/** The longest reason a ferret may give: it stands under our own words and is read whole before a yes. */
export const PLUGIN_ASK_WHY_MAX = 280;

/** The tool's input: which plugins, which way, and why in the ferret's own plain words. No ferret is named: the credential does. */
export const PluginAskInputSchema = z.strictObject({
  ids: z
    .array(z.string().min(1).max(40))
    .min(1)
    .max(5)
    .describe('The plugins by id, as fy plugin list shows them. Several wishes of yours are ONE ask.'),
  to: z.enum(['on', 'off']),
  why: z
    .string()
    .min(1)
    .max(2000)
    .describe(
      `Why you need it, in plain words the owner reads: at most ${String(PLUGIN_ASK_WHY_MAX)} characters, no links.`,
    ),
});
export type PluginAskInput = z.infer<typeof PluginAskInputSchema>;

/** What the tool is for, word for word what a ferret reads. */
export const PLUGIN_ASK_TOOL = {
  name: 'plugin_ask',
  summary:
    'Ask the owner to turn plugins on or off. Nothing changes until they say yes; you are told their answer, so go on meanwhile. One open ask at a time; after a no, do not ask again.',
} as const;

const Phase = z.enum(['open', 'restart', 'gone']);

/** One ask as the card draws it. */
export const PluginAskViewSchema = z.looseObject({
  id: z.string().min(1),
  /** Names exactly what is shown now: a yes carries it, so a yes never lands on something else. */
  etag: z.string().min(1),
  /** `open`: waits for a yes or a no. `restart`: allowed, and it takes a restart. `gone`: it left by itself; `says` tells why. */
  phase: Phase,
  to: z.enum(['on', 'off']),
  /** Every plugin that changes: the ones asked for first, then what comes along with them. */
  plugins: z
    .array(
      z.looseObject({
        id: z.string().min(1),
        title: z.string().min(1),
        /** Which of the plugins asked for takes this one along; absent: it was asked for itself. */
        with: z.string().optional(),
        brings: z.string().optional(),
      }),
    )
    .min(1),
  /** The ferret's own words, as plain text. */
  why: z.string(),
  ferret: z.string().min(1),
  ferretName: z.string().optional(),
  raisedAt: z.string().min(1),
  /** The agenda item it was raised as. */
  ask: z.string().optional(),
  says: z.string().optional(),
});
export type PluginAskView = z.infer<typeof PluginAskViewSchema>;
export const PluginAsksViewSchema = z.looseObject({ asks: z.array(PluginAskViewSchema) });

/** The person's answer. `later`: the restart of an allowed one is put off (the plugins start with the next restart). */
export const PluginAskAnswerBodySchema = z.strictObject({
  id: z.string().min(1).max(64),
  etag: z.string().min(1).max(128),
  answer: z.enum(['yes', 'no', 'later']),
});
export const PluginAskAnswerSchema = z.looseObject({
  outcome: z.enum(['allowed', 'refused', 'later']),
  restartNeeded: z.boolean(),
});

/** Every raise key of such an ask starts with this. */
export const PLUGIN_ASK_KEY_PREFIX = 'plugin-ask:';
