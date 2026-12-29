/**
 * "WHICH AI TOOLS SHOULD YOUR FERRETS USE?" AS DATA (pure: no React, no storage, no clock, no network).
 *
 * The first page of setup asks which AI tools the person wants. The answer decides which harness segments the run walks (the flow
 * marks every page of an unpicked segment not needed, flow-model.ts `applyPicked`); nothing is written by choosing, and Next
 * installs the ticked tools Ferretry can install.
 *
 *   - Every harness listed is the registry's (`GET /v1/onboarding` `harnesses`, each with the daemon's own `install` fact): nothing
 *     here names Claude Code, Codex or Antigravity but the one rule that Claude Code is the recommended tool and comes first. A
 *     harness plugin that appears later is listed with no edit.
 *   - THE TICK RULE: a tool is ticked iff it is installed (`install.found === true`), until the person chooses. A tool whose
 *     `install` is still absent is "Checking…" and ticked by nothing; the page asks once more shortly after, so the tick arrives with
 *     the fact. Signed in or not only changes the row's words.
 *   - FERRETRY FREE and FERRETRY STRICT (`ferretry-free`, `ferretry-strict`) are TWO rows, each ticked on its own: there is nothing to
 *     install, so ticking one installs nothing. Both are ticked by default iff no other tool is installed (and none is still being
 *     checked, so the tick never flips a moment later); installed tools keep the tick rule above.
 *   - ONE LIST, ONE ORDER: every tool stands in the order logins/contract/tool-order.ts owns; installed or not changes only what the
 *     row says, never its place.
 *   - A tool that is not installed is pickable only when Ferretry can install it (the machine scan's plan is runnable);
 *     otherwise the row says how to get it and is left alone. A row says HOW it gets here (a pinned copy: "Downloads the official release, checked first"; a manager plan: the command it runs), and
 *     "(pinned)" when it is Ferretry's own pinned, verified download (the plan's `pinned` fact).
 *   - "Other models" opens the provider list FROM THE CATALOG (`GET /v1/logins/presets`): nothing here names Kimi, GLM or DeepSeek.
 *     Each ticked provider then asks "Which harness runs it?", offering only the harnesses that have an offered half for it.
 *   - The answer is memory of this run (two comma lists of plugin ids) and nothing else.
 */
import { inToolOrder, loginWayOf } from '@ferretry/plugin-logins/contract';
import type { ToolInstallPlan } from '@ferretry/plugin-runtimes/contract';
import type { ToolModel } from '@ferretry/plugin-runtimes/import-kit';
import { z } from 'zod';
import type { HarnessView } from '../../../contract/index.ts';

/**
 * A registry harness with its install fact. Its `key` is the ONE name for it: the catalog's preset halves name a harness by its
 * plugin id (`claude-code`, `codex`; logins/contract/wire.ts), and the flow's pages belong to the plugin of that id.
 */
export type Harness = HarnessView;

/** The harness setup recommends: the one the product is built around. */
const LEADING_HARNESS = 'claude-code';

/** The registry's harnesses in the order the page lists them and the run walks them: the one tool order, tools it does not name after, as the registry gave them. */
export const listedHarnesses = (installed: readonly Harness[]): readonly Harness[] =>
  inToolOrder(installed, harness => harness.key);

/**
 * The two harness keys of Ferretry's own agent. The ferretry-harness contract owns them (`HARNESS_KEYS`); they are spelled here
 * because importing that contract would add a workspace dependency and a `consumes` line to this plugin. The install fact on the
 * wire carries no `source` yet, so the key is what says "built in". A declared GAP until the wire carries the source.
 */
const BUILTIN_KEYS: readonly string[] = ['ferretry-free', 'ferretry-strict'];

/** Whether a harness is Ferretry's own, built-in agent. */
export const isBuiltin = (harness: { readonly key: string }): boolean => BUILTIN_KEYS.includes(harness.key);

/** Whether the daemon has answered, and said the tool is on this machine. */
export const isInstalled = (harness: Harness): boolean => harness.install?.found === true;

/** A built-in harness the machine can run: offered and ticked only when its own install fact says found (the stub says not built yet). */
export const isOffered = (harness: Harness): boolean => isBuiltin(harness) && isInstalled(harness);

/** The daemon's own reason when its look at a tool failed: it is not an answer, so the page asks again. */
const COULD_NOT_CHECK = /could not be checked/iu;

/** Whether the page does not yet KNOW if the tool is here: no fact yet, or the fact says the look failed. It keeps asking while any row is so. */
export const isUnchecked = (harness: Harness): boolean =>
  harness.install === undefined || (!harness.install.found && COULD_NOT_CHECK.test(harness.install.reason));

/** Whether a harness is the recommended one. */
export const isRecommended = (harness: Harness): boolean => harness.key === LEADING_HARNESS;

/** The preset fields this page reads (the catalog row is wider; a field not named here is not used). */
const PresetRowSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  offered: z.object({ available: z.boolean() }),
  halves: z.array(z.object({ harness: z.string(), offered: z.object({ available: z.boolean() }) })),
});

export const PresetCatalogSchema = z.object({ presets: z.array(PresetRowSchema) });

/** One provider the person can pick under Others: its label and the installed harnesses that can run it. */
export interface Provider {
  readonly id: string;
  readonly label: string;
  /** Installed harness keys, in the order the run walks them. */
  readonly harnesses: readonly string[];
}

/** The providers the catalog offers that an installed harness can run, in catalog order; the rest are not shown. */
export function providersOf(
  catalog: z.infer<typeof PresetCatalogSchema>,
  installed: readonly Harness[],
): readonly Provider[] {
  const harnessKeys = listedHarnesses(installed).map(harness => harness.key);
  const seen = new Set<string>();
  const providers: Provider[] = [];
  for (const preset of catalog.presets) {
    if (!preset.offered.available || seen.has(preset.id)) continue;
    const usable = new Set(preset.halves.filter(half => half.offered.available).map(half => half.harness));
    const harnesses = harnessKeys.filter(key => usable.has(key));
    if (harnesses.length === 0) continue;
    seen.add(preset.id);
    providers.push({ id: preset.id, label: preset.label, harnesses });
  }
  return providers;
}

/**
 * What the person ticked: the harnesses (by key), and `others` maps a ticked provider to the harness that runs it. `decided` is set
 * the first time the person ticks or unticks a tool; until then the ticks FOLLOW the install facts (`resolvedPick`), so the tick a late
 * fact brings is never frozen out by an earlier, empty memory.
 */
export interface Pick {
  readonly ticked: readonly string[];
  readonly others: Readonly<Record<string, string>>;
  readonly decided?: true;
}

/** What a first-time run starts with: every tool that is installed, ticked. Nothing is ticked while the facts are still being read. */
export function defaultPick(installed: readonly Harness[]): Pick {
  const listed = listedHarnesses(installed);
  const others = listed.filter(harness => !isBuiltin(harness));
  const found = others.filter(isInstalled).map(harness => harness.key);
  // Ferretry is ticked only when no other tool is installed AND none is still being checked.
  const builtIn =
    found.length === 0 && !others.some(isUnchecked) ? listed.filter(isOffered).map(harness => harness.key) : [];
  return { ticked: [...found, ...builtIn], others: {} };
}

/** The pick after the page's ticked rows changed: every row is one harness, so the ids are the keys. */
export const withTickedKeys = (pick: Pick, keys: readonly string[]): Pick => ({
  ...pick,
  decided: true,
  ticked: [...keys],
});

/** The pick as the page shows it: the person's own choice when they made one, otherwise the tick rule over the facts known now. */
export const resolvedPick = (pick: Pick, installed: readonly Harness[]): Pick =>
  pick.decided === true ? pick : { ...pick, ticked: defaultPick(installed).ticked };

/** Ticks or unticks a harness. */
export const withTicked = (pick: Pick, key: string, on: boolean): Pick => ({
  ...pick,
  decided: true,
  ticked: on
    ? pick.ticked.includes(key)
      ? pick.ticked
      : [...pick.ticked, key]
    : pick.ticked.filter(each => each !== key),
});

/** Ticks a provider with its first harness; the harness is the one the person already chose when it is still offered. */
export function withProvider(pick: Pick, provider: Provider, on: boolean): Pick {
  const others = { ...pick.others };
  if (!on) delete others[provider.id];
  else {
    const first = provider.harnesses[0];
    if (first !== undefined) others[provider.id] = first;
  }
  return { ...pick, others };
}

/** Chooses which harness runs a ticked provider (only one it offers). */
export function withHarness(pick: Pick, provider: Provider, harness: string): Pick {
  if (pick.others[provider.id] === undefined || !provider.harnesses.includes(harness)) return pick;
  return { ...pick, others: { ...pick.others, [provider.id]: harness } };
}

/** The plugin ids of the segments the pick walks (`on`) and the ones it leaves out (`off`), each in the order the run walks them. */
export interface Segments {
  readonly on: readonly string[];
  readonly off: readonly string[];
}

/** Flattens a pick into the segments it walks: registry harnesses in listed order, whether picked directly or as the harness of a provider. */
export function segmentsOf(pick: Pick, providers: readonly Provider[], installed: readonly Harness[]): Segments {
  const wanted = new Set<string>(pick.ticked);
  for (const provider of providers) {
    const harness = pick.others[provider.id];
    if (harness !== undefined && provider.harnesses.includes(harness)) wanted.add(harness);
  }
  const listed = listedHarnesses(installed);
  const on = listed.filter(harness => wanted.has(harness.key)).map(harness => harness.key);
  const off = listed.filter(harness => !wanted.has(harness.key)).map(harness => harness.key);
  return { on, off };
}

/** Whether the pick walks no harness at all: there is then nothing to set up, so Next is held (agents-page.tsx). */
export const isEmptyPick = (pick: Pick, providers: readonly Provider[], installed: readonly Harness[]): boolean =>
  segmentsOf(pick, providers, installed).on.length === 0;

/**
 * The memory patch for a pick: the segments the run walks (`agentsOn` / `agentsOff`, read back by the flow: flow-model.ts `pickedOf`)
 * and the pick itself (`agentsPick`), so Back to this page shows what was ticked instead of the default.
 */
export function memoryOfPick(
  pick: Pick,
  providers: readonly Provider[],
  installed: readonly Harness[],
): { readonly agentsOn: string; readonly agentsOff: string; readonly agentsPick: string } {
  const segments = segmentsOf(pick, providers, installed);
  return { agentsOn: segments.on.join(','), agentsOff: segments.off.join(','), agentsPick: JSON.stringify(pick) };
}

const PickSchema = z.object({
  ticked: z.array(z.string()),
  others: z.record(z.string(), z.string()),
  decided: z.literal(true).optional(),
});

/** The pick this run's memory holds, or the default when it holds none (a first visit, or a reload that dropped the memory). */
export function pickFromMemory(memory: Readonly<Record<string, unknown>>, installed: readonly Harness[]): Pick {
  const said = memory.agentsPick;
  if (typeof said !== 'string') return defaultPick(installed);
  try {
    const parsed = PickSchema.safeParse(JSON.parse(said));
    return parsed.success ? parsed.data : defaultPick(installed);
  } catch {
    return defaultPick(installed);
  }
}

// ── What each row says ────────────────────────────────────────────────────────────────────────────────────────────

/** What the machine scan says about one tool: whether it is signed in, and the plan that would install it. */
export interface HostTool {
  readonly stage: ToolModel['stage'];
  readonly install: ToolInstallPlan | null;
}

/** The scan's tools, narrowed to what the rows read. Empty while the scan has not answered (or was refused): rows then fall back to the registry's own words. */
export function hostToolsOf(models: Readonly<Record<string, ToolModel>> | null): Readonly<Record<string, HostTool>> {
  if (models === null) return {};
  return Object.fromEntries(
    Object.entries(models).map(([key, model]) => [key, { stage: model.stage, install: model.install }]),
  );
}

/** The ONE plain line of how this tool gets its login ("Signs in with your Claude account", "Uses an API key you add"): Logins' words, read from the tool's own facts. */
const wayWords = (harness: Harness): string =>
  loginWayOf({ machine: harness.signIn === 'machine', ownSignIn: harness.ownSignIn, accepts: harness.accepts }).words;

/** A sentence that names a place on disk (`/home/…`, `~/…`, `C:\…`) is never shown to a person here. */
const namesAPath = (words: string): boolean => /(^|[\s"'(=])~?\/[\w.-]|\b[A-Za-z]:\\/u.test(words);

/** What each built-in agent is, true by docs/ferretry-harness.md: Free is one tool (the shell) under a short description, Strict a fixed tool set under the full prompt. */
const BUILTIN_DIFFERENCE: Readonly<Record<string, string>> = {
  'ferretry-free': 'Short instructions and one tool, the terminal.',
  'ferretry-strict': 'Full instructions and a fixed set of tools.',
};

type RowStatus = 'ready' | 'needs-sign-in' | 'not-installed';

/** One row of the page: the words, the pill, and whether it can be ticked at all. */
export interface RowFacts {
  readonly status?: RowStatus;
  readonly statusLabel?: string;
  /** The ONE value line. */
  readonly value: string;
  /** Not installed and Ferretry has no plan to install it: shown with how to get it, and not pickable. */
  readonly disabled: boolean;
  /** The command Next would run to install it (the scan's runnable plan), when ticking it means "install it". */
  readonly plan?: { readonly command: string; readonly pinned: boolean };
}

/** What one registry harness says, from the daemon's own install fact and the scan's plan. */
export function rowFacts(harness: Harness, host: HostTool | undefined, installing: boolean): RowFacts {
  const fact = harness.install;
  if (isUnchecked(harness) && !isBuiltin(harness)) return { value: 'Checking…', disabled: false };
  // Built in: no download, no package manager, nothing to plan. Each of the two says how it differs from the other (docs/ferretry-harness.md),
  // and a build that says it is not there says why instead.
  if (isBuiltin(harness) && fact?.found !== false)
    return {
      status: 'ready',
      statusLabel: 'Built in',
      value: `${BUILTIN_DIFFERENCE[harness.key] ?? 'Ferretry\u2019s own agent.'} Nothing to install.`,
      disabled: false,
    };
  if (fact === undefined) return { value: 'Checking…', disabled: false };
  if (fact.found) {
    if (host === undefined)
      return {
        status: 'ready',
        statusLabel: 'Installed',
        value: `Installed ${fact.version} · ${wayWords(harness)}`,
        disabled: false,
      };
    return host.stage === 'needs-sign-in'
      ? {
          status: 'needs-sign-in',
          value: `Installed ${fact.version} · ${wayWords(harness)}`,
          disabled: false,
        }
      : { status: 'ready', value: `Installed ${fact.version} · signed in`, disabled: false };
  }
  const plan = host?.install;
  if (plan?.kind === 'runnable') {
    return {
      status: 'not-installed',
      value: installing
        ? 'Installing…'
        : `${plan.pinned === true ? 'Downloads the official release, checked first' : `Installs with ${plan.command}`}${` · ${wayWords(harness)}`}`,
      disabled: false,
      plan: { command: plan.command, pinned: plan.pinned === true },
    };
  }
  return {
    status: 'not-installed',
    value: namesAPath(fact.reason) ? 'Not installed' : fact.reason,
    disabled: true,
  };
}

/** The tools Next installs: ticked, not installed, and with a runnable plan. Nothing else is ever installed. */
export function installTargets(
  pick: Pick,
  installed: readonly Harness[],
  hosts: Readonly<Record<string, HostTool>>,
): readonly { readonly harness: Harness; readonly command: string; readonly pinned: boolean }[] {
  return listedHarnesses(installed).flatMap(harness => {
    if (!pick.ticked.includes(harness.key) || harness.install?.found !== false) return [];
    const plan = rowFacts(harness, hosts[harness.key], false).plan;
    return plan === undefined ? [] : [{ harness, command: plan.command, pinned: plan.pinned }];
  });
}

/** "2 selected · Codex signs in next": the page's own summary, said once. `signsIn`: whether the next page has a row for the tool. */
export function statusLine(
  pick: Pick,
  providers: readonly Provider[],
  installed: readonly Harness[],
  hosts: Readonly<Record<string, HostTool>>,
  signsIn: (harness: Harness) => boolean,
): string {
  const { on } = segmentsOf(pick, providers, installed);
  if (on.length === 0) return 'Nothing selected';
  const signIn = listedHarnesses(installed)
    .filter(
      harness =>
        on.includes(harness.key) &&
        // A tool that is not here signs in next only when Next installs it (a runnable plan); an unread one, or one with no plan, does not.
        (isInstalled(harness) || hosts[harness.key]?.install?.kind === 'runnable') &&
        signsIn(harness) &&
        hosts[harness.key] !== undefined &&
        hosts[harness.key]?.stage !== 'ready',
    )
    .map(harness => harness.label);
  const head = `${on.length} selected`;
  if (signIn.length === 0) return head;
  const names =
    signIn.length === 1 ? (signIn[0] ?? '') : `${signIn.slice(0, -1).join(', ')} and ${signIn.at(-1) ?? ''}`;
  return `${head} · ${names} ${signIn.length === 1 ? 'signs' : 'sign'} in next`;
}
