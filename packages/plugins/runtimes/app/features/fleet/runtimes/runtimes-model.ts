/**
 * What the Runtimes tab and Add a runtime SAY — the pure half (docs/design/account-model.md §3.5, §4.4).
 *
 * The daemon resolves every runtime (its stack per harness, its model set, its fixed layer, whether it
 * can launch); this module only turns those answers into the words and choices on screen, so each one is
 * pinned by a test:
 *
 * - the name rule and its suggestion (R1, E16),
 * - which profiles fit a login's harness, and the note on the ones that only partly fit (P5, E14),
 * - "already uses this login and profile" (R4, E15),
 * - the model list with what this login cannot use struck through (K8, E23),
 * - the words on the Launch button (R5).
 */

import {
  type ComponentCatalog,
  type ComponentView,
  type LayeredProfileView,
  type MachineView,
  type RuntimeView,
  type WordsLogin,
  modelDisplayName,
  modelWords,
  profileDisplayName,
  runtimeWords,
} from '../../../../contract/index.ts';
import {
  type LoginEnvironmentVariable,
  type LoginStatusWord,
  type LoginView,
  OWN_KEY_VARIABLES,
  type ToolLoginView,
} from '@ferretry/plugin-logins/contract';
import { SCOPE_WORDS } from '../components/component-model.ts';
import { type HarnessKind, otherHarnessesShort, plural } from '../../../lib/logins-view.ts';
import {
  harnessName,
  harnessWords,
  isSupportedHarnessKey,
  unsupportedHarnessSentence,
} from '../../../../contract/harness-words.ts';

const NAME_PATTERN = /^[A-Za-z0-9-]+$/u;

/** The first free `<base>`, `<base>-2`, `<base>-3`, … */
export const uniqueName = (base: string, taken: ReadonlySet<string>): string => {
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${String(index)}`)) index += 1;
  return `${base}-${String(index)}`;
};

/** Letters, digits and dashes only, lower case. */
export const slug = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');

export interface NameProblem {
  readonly message: string;
  /** A name that would work, offered as "Use <suggestion>". */
  readonly suggestion?: string;
}

/** Why a runtime name cannot be used, or `null` (R1, E16). */
export const runtimeNameProblem = (
  name: string,
  runtimes: readonly RuntimeView[],
  machineName: string,
): NameProblem | null => {
  const taken = new Set(runtimes.map(runtime => runtime.name));
  if (name === '') return { message: 'Give the runtime a name.' };
  if (!NAME_PATTERN.test(name))
    return { message: 'Use only letters, digits and dashes.', suggestion: uniqueName(slug(name) || 'runtime', taken) };
  if (taken.has(name))
    return { message: `${name} is already a runtime on ${machineName}.`, suggestion: uniqueName(name, taken) };
  return null;
};

/** The word a runtime's name starts with: the CLI's short name (`claude`, `codex`), not the wire harness key. */
const runtimeNamePrefix = (harness: HarnessKind): string => harnessWords(harness)?.commandWord ?? harness;

/** The longest a stored name starts out: a number still fits after it (`RuntimeNameSchema` takes 64). */
const LONGEST_BASE = 56;

/**
 * The stored name: harness plus profile, made unique (`claude-default`, `claude-default-2`). A profile that was made for a runtime is
 * named after it already, so its prefix and number are not said again: a name never grows from one runtime to the next.
 */
export const suggestedRuntimeName = (
  harness: HarnessKind,
  profile: string,
  runtimes: readonly RuntimeView[],
): string => {
  const prefix = runtimeNamePrefix(harness);
  const said = slug(profile)
    .replace(new RegExp(`^${prefix}-`, 'u'), '')
    .replace(/(-\d+)+$/u, '');
  return uniqueName(
    `${prefix}-${said || 'runtime'}`.slice(0, LONGEST_BASE).replace(/-+$/u, ''),
    new Set(runtimes.flatMap(runtime => [runtime.name, runtime.label?.toLowerCase() ?? runtime.name])),
  );
};

/**
 * The one line under the Name of a runtime that takes a sign-in other runtimes already use: who shares the account, and that the limits
 * are shared too. `names` are the runtimes' names as the rows show them, the new one last.
 */
export const sharedAccountWords = (names: readonly string[]): string => {
  const last = names.at(-1) ?? '';
  const first = names.slice(0, -1).join(', ');
  return `${first} and ${last} will ${names.length > 2 ? 'all' : 'both'} use this account and share its limits.`;
};

/** A one-year Claude token is kept like a key, but the person's plan pays, not a key. */
const PLAN_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';
const CLIS: readonly string[] = ['claude-code', 'codex'];

/**
 * The variables of a login that a launch gives `harness`, by the rule Logins launches with: Claude Code and Codex get the shared ones and
 * their own part; a tool with a part of its own gets that part alone; every other tool gets the shared ones and both CLI parts. A part's
 * variable wins over a shared one of its name, and a tool's own key goes to that tool only.
 */
const givenTo = (
  variables: readonly LoginEnvironmentVariable[],
  harness: string,
): readonly LoginEnvironmentVariable[] => {
  const ownPart = variables.filter(variable => variable.tool === harness);
  if (ownPart.length > 0) return ownPart;
  const ownKey = new Map<string, string>(Object.entries(OWN_KEY_VARIABLES)).get(harness);
  const others: readonly string[] = Object.values(OWN_KEY_VARIABLES);
  const given = variables.filter(
    ({ name, tool, harness: part }) =>
      tool === undefined &&
      (part === undefined || part === harness || !CLIS.includes(harness)) &&
      (ownKey === undefined ? !others.includes(name) : name === ownKey),
  );
  // The shared ones stand first in a login's list, so the later one of a name is the part's.
  return [...new Map(given.map(variable => [variable.name, variable])).values()];
};

/**
 * WHO PAYS, on a runtime's own page: the key it names, by the name it is kept under (never its value). Nothing for a login that is a
 * sign-in, that holds no key for this tool (a server of one's own), or that is a plan's token. A wrong word is worse than none.
 */
export const paysWithKey = (login: LoginView | undefined, harness: string): string | undefined => {
  const held = login?.store === 'environment' ? login.environment : undefined;
  const variables = held?.variables ?? [];
  const rests: readonly string[] = (held?.restingParts ?? []).map(({ half }) =>
    half === 'claude' ? 'claude-code' : half,
  );
  // A tool that borrows the CLI parts may or may not be given the one that rests: not known, so not said.
  const borrows = !CLIS.includes(harness) && !variables.some(variable => variable.tool === harness);
  if (rests.includes(harness) || (borrows && rests.length > 0)) return undefined;
  const given = givenTo(variables, harness);
  if (given.some(variable => variable.name === PLAN_TOKEN)) return undefined;
  const [first, ...more] = new Set(given.flatMap(variable => (variable.kind === 'secret' ? variable.secrets : [])));
  if (first === undefined) return undefined;
  return more.length === 0
    ? `This runtime pays with the key ${first}.`
    : `This runtime pays with a key of this login: ${[first, ...more].join(', ')}.`;
};

/** A runtime that already uses this login and profile (R4, E15). */
export const sameLoginAndProfile = (
  runtimes: readonly RuntimeView[],
  credentialId: string,
  profile: string,
): RuntimeView | undefined =>
  runtimes.find(runtime => runtime.credential.id === credentialId && runtime.profile === profile);

/** What a login that drives no tool says of a profile: nothing can run, so nothing fits. */
const NO_TOOL: ProfileFit = { fits: false, reason: 'This login drives no tool' };

export type ProfileFit =
  | { readonly fits: true; readonly notes: readonly string[] }
  | { readonly fits: false; readonly reason: string };

/**
 * Whether a profile can be used with a login of this harness, and what to say about it (P5, P7, E14).
 * Its scope decides first: a Generic profile or one for this harness fits; one for the other harness
 * does not ("Codex only — this login is Claude Code"); a mixed one written before P7 does not either,
 * and says which layers disagree.
 */
export const profileFit = (
  profile: LayeredProfileView,
  harness: HarnessKind,
  registered = false,
  nativePin?: {
    readonly model: string | undefined;
    readonly choices: readonly { readonly id: string; readonly available?: boolean }[];
  },
): ProfileFit => {
  // A harness Runtimes has no behaviour for fits nothing: said in the one sentence, never judged as Claude or Codex.
  if (!isSupportedHarnessKey(harness)) {
    if (!registered || !profile.layers.every(reference => reference.startsWith('modelSets/')))
      return { fits: false, reason: unsupportedHarnessSentence(harness) };
    return profile.layers.length === 0 ||
      (nativePin?.model !== undefined &&
        nativePin.choices.some(choice => choice.id === nativePin.model && choice.available !== false))
      ? { fits: true, notes: [] }
      : { fits: false, reason: 'This profile’s model is not available on this login' };
  }
  if (profile.scope.kind === 'mixed') return { fits: false, reason: profile.scope.sentence };
  if (profile.scope.scope !== 'generic' && profile.scope.scope !== harness)
    return { fits: false, reason: `${SCOPE_WORDS[profile.scope.scope]} — this login is ${harnessName(harness)}` };
  const stack = profile.harnesses.find(candidate => candidate.harness === harness);
  if (stack === undefined) return { fits: true, notes: [] };
  if (!stack.available.available) return { fits: false, reason: stack.available.reason };
  const notes: string[] = [];
  if (stack.skipped.length > 0)
    notes.push(`${otherHarnessesShort(harness)} settings will be skipped on ${harnessName(harness)}`);
  if (stack.partial.length > 0) notes.push(`Partly supported on ${harnessName(harness)}`);
  return { fits: true, notes };
};

/**
 * Add runtime's profile choices: every profile with its fit against the CLI it would run for this login
 * (`runsHarness`), the ones this login can use first, each group keeping the catalogue's order — so a
 * Codex-only profile sits below a Claude Code login's choices, disabled with its reason.
 */
export const profilesFitFirst = (
  profiles: readonly LayeredProfileView[],
  harnesses: readonly HarnessKind[],
  chosen: HarnessKind | null = null,
): readonly { readonly profile: LayeredProfileView; readonly fit: ProfileFit }[] => {
  const all = profiles.map(profile => {
    const harness = runsHarness(harnesses, chosen, profile);
    return { profile, fit: harness === undefined ? NO_TOOL : profileFit(profile, harness) };
  });
  return [...all.filter(entry => entry.fit.fits), ...all.filter(entry => !entry.fit.fits)];
};

/**
 * The CLI a profile runs for a login, for Add a runtime (docs/provider-presets.md). A login that drives
 * one CLI runs it. One that drives both runs the CLI the person chose under **Runs**; when they have not
 * chosen, the one the profile is scoped to, else the login's first — so a Codex-only profile fits a
 * Claude + Codex login by running Codex.
 */
export const runsHarness = (
  harnesses: readonly HarnessKind[],
  chosen: HarnessKind | null,
  profile?: LayeredProfileView,
): HarnessKind | undefined => {
  const first = harnesses[0];
  if (harnesses.length < 2) return first;
  if (chosen !== null) return chosen;
  const scope = profile?.scope.kind === 'scoped' ? profile.scope.scope : 'generic';
  return scope === 'generic' ? first : scope;
};

/** "9 parts" for a profile row; its scope is the badge beside it. */
export const profileSummary = (profile: LayeredProfileView, harness?: HarnessKind): string => {
  const stack = profile.harnesses.find(candidate => candidate.harness === harness) ?? profile.harnesses[0];
  return plural(stack === undefined ? 0 : stack.applied.length + stack.skipped.length, 'part');
};

/**
 * The agents a login is OFFERED for when something new is made on it: the daemon's `offeredFor`, else every agent that can run it
 * (`harnesses`). A runtime set up another way keeps running; this only decides what the Add page and the counts offer.
 */
export const offeredAgents = (login: Pick<PickableLogin, 'harnesses' | 'offeredFor'>): readonly HarnessKind[] =>
  login.offeredFor ?? login.harnesses;

/** The name a person gave a runtime, when it is not its CLI name; `undefined` otherwise. */
export const calledOf = (runtime: {
  readonly name: string;
  readonly label?: string | undefined;
}): string | undefined =>
  runtime.label === undefined || runtime.label.trim() === '' || runtime.label === runtime.name
    ? undefined
    : runtime.label;

/** Whether this runtime's harness is installed here (R5, E29). */
export const harnessInstalled = (machine: MachineView | null, harness: HarnessKind): boolean =>
  machine === null || machine.tools.some(tool => tool.harness === harness && tool.installed);

/**
 * What Add a runtime picks a runtime's sign-in from: a login record, or a tool signed in on the machine itself. A
 * `LoginView` is one, as it is.
 */
export interface PickableLogin extends WordsLogin {
  readonly harnesses: readonly HarnessKind[];
  /** The agents the daemon offers this login for NEWLY (narrower than `harnesses`); absent: every one of `harnesses`. */
  readonly offeredFor?: readonly HarnessKind[] | undefined;
  readonly status: { readonly word: LoginStatusWord; readonly planType?: string | undefined };
  /** The sign-in is the tool's own CLI's, once per machine: no login record is read or spent. */
  readonly machine?: { readonly label: string; readonly signedIn: string };
  /** An own account of a tool that signs in by itself: its name, and why nothing starts on it now. */
  readonly account?: { readonly label: string; readonly problem?: string | undefined };
}

/**
 * The tools whose own CLI holds the machine's one sign-in (the machine's `signIn: 'machine'` fact, never a tool's name),
 * installed here: each offered as a pick that needs no login record. The id is the tool's key,
 * which is the login id the daemon reads its models under (`nativeModels`).
 */
export const machineSignInLogins = (machine: MachineView | null): readonly PickableLogin[] =>
  (machine?.tools ?? [])
    .filter(tool => tool.signIn === 'machine' && tool.installed)
    .map(tool => ({
      id: tool.harness,
      harness: tool.harness,
      harnesses: [tool.harness],
      store: 'host' as const,
      status: { word: 'checking' as const },
      machine: {
        label: tool.label,
        // Ferretry cannot read whether the tool is signed in, so these words never say it is.
        signedIn: 'Uses the sign-in this computer already has',
      },
    }));

/** The own accounts of those tools (Logins' `tool-logins`), each a pick of its own beside this computer's sign-in: a person chooses, nothing else does. */
export const ownAccountLogins = (accounts: readonly ToolLoginView[] = []): readonly PickableLogin[] =>
  accounts.map(account => ({
    id: account.id,
    harness: account.harness,
    harnesses: [account.harness],
    store: 'ferretry' as const,
    label: account.label ?? account.id,
    status: {
      word:
        account.signedIn === 'yes'
          ? ('ready' as const)
          : account.signedIn === 'no'
            ? ('needs_sign_in' as const)
            : ('checking' as const),
    },
    account: { label: account.label ?? account.id, problem: account.problem },
  }));

/** The Launch button's words (R5): "Launch claude-default", or why it cannot. */
export const launchLabel = (
  runtime: RuntimeView,
  machineName: string,
  online: boolean,
  shownName: string = runtimeWords([runtime], undefined).get(runtime.name)?.name ?? runtime.name,
): string => {
  if (!online) return `Waiting for ${machineName}`;
  return runtime.launch.available ? `Launch ${shownName}` : runtime.launch.reason;
};

/** The row under a runtime's name: "you@example.com (studio laptop) · Default profile · Sonnet 5.5". */
export const runtimeDefaultModel = (runtime: RuntimeView): string =>
  runtime.discovery !== undefined
    ? runtime.discovery.default === undefined
      ? runtime.discovery.ownDefault === true
        ? 'The tool picks the model'
        : 'Choose a model'
      : modelDisplayName(runtime.discovery.default, runtime.discovery.choices)
    : runtime.modelSet.source === 'model-set'
      ? runtime.modelSet.default === undefined
        ? 'No model available'
        : modelDisplayName(runtime.modelSet.default, runtime.models?.choices)
      : 'Harness default';

/** The model a ferret on this runtime starts with, in words; `undefined` when it is left to the harness or picked at the start. */
export const runtimeModelWords = (runtime: RuntimeView): string | undefined => {
  const id =
    runtime.discovery?.default ??
    runtime.models?.default ??
    (runtime.modelSet.source === 'model-set' ? runtime.modelSet.default : undefined);
  return id === undefined ? undefined : modelWords(id, runtime.discovery?.choices ?? runtime.models?.choices);
};

/** The model line of a tool, in words only: what a ferret on this runtime starts with. */
export const runtimeRowModel = (runtime: RuntimeView): string => {
  if (
    runtime.discovery === undefined &&
    runtime.modelSet.source !== 'model-set' &&
    runtime.models?.default === undefined
  )
    return 'The tool picks the model';
  const id = runtime.discovery?.default ?? runtime.models?.default;
  if (id === undefined && runtime.discovery?.ownDefault === true) return 'The tool picks the model';
  return id === undefined
    ? modelWords(runtimeDefaultModel(runtime))
    : modelWords(id, runtime.discovery?.choices ?? runtime.models?.choices);
};

const FEW = 4;
/** "Main instructions, House rules", "a, b, c, d and 9 more". */
const someOf = (names: readonly string[]): string =>
  names.length <= FEW + 1
    ? names.join(', ')
    : `${names.slice(0, FEW).join(', ')} and ${String(names.length - FEW)} more`;

const thinkingWords = (runtime: RuntimeView): string => {
  const choices = runtime.discovery?.choices ?? runtime.models?.choices ?? [];
  const start = runtime.discovery?.default ?? runtime.models?.default;
  const choice = choices.find(each => each.id === start);
  if (choice === undefined) return 'Picked when you start a ferret';
  if (choice.efforts.length === 0) return 'This model has no thinking levels';
  return choice.defaultEffort === undefined
    ? 'Picked when you start a ferret'
    : `${choice.defaultEffort.charAt(0).toUpperCase()}${choice.defaultEffort.slice(1)}, unless you pick another when you start a ferret`;
};

/** One line of "How its ferrets work". */
export interface HowLine {
  readonly name: 'Model' | 'Thinking' | 'Instructions' | 'Tools' | 'Settings';
  readonly words: string;
}

/** What a ferret on this runtime starts with, read from what its profile really applies to it. */
export const howItWorks = (runtime: RuntimeView): readonly HowLine[] => {
  const named = (...kinds: readonly ComponentView['kind'][]): readonly string[] =>
    runtime.stack.applied.flatMap(reference => {
      const slash = reference.indexOf('/');
      return kinds.some(kind => kind === reference.slice(0, slash)) ? [reference.slice(slash + 1)] : [];
    });
  const instructions = named('instructions');
  const tools = named('mcp', 'skills');
  const settings = named('settings', 'hooks');
  return [
    { name: 'Model', words: runtimeRowModel(runtime) },
    { name: 'Thinking', words: thinkingWords(runtime) },
    { name: 'Instructions', words: instructions.length === 0 ? 'None added' : someOf(instructions) },
    { name: 'Tools', words: tools.length === 0 ? 'Only the ones it comes with' : `Its own, and ${someOf(tools)}` },
    ...(settings.length === 0 ? [] : [{ name: 'Settings' as const, words: someOf(settings) }]),
  ];
};

/** Said when changing it changes others too. */
export const sharedWith = (runtime: RuntimeView, profile: LayeredProfileView | undefined): string | null => {
  const others = profile?.usedBy.filter(name => name !== runtime.name).length ?? 0;
  return others === 0
    ? null
    : `${plural(others, 'other runtime')} ${others === 1 ? 'works' : 'work'} the same way: a change here changes ${others === 1 ? 'it' : 'them'} too.`;
};

export interface ModelRow {
  readonly id: string;
  /** The model as a person says it (its catalog's label, else the id). */
  readonly name: string;
  readonly available: boolean;
  readonly isDefault: boolean;
}

/** The model set as rows: struck-through models this login cannot use, and the default marked (E23). */
export const modelRows = (runtime: RuntimeView): readonly ModelRow[] =>
  runtime.discovery !== undefined
    ? runtime.discovery.choices.map(choice => ({
        id: choice.id,
        name: choice.label ?? choice.id,
        available: choice.available,
        isDefault: choice.id === runtime.discovery?.default,
      }))
    : runtime.modelSet.source === 'model-set'
      ? runtime.modelSet.models.map(model => ({
          id: model.id,
          name: modelDisplayName(model.id, runtime.models?.choices),
          available: model.available,
          isDefault: runtime.modelSet.source === 'model-set' && model.id === runtime.modelSet.default,
        }))
      : [];

/** The sentence under the model list. */
export const modelSetNote = (runtime: RuntimeView): string => {
  if (runtime.discovery !== undefined)
    return runtime.discovery.default === undefined
      ? runtime.discovery.ownDefault === true
        ? 'No model is named for this tool. A blank model starts on the tool’s own default.'
        : 'Choose a model when starting a ferret. No exact catalog default is available.'
      : 'Models from the verified models.dev snapshot. The default matches this login’s curated catalog.';
  if (runtime.modelSet.source === 'harness-default')
    return 'No model set in this profile. The harness picks its own default.';
  const from = `From the profile ${profileDisplayName(runtime.profile)}.`;
  if (runtime.modelSet.note !== undefined) return `${from} ${runtime.modelSet.note}`;
  if (runtime.modelSet.default === undefined)
    return `${from} None of its models are available on this login, so this runtime can't pick one.`;
  if (runtime.modelSet.default !== runtime.modelSet.declaredDefault)
    return `${from} Its default, ${runtime.modelSet.declaredDefault}, isn't available on this login, so this runtime starts on ${runtime.modelSet.default}, the first one that is.`;
  return from;
};

/** The six kinds as a layer row names them. Never the word "component". */
export const KIND_NAMES: Readonly<Record<ComponentView['kind'], string>> = {
  instructions: 'Instructions',
  mcp: 'MCP server',
  skills: 'Skills',
  settings: 'Settings',
  hooks: 'Hooks',
  modelSets: 'Model set',
};

export interface LayerRow {
  /** As the profile names it: `<kind>/<name>` or `profile/<name>`. */
  readonly reference: string;
  /** "Instructions · Main instructions", "Profile · Default". */
  readonly title: string;
  /** "Used as a base", "Claude Code only", "Partly supported on Codex", a warning. */
  readonly notes: readonly string[];
  /** This harness skips it. */
  readonly skipped: boolean;
}

const componentFor = (catalog: ComponentCatalog | null, reference: string): ComponentView | undefined =>
  catalog?.kinds.flatMap(group => group.components).find(component => component.reference === reference);

/**
 * A profile's own layers, newest on top (§4.2), each with the notes a reader needs. A layer this
 * harness skips says so.
 */
export const layerRows = (
  profile: LayeredProfileView,
  catalog: ComponentCatalog | null,
  harness: HarnessKind,
): readonly LayerRow[] => {
  const stack = profile.harnesses.find(candidate => candidate.harness === harness);
  const skipped = new Set(stack?.skipped.map(entry => entry.reference) ?? []);
  return [...profile.layers].reverse().map(reference => {
    const slash = reference.indexOf('/');
    const kind = reference.slice(0, slash);
    const name = reference.slice(slash + 1);
    if (kind === 'profile') return { reference, title: `Profile · ${name}`, notes: ['Used as a base'], skipped: false };
    const component = componentFor(catalog, reference);
    const notes: string[] = [];
    if (component?.harness !== undefined) notes.push(`${harnessName(component.harness)} only`);
    for (const partial of component?.partial ?? []) notes.push(`Partly supported on ${harnessName(partial.harness)}`);
    notes.push(...(component?.warnings ?? []));
    const title = `${KIND_NAMES[kind as ComponentView['kind']] ?? kind} · ${name}`;
    return { reference, title, notes, skipped: skipped.has(reference) };
  });
};

/** "2 layers · 9 parts · 1 skipped on Codex" for the profile row on a runtime's page. */
export const runtimeProfileLine = (runtime: RuntimeView, profile: LayeredProfileView | undefined): string => {
  const parts = runtime.stack.applied.length + runtime.stack.skipped.length;
  const layers = profile === undefined ? '' : `${plural(profile.layers.length, 'layer')} · `;
  const skipped =
    runtime.stack.skipped.length === 0
      ? ''
      : ` · ${String(runtime.stack.skipped.length)} skipped on ${harnessName(runtime.harness)}`;
  return `${layers}${plural(parts, 'part')}${skipped}`;
};

/** The runtime Add a login makes on the login it adds: which CLI it runs, on which profile, by what name. */
export interface FirstRuntime {
  readonly harness: HarnessKind;
  readonly profile: string;
  readonly name: string;
  /** No runtime on the machine runs this CLI yet, so the runtime is made unless the person says not to. */
  readonly needed: boolean;
}

/**
 * The runtime for a new login that drives `harnesses`: the first of them a profile runs — the profile a
 * runtime of that CLI already uses, else the first that fits — with the suggested name. `null` when no
 * profile runs any of them, so there is nothing to make it from.
 */
export const firstRuntimeFor = (
  harnesses: readonly HarnessKind[],
  runtimes: readonly RuntimeView[],
  profiles: readonly LayeredProfileView[],
): FirstRuntime | null => {
  for (const harness of harnesses) {
    const profile =
      runtimes.find(runtime => runtime.harness === harness)?.profile ??
      profiles.find(candidate => profileFit(candidate, harness).fits)?.name;
    if (profile === undefined) continue;
    return {
      harness,
      profile,
      name: suggestedRuntimeName(harness, profile, runtimes),
      needed: !runtimes.some(runtime => runtime.harness === harness),
    };
  }
  return null;
};
