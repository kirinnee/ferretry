/**
 * Turning a plugin on or off, decided ONCE (docs/design/plugin-system.md §plugin switch): `fy plugin on|off` and the
 * daemon's `POST /v1/plugins/switch` both ask these functions, so there is no second opinion about what a switch means.
 * Pure: no file, no daemon, no words a command or a screen would say (each side words a refusal its own way).
 *
 * - Core pieces are never switched.
 * - Turning one off names what NEEDS it first; turning one on names what it needs that is off.
 * - Board, Agenda and Topics are three independent plugins that share one `work` line: turning one on turns `work` on AND
 *   writes an `off` line for each of the other two that was not on, so only the one asked for starts. Turning one of those
 *   on later turns its line to `on`.
 * - A plugin that starts off (`Manifest.startsOff`) is off without a line, so turning it on writes one.
 * - `plugins.yaml` is edited key by key, so a person's comments stay.
 */
import { z } from 'zod';
import { editConfigText, readConfigText, sameConfigValue } from '@ferretry/std/yaml';
import { WORK_PLUGINS } from './ids.ts';

/** `config/plugins.yaml` as a reader of it sees it: the kernel's own strict schema is what refuses a bad write. */
export const PluginsFileSchema = z.looseObject({
  work: z.enum(['on', 'off']).optional(),
  simple: z.enum(['on', 'off']).optional(),
  plugins: z.record(z.string(), z.enum(['on', 'off'])).default({}),
});
export type PluginsFile = z.infer<typeof PluginsFileSchema>;

/** The file's text as the plugin switches read it; `undefined` when it cannot be read as one. */
export function parsePluginsFile(text: string): PluginsFile | undefined {
  const read = readConfigText(text);
  const parsed = read.ok ? PluginsFileSchema.safeParse(read.read.value ?? {}) : undefined;
  return parsed?.success === true ? parsed.data : undefined;
}

/** What a plugin is made of, as far as who needs whom: the manifest's tokens, by port name. */
export interface GraphSubject {
  readonly id: string;
  readonly provides?: Readonly<Record<string, { readonly name: string }>>;
  readonly needs?: Readonly<Record<string, { readonly name: string }>>;
  readonly uses?: Readonly<Record<string, { readonly name: string }>>;
}

export interface PluginEdges {
  /** Plugins whose port this plugin cannot run without. */
  readonly needs: readonly string[];
  /** Plugins whose port this one uses when present. */
  readonly uses: readonly string[];
}

export interface PluginGraph {
  edges(id: string): PluginEdges;
  /** Plugins that need `id`, directly or through another plugin (turning `id` off stops them). */
  dependentsOf(id: string): readonly string[];
  /** Plugins that only use `id` when present (turning `id` off degrades them, it does not stop them). */
  usersOf(id: string): readonly string[];
}

/** Who needs whom, read from the manifests' `needs` and `uses` tokens (§2.4). */
export function buildPluginGraph(plugins: readonly GraphSubject[]): PluginGraph {
  const providers = new Map<string, string>();
  for (const plugin of plugins)
    for (const token of Object.values(plugin.provides ?? {}))
      if (!providers.has(token.name)) providers.set(token.name, plugin.id);
  const edgesById = new Map<string, PluginEdges>();
  const resolve = (tokens: GraphSubject['needs'], self: string): string[] =>
    [...new Set(Object.values(tokens ?? {}).map(token => providers.get(token.name)))].filter(
      (id): id is string => id !== undefined && id !== self,
    );
  for (const plugin of plugins)
    edgesById.set(plugin.id, { needs: resolve(plugin.needs, plugin.id), uses: resolve(plugin.uses, plugin.id) });
  const none: PluginEdges = { needs: [], uses: [] };
  const edges = (id: string): PluginEdges => edgesById.get(id) ?? none;
  return {
    edges,
    dependentsOf(id) {
      const found = new Set<string>();
      const visit = (target: string): void => {
        for (const plugin of plugins)
          if (!found.has(plugin.id) && edges(plugin.id).needs.includes(target)) {
            found.add(plugin.id);
            visit(plugin.id);
          }
      };
      visit(id);
      return [...found].sort();
    },
    usersOf(id) {
      return plugins
        .filter(plugin => edges(plugin.id).uses.includes(id))
        .map(plugin => plugin.id)
        .sort();
    },
  };
}

/** The plugin a switch is asked of. */
export interface SwitchSubject {
  readonly id: string;
  readonly title: string;
  readonly core: boolean;
}

export type SwitchRefusal =
  /** A core piece: never switched. */
  | { readonly kind: 'core'; readonly title: string }
  /** Turning it off stops these running plugins too; they were not confirmed. */
  | { readonly kind: 'needed-by'; readonly title: string; readonly ids: readonly string[] }
  /** Turning it on needs these, which are off; they were not confirmed. */
  | { readonly kind: 'needs-off'; readonly title: string; readonly ids: readonly string[] };

export type SwitchPlan =
  | {
      readonly kind: 'ok';
      /** What is written: the plugin and what its switch takes with it (dependents off, needs on). */
      readonly ids: readonly string[];
      /** What is said to start or stop: always `ids`, the plugins asked for (a work plugin never brings another with it). */
      readonly shown: readonly string[];
    }
  | { readonly kind: 'refused'; readonly refusal: SwitchRefusal };

export interface SwitchRequest {
  readonly subject: SwitchSubject;
  readonly to: 'on' | 'off';
  readonly graph: PluginGraph;
  /** Whether the daemon runs a plugin now; `undefined` when it is not known to it. */
  readonly running: (id: string) => boolean | undefined;
  /** The person confirmed what depends on it (`--with-dependents`). */
  readonly withDependents: boolean;
  /** The person confirmed what it needs (`--with-needs`). */
  readonly withNeeds: boolean;
}

/** What a switch means: refused with the reason, or the ids to write and the ones to say. */
export function planSwitch(request: SwitchRequest): SwitchPlan {
  const { subject, to, graph } = request;
  if (subject.core) return { kind: 'refused', refusal: { kind: 'core', title: subject.title } };
  const ids = [subject.id];
  if (to === 'off') {
    const running = graph.dependentsOf(subject.id).filter(plugin => request.running(plugin) === true);
    if (running.length > 0 && !request.withDependents)
      return { kind: 'refused', refusal: { kind: 'needed-by', title: subject.title, ids: running } };
    ids.push(...running);
  } else {
    const off = graph.edges(subject.id).needs.filter(plugin => request.running(plugin) === false);
    if (off.length > 0 && !request.withNeeds)
      return { kind: 'refused', refusal: { kind: 'needs-off', title: subject.title, ids: off } };
    ids.push(...off);
  }
  return { kind: 'ok', ids, shown: ids };
}

/**
 * `plugins.yaml` after `ids` are turned `to`, editing only the keys that change (comments stay).
 * `unreadable`: the file cannot be read as it is; `same`: it already says this.
 */
export type SwitchedText =
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'same' }
  | { readonly kind: 'text'; readonly text: string };

/** Which plugins are off without a line of their own; without this answer, none is. */
export type StartsOff = (id: string) => boolean;
const noneStartsOff: StartsOff = () => false;

/**
 * Two plugins a person knows by another word than their id: the plugin `loops` runs the WATCHES, and LOOPS are the plugin `rounds`, which is
 * off until its own line says otherwise. What is said about a switch names them as the screens do.
 */
const SPOKEN: Readonly<Record<string, string>> = { loops: 'Watches', rounds: 'Loops' };
/** The word a person reads for a plugin id: the id itself for every other one. */
export const spokenPlugin = (id: string): string => SPOKEN[id] ?? id;
/** The word that names this plugin alone in a command: its id, unless the screens call ANOTHER plugin by that word (`loops`: "watches"). */
export const pluginWord = (id: string): string =>
  Object.entries(SPOKEN).some(([other, word]) => other !== id && word.toLowerCase() === id)
    ? spokenPlugin(id).toLowerCase()
    : id;
/** Whether that word is in the plural: "Loops are off", but "Board is off". */
export const spokenAsMany = (id: string): boolean => SPOKEN[id] !== undefined;

/**
 * What is said beside a switch of `loops`, whose id still says what the plugin `rounds` is: on is watches alone, off ends both.
 * `roundsOn`: loops are on already, so nobody has to be told the way.
 */
export const switchNote = (id: string, to: 'on' | 'off', binary: string, roundsOn: boolean): string | undefined =>
  id !== 'loops'
    ? undefined
    : to === 'off'
      ? 'This ends the watches, and loops with them.'
      : roundsOn
        ? undefined
        : `For loops: ${binary} plugin on rounds`;

/** The file with `ids` turned `to`: only the keys that change. */
function switchedFile(
  before: PluginsFile,
  ids: readonly string[],
  to: 'on' | 'off',
  startsOff: StartsOff,
): PluginsFile {
  let work = before.work;
  const plugins = { ...before.plugins };
  for (const id of ids) {
    if (to === 'on') {
      if (WORK_PLUGINS.includes(id) && work !== 'on') {
        // Work comes on for the first time: the other work plugins were off with it, so each stays off by its own line.
        work = 'on';
        for (const other of WORK_PLUGINS) if (!ids.includes(other)) plugins[other] = 'off';
      }
      if (plugins[id] === 'off' || (plugins[id] === undefined && startsOff(id))) plugins[id] = 'on';
    } else if (!(WORK_PLUGINS.includes(id) && work !== 'on')) plugins[id] = 'off';
  }
  // A file with no `plugins:` that needs none stays as it is: an empty one would read as a change.
  const lines = before.plugins === undefined && Object.keys(plugins).length === 0 ? {} : { plugins };
  return { ...before, ...(work === undefined ? {} : { work }), ...lines };
}

export function switchedPluginsText(
  existing: string,
  ids: readonly string[],
  to: 'on' | 'off',
  startsOff: StartsOff = noneStartsOff,
): SwitchedText {
  const before = parsePluginsFile(existing);
  if (before === undefined) return { kind: 'unreadable' };
  const after = switchedFile(before, ids, to, startsOff);
  if (sameConfigValue(before, after)) return { kind: 'same' };
  return { kind: 'text', text: editConfigText(existing, after, before, undefined) };
}

/** Whether `plugins.yaml` says `simple: on`; `undefined` when it cannot be read as the file. */
export function simpleModeOf(text: string): boolean | undefined {
  const file = parsePluginsFile(text);
  return file === undefined ? undefined : file.simple === 'on';
}

/**
 * `plugins.yaml` with simple mode turned `to`, editing only that key (comments stay). Simple mode is one key, not a
 * plugin: it is not part of `planSwitch`. Turning it ON tightens (immediate); OFF loosens (the kernel holds it).
 */
export function switchedSimpleText(existing: string, to: 'on' | 'off'): SwitchedText {
  const before = parsePluginsFile(existing);
  if (before === undefined) return { kind: 'unreadable' };
  const after = { ...before, simple: to };
  if (to === 'off' && before.simple === undefined) return { kind: 'same' };
  if (sameConfigValue(before, after)) return { kind: 'same' };
  return { kind: 'text', text: editConfigText(existing, after, before, undefined) };
}

/** What a person is told when a plugin is switched while simple mode is on: the line is written, and changes nothing yet. */
export const SIMPLE_MODE_ON_NOTE = 'simple mode is on — this has no effect until you turn it off';

/** A plugin as simple mode reads it: its title, whether it is core or in the chat set, and whether it runs now. */
export interface SimpleModeSubject {
  readonly id: string;
  readonly title: string;
  readonly core?: boolean;
  readonly chatSet?: boolean;
  readonly on: boolean;
}

/** What turning simple mode ON does: the running plugins that go off, and the core and chat-set plugins that stay. */
export interface SimpleModePlan {
  readonly goesOff: readonly { readonly id: string; readonly title: string }[];
  readonly stays: readonly { readonly id: string; readonly title: string }[];
}

/** The one list the confirm in Settings and `fy daemon simple on` both show, so the two cannot disagree. */
export function simpleModePlan(plugins: readonly SimpleModeSubject[]): SimpleModePlan {
  const kept = (plugin: SimpleModeSubject): boolean => plugin.core === true || plugin.chatSet === true;
  const named = (plugin: SimpleModeSubject) => ({ id: plugin.id, title: plugin.title });
  return {
    goesOff: plugins.filter(plugin => plugin.on && !kept(plugin)).map(named),
    stays: plugins.filter(kept).map(named),
  };
}

/**
 * Whether the version IN EFFECT (the value as written, `ConfigFileRead.written`) already says `ids` are `to`. A held edit
 * is only THIS switch's when the version in effect does not say so already; otherwise the held part is some other change.
 * `false` when nothing is in effect or it is not a `plugins.yaml`.
 */
export function inEffectSays(
  written: unknown,
  ids: readonly string[],
  to: 'on' | 'off',
  startsOff: StartsOff = noneStartsOff,
): boolean {
  const parsed = PluginsFileSchema.safeParse(written ?? {});
  return parsed.success && sameConfigValue(parsed.data, switchedFile(parsed.data, ids, to, startsOff));
}

// ─── the wire of `POST /v1/plugins/switch` ──────────────────────────────────────────────────────────────────────────

/** The body: which plugin, which way, and the two confirmations a switch that takes others with it needs. */
export const PluginSwitchBodySchema = z.strictObject({
  id: z.string().min(1).max(64),
  to: z.enum(['on', 'off']),
  withDependents: z.boolean().optional(),
  withNeeds: z.boolean().optional(),
});
export type PluginSwitchBody = z.infer<typeof PluginSwitchBodySchema>;

/**
 * The answer. `applied`: `plugins.yaml` is written; `pending`: the edit loosens and waits for the owner (the file in
 * effect is unchanged); `unchanged`: the file already said it. `restartNeeded`: the daemon picks its plugins at boot, and
 * what it runs now differs from what was written (`ids`), so only a restart makes it so (never true while the edit is held).
 */
export const PluginSwitchAnswerSchema = z.strictObject({
  outcome: z.enum(['applied', 'pending', 'unchanged']),
  to: z.enum(['on', 'off']),
  /** What was written: the plugin and what its switch took with it. */
  ids: z.array(z.string()),
  /** What starts or stops: the plugins asked for, `ids`. */
  shown: z.array(z.string()),
  restartNeeded: z.boolean(),
  etag: z.string().optional(),
  /** Simple mode is on: the line was written but changes nothing until simple mode is turned off (`SIMPLE_MODE_ON_NOTE`). */
  simpleMode: z.boolean().optional(),
  /** `pending` only: what the owner is asked to confirm. */
  changes: z.array(z.string()).optional(),
});
export type PluginSwitchAnswer = z.infer<typeof PluginSwitchAnswerSchema>;

/** The `code` of a 409 that names plugins the person has not confirmed (the body carries `ids`). */
export const PLUGIN_SWITCH_NEEDS_CONFIRM = {
  'needed-by': 'plugin_needed_by',
  'needs-off': 'plugin_needs_off',
} as const;

/** `GET /v1/plugins/simple`: what turning simple mode on would stop and what it keeps (`simpleModePlan`). */
export const SimpleModePlanSchema = z.strictObject({
  goesOff: z.array(z.strictObject({ id: z.string(), title: z.string() })),
  stays: z.array(z.strictObject({ id: z.string(), title: z.string() })),
});
