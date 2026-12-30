/**
 * A FERRET ASKS, A PERSON DECIDES (docs/config-files.md "A ferret asks for a plugin or a setting"). Two wishes: a plugin on or off (`plugin_ask`,
 * or `fy plugin on|off` in its own pane), and a change of settings files (`config_ask`). Neither needs a switch of the owner's, for
 * an ask changes nothing. Nothing changes until a person says yes on the request, with the passkey.
 *
 * ONE TABLE SAYS WHAT MAY BE ASKED ({@link PLUGIN_ASKS}), for on and off apart, because off is not always the careful side: a plugin that
 * guards something is never asked off. A PLUGIN NOBODY HAS SORTED IS NEVER ASKED FOR, either way: a new one is added here on purpose.
 * What a plugin brings (a right, a cost) is said in the program's own words from the same table, never in the ferret's.
 */
import { z } from 'zod';
import { FerretUndoViewSchema } from './ferret-undo.ts';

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
  ddd: { on: true, off: true },
  dora: { on: true, off: true },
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
  ul: { on: true, off: true },
  writing: { on: true, off: true },
};

/** Whether a ferret may ask to have this plugin turned `to`. A plugin that is not in the table: never. */
export const mayAskPlugin = (id: string, to: 'on' | 'off'): boolean =>
  Object.hasOwn(PLUGIN_ASKS, id) && PLUGIN_ASKS[id]?.[to] === true;

/** What the plugin brings once it is on; `undefined` when nothing is written. */
export const pluginBrings = (id: string): string | undefined =>
  Object.hasOwn(PLUGIN_ASKS, id) ? PLUGIN_ASKS[id]?.brings : undefined;

/** The longest reason a ferret may give: it stands under our own words and is read whole before a yes. */
export const FERRET_ASK_WHY_MAX = 280;

const Why = z
  .string()
  .min(1)
  .max(2000)
  .describe(
    `Why you need it, in plain words the owner reads: at most ${String(FERRET_ASK_WHY_MAX)} characters, no links.`,
  );

/** The tool's input: which plugins, which way, and why in the ferret's own plain words. No ferret is named: the credential does. */
export const PluginAskInputSchema = z.strictObject({
  ids: z
    .array(z.string().min(1).max(40))
    .min(1)
    .max(5)
    .describe('The plugins by id, as fy plugin list shows them. Several wishes of yours are ONE ask.'),
  to: z.enum(['on', 'off']),
  why: Why,
});
export type PluginAskInput = z.infer<typeof PluginAskInputSchema>;

/** What the tool is for, word for word what a ferret reads. */
export const PLUGIN_ASK_TOOL = {
  name: 'plugin_ask',
  summary:
    'Ask the owner to turn plugins on or off. Nothing changes until they say yes; you are told their answer, so go on meanwhile. One open ask at a time; after a no, do not ask again.',
} as const;

/** The most settings of one ask: a person reads every line of it before a yes. */
export const CONFIG_ASK_CHANGES_MAX = 20;

export const ConfigAskInputSchema = z.strictObject({
  changes: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(200).describe('The settings file, as "limits.yaml" or "profiles/work.yaml".'),
        key: z
          .array(z.string().min(1).max(200))
          .min(1)
          .max(8)
          .describe('The setting in it, outermost name first: ["fleet", "memoryMax"].'),
        value: z
          .json()
          .optional()
          .describe(
            `What it should be; leave it out to take the setting away. A key or password is only ever named: "\${secret:NAME}".`,
          ),
      }),
    )
    .min(1)
    .max(CONFIG_ASK_CHANGES_MAX)
    .describe('Every setting of one job together: the owner says yes once, to all of it.'),
  why: Why,
});
export type ConfigAskInput = z.infer<typeof ConfigAskInputSchema>;
export const CONFIG_ASK_TOOL = {
  name: 'config_ask',
  summary:
    'Ask the owner to change settings of this machine. Nothing changes until they say yes; you are told their answer, so go on meanwhile. One open ask at a time; after a no, do not ask again.',
} as const;

/** What a person calls each settings file; `<name>` stands for the name of a file in a folder. */
const FILE_TITLES: Readonly<Record<string, string>> = {
  'warden.yaml': 'Warden settings',
  'voice.yaml': 'Voice settings',
  'limits.yaml': 'Limits for ferrets',
  'lessons.yaml': 'Lessons settings',
  'packs.yaml': 'Packs settings',
  'accounts.yaml': 'Accounts settings',
  'runtimes.yaml': 'Default runtime',
  'agenda.yaml': 'Agenda settings',
  'harness-claude-code.yaml': 'Claude Code settings',
  'harness-codex.yaml': 'Codex settings',
  'browsers.yaml': 'Browser settings',
  'usage.yaml': 'Usage settings',
  'conversation.yaml': 'Chat settings',
  logins: 'Login <name>',
  profiles: 'Profile <name>',
  runtimes: 'Runtime <name>',
  models: 'Model <name>',
  mcp: 'MCP server <name>',
  skills: 'Skill <name>',
  'claude-code/settings': 'Claude Code setup <name>',
  'codex/settings': 'Codex setup <name>',
  'claude-code/hooks': 'Claude Code hook <name>',
  'codex/hooks': 'Codex hook <name>',
  instructions: 'Instructions <name>',
  'model-sets': 'Model set <name>',
  'loops.yaml': 'Limits for loops',
  'board.yaml': 'Board settings',
  'terminals.yaml': 'Limits for terminals',
  'watch.yaml': 'Limits for watches',
  'tidy.yaml': 'Tidy settings',
  'search.yaml': 'Web search settings',
  'create.yaml': 'Creative tools settings',
  'writing.yaml': 'Writing settings',
  'retention.yaml': 'Archive settings',
  'layout.yaml': 'Layout settings',
  layouts: 'Layout <name>',
  themes: 'Theme <name>',
  // The file's name is a number: a person reads the project's NAME, which the card gets from the side (`config.ask-side`).
  projects: 'Project settings',
};

/** What a person has to know of a file before a yes, whatever changes in it: what goes for good, what costs money, who reads it. */
const FILE_NOTES: Readonly<Record<string, string>> = {
  'loops.yaml': 'Loops start ferrets by themselves, which spends money. These are their limits.',
  'tidy.yaml': 'What Tidy clears is gone for good: the scratch files of ferrets that have stopped.',
  'search.yaml': 'A line with a key turns a paid service on: each search made with it can cost money.',
  'create.yaml': 'A line with a key turns a paid service on: each picture, voice or video made with it costs money.',
  'writing.yaml': 'Every ferret is told this text when it starts.',
  'retention.yaml': 'What is archived leaves the lists and can still be opened. Nothing is deleted by this.',
};
export const settingsFileNote = (path: string): string | undefined =>
  Object.hasOwn(FILE_NOTES, path) ? FILE_NOTES[path] : undefined;

/** The name of a settings file for a person; the path itself when nobody named it. */
export function settingsFileTitle(path: string): string {
  const cut = path.lastIndexOf('/');
  const key = cut < 0 ? path : path.slice(0, cut);
  const title = Object.hasOwn(FILE_TITLES, key) ? FILE_TITLES[key] : undefined;
  return title?.replace('<name>', () => path.slice(cut + 1).replace(/\.yaml$/u, '')) ?? path;
}

/** What a yes to settings does, in a few words: every file by name while that is short, else how many. */
export function changeWords(names: readonly string[], most = 50): string {
  const last = names.at(-1) ?? 'settings';
  const all = names.length < 2 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
  if (all.length <= most) return `Change ${all}`;
  return names.length === 1 ? 'Change a settings file' : `Change ${String(names.length)} settings files`;
}

interface GuardedSetting {
  readonly path: string;
  /** The setting, and everything under it; empty: the whole file. */
  readonly key: readonly string[];
  /** The one value a ferret may ask it to have (the guard on); absent: none. */
  readonly may?: unknown;
}

/**
 * WHAT A FERRET NEVER ASKS TO HAVE CHANGED, in the files it may name at all (`agent-reach.ts` keeps the door shut to every other file:
 * the passkey and lock rules, devices and their rights, the plugins file). What agents may control; a guard to go off or to
 * loosen its own judgement; the keys the Warden spends with; the lasting choices about saved sign-ins.
 */
export const GUARDED_SETTINGS: readonly GuardedSetting[] = [
  { path: 'limits.yaml', key: ['agentControl'] },
  { path: 'limits.yaml', key: ['enabled'], may: true },
  { path: 'warden.yaml', key: ['enabled'], may: true },
  { path: 'warden.yaml', key: ['guard'] },
  { path: 'warden.yaml', key: ['mayActAlone'] },
  { path: 'warden.yaml', key: ['jevActs'] },
  { path: 'warden.yaml', key: ['jev'] },
  { path: 'warden.yaml', key: ['decisionApi'] },
  { path: 'agenda.yaml', key: ['agendaNudge'], may: true },
  { path: 'accounts.yaml', key: [] },
];

const LOOKS = [['id'], ['label'], ['style'], ['palette'], ['light'], ['dark']] as const;
const PLACES = [['nav'], ['side'], ['top'], ['composer.tools'], ['panels'], ['density'], ['phone']] as const;

/**
 * ASKED ABOUT, NEVER WRITTEN: the files no ferret may write, of which it may ask for exactly these settings and what is under them (`*`: any one
 * name). This is a list of what MAY be asked: a file or a setting that nobody put here is never askable, so a new one is decided on purpose
 * (`packages/cli/tests/unit/setting-asks-table.test.ts` is red until it is sorted). Left out on purpose: whatever names a program, a folder or an address, whatever says
 * what may happen without a question, and the settings of ONE project but its runtime (`projects`): the request shows the project by its name, from `config.ask-title`; every other setting of a project's file is
 * left out, because nobody could tell which project it is by its number alone. A folder of files stands under its own name.
 */
export const ASKABLE_SETTINGS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  'loops.yaml': [['usdPerDay'], ['runsPerDay'], ['concurrentRuns'], ['startsPerMinute'], ['queueMax']],
  'board.yaml': [
    ['github', 'watch'],
    ['work', 'capacity', 'machine', 'maxRunning'],
    ['work', 'capacity', 'machine', 'usdPerDay'],
    ['work', 'capacity', 'defaultProject', 'maxRunning'],
    ['work', 'minCostUsd'],
  ],
  'terminals.yaml': [['perFerret'], ['global']],
  'watch.yaml': [['brokenAfter'], ['maxProbes']],
  'tidy.yaml': [
    ['scratch', 'enabled'],
    ['scratch', 'ttlHours'],
    ['scratch', 'perSweep'],
  ],
  'search.yaml': [['providers'], ['dailyCap']],
  'create.yaml': [['fal', 'key'], ['elevenlabs', 'key'], ['heygen', 'key'], ['limits', 'dailyUsd'], ['timeZone']],
  'writing.yaml': [['prompt']],
  'retention.yaml': [['kinds', '*', 'archiveAfter']],
  'layout.yaml': [['layout'], ['theme'], ...PLACES.map(place => ['overrides', ...place])],
  layouts: [['id'], ...PLACES],
  themes: LOOKS,
  // One project's settings: the runtime its ferrets start on (a name that already exists; it spends what that runtime spends).
  projects: [['defaults', 'runtime']],
};
const ONE_OF_A_FOLDER = /^([a-z]+)\/[a-z][a-z0-9-]{0,63}\.yaml$/u;
/** A project's settings file: its name is the project's id, a uuid that may begin with a digit. */
const PROJECT_FILE = /^(projects)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.yaml$/u;

/**
 * The project a file path names, when it is a project's settings file; `undefined` for any other path. A ferret's ask may carry ONE more setting
 * of such a file that is not in the file: `["accounts"]`, the Git accounts the project links (a list of account names), kept by Git accounts.
 */
export const projectOfPath = (path: string): string | undefined => PROJECT_FILE.exec(path)?.[2];
/** The one setting of a project's file that is kept outside it. */
export const OUTSIDE_SETTING = 'accounts';

/** What may be asked for in a file that is only asked about; `undefined`: it is none of those, by its exact path. */
const askableIn = (path: string): readonly (readonly string[])[] | undefined => {
  const name =
    path.endsWith('.yaml') && !path.includes('/')
      ? path
      : (ONE_OF_A_FOLDER.exec(path)?.[1] ?? PROJECT_FILE.exec(path)?.[1]);
  return name !== undefined && Object.hasOwn(ASKABLE_SETTINGS, name) ? ASKABLE_SETTINGS[name] : undefined;
};
/** Whether this is a file no ferret may write and may ask about. */
export const isAskedAbout = (path: string): boolean => askableIn(path) !== undefined;

/** The text of these is read whole before a yes, as it is and as it would be: it goes to every ferret. */
export const READ_WHOLE: readonly string[] = ['writing.yaml'];

/** Whether a ferret may ask for this one setting (`value` as it would be; `undefined`: taken away) in a file it may name or ask about. */
export const mayAskSetting = (path: string, key: readonly string[], value: unknown): boolean =>
  (askableIn(path)?.some(
    may => may.length <= key.length && may.every((part, at) => part === '*' || part === key[at]),
  ) ??
    true) &&
  GUARDED_SETTINGS.every(
    guarded =>
      guarded.path !== path ||
      !guarded.key.every((part, at) => key[at] === part) ||
      (guarded.may !== undefined && value === guarded.may),
  );

const Phase = z.enum(['open', 'restart', 'gone']);

/** One ask as the card draws it. */
export const FerretAskViewSchema = z.looseObject({
  id: z.string().min(1),
  /** Names exactly what is shown now: a yes carries it, so a yes never lands on something else. */
  etag: z.string().min(1),
  /**
   * `open`: waits for a yes or a no. `restart`: allowed, and it takes a restart. `gone`: it left, and `says` tells why; with `undo` it was allowed and
   * done, and can still be taken back.
   */
  phase: Phase,
  /** Plugins that turn on or off; absent when settings are asked for. */
  to: z.enum(['on', 'off']).optional(),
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
    .min(1)
    .optional(),
  /** What the settings files are called, when settings are asked for: kept when the ask is over and `files` is gone. */
  names: z.array(z.string().min(1)).min(1).optional(),
  /** Settings files that change, each with every changed line, whole. */
  files: z
    .array(
      z.looseObject({
        path: z.string().min(1),
        title: z.string().min(1),
        /** The file is not there yet. */
        isNew: z.boolean(),
        /** What a person has to know of this file, whatever changes in it. */
        note: z.string().optional(),
        /** What it loosens, in the program's words; empty: nothing. */
        loosens: z.array(z.string()),
        /**
         * Every setting that changes; no `from`: not set now, no `to`: taken away. `fromHolds` and `toHolds` say what that comes to
         * where the written value does not: nothing is written, or a share of something.
         */
        lines: z
          .array(
            z.looseObject({
              key: z.string(),
              name: z.string().optional(),
              from: z.string().optional(),
              fromHolds: z.string().optional(),
              to: z.string().optional(),
              toHolds: z.string().optional(),
            }),
          )
          .min(1),
      }),
    )
    .min(1)
    .optional(),
  /** The ferret's own words, as plain text. */
  why: z.string(),
  ferret: z.string().min(1),
  ferretName: z.string().optional(),
  raisedAt: z.string().min(1),
  /** The agenda item it was raised as. */
  ask: z.string().optional(),
  says: z.string().optional(),
  /** Allowed and done, and for a few seconds still to be taken back (`ferret-undo.ts`): on a `restart` or a `gone` card. */
  undo: FerretUndoViewSchema.optional(),
});
export type FerretAskView = z.infer<typeof FerretAskViewSchema>;
export const FerretAsksViewSchema = z.looseObject({ asks: z.array(FerretAskViewSchema) });

/** The person's answer. `later`: the restart of an allowed one is put off (the plugins start with the next restart). */
export const FerretAskAnswerBodySchema = z.strictObject({
  id: z.string().min(1).max(64),
  etag: z.string().min(1).max(128),
  answer: z.enum(['yes', 'no', 'later']),
});
export const FerretAskAnswerSchema = z.looseObject({
  outcome: z.enum(['allowed', 'refused', 'later']),
  restartNeeded: z.boolean(),
});

/** Every raise key of such an ask starts with this. */
export const FERRET_ASK_KEY_PREFIX = 'ferret-ask:';
