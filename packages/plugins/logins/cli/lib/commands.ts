import type { VerbInvocation } from '@ferretry/kernel/manifest';
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import {
  harnessCommandWord,
  harnessKeyOfWord,
  harnessName,
  isSupportedHarnessKey,
} from '../../contract/harness-words.ts';
import type { ProviderPresetCatalog, ProviderPresetView } from '../../contract/index.ts';
import { requireMayApply } from './authority.ts';
import { type ChangeFlags, parseReason, parseUntil, runChange } from './change.ts';
import { type LoginsCommandDeps, LoginsCommandError } from './ports.ts';
import {
  renderLoginList,
  renderLoginRow,
  renderModelCatalogs,
  renderModelRefresh,
  renderPresetList,
} from './render.ts';
import { detectedPreset, secretNeeds, shellPlainValues, shellVariables, storeSecrets } from './provider-secrets.ts';
import { runSignIn } from './sign-in.ts';

/** One verb: it prints through `deps.out`, sets the exit code there and refuses by throwing a `LoginsCommandError`. */
export type VerbBody = (deps: LoginsCommandDeps, invocation: VerbInvocation) => Promise<void>;

/** A switch that is on: `--name`, `--name=true`. */
const flagOn = (invocation: VerbInvocation, ...names: readonly string[]): boolean =>
  names.some(name => invocation.options[name] === true || invocation.options[name] === 'true');

/** A required positional, or a refusal naming what is missing. */
function loginArg(invocation: VerbInvocation): string {
  const value = invocation.args[0];
  if (value === undefined || value === '') throw new LoginsCommandError('Say which login.');
  return value;
}

/** `login ls`: the Sign-ins tab in a terminal. */
export const loginLs: VerbBody = async (deps, invocation) => {
  const list = await deps.gateway.logins();
  deps.out.report(
    flagOn(invocation, 'json') ? JSON.stringify(list, null, 2) : renderLoginList(list, deps.binaryName, deps.now()),
  );
};

/** `login check <id>`: check now whether a login still works (a refresh for Codex). */
export const loginCheck: VerbBody = async (deps, invocation) => {
  const id = loginArg(invocation);
  await requireMayApply(deps);
  const view = await deps.gateway.check(id);
  deps.out.report(
    flagOn(invocation, 'json')
      ? JSON.stringify(view, null, 2)
      : renderLoginRow(view, deps.binaryName, deps.now()).join('\n'),
  );
  if (view.status.word === 'needs_sign_in') {
    if (!flagOn(invocation, 'json')) deps.out.error(`${id} needs sign-in: ${deps.binaryName} login signin ${id}`);
    deps.out.setExitCode(1);
  }
};

/** `login test <id> [--allow-inference]`: one call, the cheapest its provider allows. */
export const loginTest: VerbBody = async (deps, invocation) => {
  const id = loginArg(invocation);
  await requireMayApply(deps);
  const result = await deps.gateway.test(id, flagOn(invocation, 'allow-inference'));
  const json = flagOn(invocation, 'json');
  deps.out.report(json ? JSON.stringify(result, null, 2) : `${id}: ${result.message}`);
  if (result.code === 'consent_required' && !json) {
    deps.out.error(`To send it: ${deps.binaryName} login test ${id} --allow-inference`);
  }
  if (!result.ok) deps.out.setExitCode(1);
};

/** `login presets`: the provider presets an environment login can be made from. */
export const loginPresets: VerbBody = async (deps, invocation) => {
  const catalog = await deps.gateway.presets();
  deps.out.report(
    flagOn(invocation, 'json') ? JSON.stringify(catalog, null, 2) : renderPresetList(catalog, deps.binaryName),
  );
};

/** `login signin <id> [--force]`: the harness's own sign-in, this terminal as the screen. */
export const loginSignin: VerbBody = async (deps, invocation) => {
  await runSignIn(deps, loginArg(invocation), { force: flagOn(invocation, 'force') });
};

/** `login models list`: every model catalog in effect, where it came from, and its models by tier. */
export const loginModelsList: VerbBody = async (deps, invocation) => {
  const view = await deps.gateway.models();
  deps.out.report(flagOn(invocation, 'json') ? JSON.stringify(view, null, 2) : renderModelCatalogs(view));
};

/** `login models refresh`: check now for a newer published model catalog. */
export const loginModelsRefresh: VerbBody = async (deps, invocation) => {
  const result = await deps.gateway.refreshModels();
  deps.out.report(flagOn(invocation, 'json') ? JSON.stringify(result, null, 2) : renderModelRefresh(result));
};

// ── The verbs that CHANGE a login ──────────────────────────────────────────────────────────────────────────────────
//
// Each stages one intent at Logins' own change route, shows what applying it would do, and applies exactly that.
// A caller who may not change the machine is refused in words before anything starts.

/** A text option (`--label x`), or `undefined`. */
function textOption(invocation: VerbInvocation, name: string): string | undefined {
  const value = invocation.options[name];
  return typeof value === 'string' ? value : undefined;
}

/** The flags every change carries. */
const changeFlags = (invocation: VerbInvocation): ChangeFlags => ({
  dryRun: flagOn(invocation, 'dry-run'),
  yes: flagOn(invocation, 'yes', 'y'),
  json: flagOn(invocation, 'json'),
});

const LOGIN_ID_LIMIT = 64;

/** A login id from a label: lowercase letters, digits and dashes. */
const slug = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');

/** The id a new login gets when nobody names one: `<harness>-<label>`, or `<harness>-login`, then `-2`, `-3`… until free. */
export function suggestLoginId(harness: HarnessKey, label: string | undefined, taken: ReadonlySet<string>): string {
  const base = `${harnessCommandWord(harness)}-${slug(label ?? '') || 'login'}`.slice(0, LOGIN_ID_LIMIT - 3);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${String(n)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** A tool as a person typed it. */
function toolOf(word: string): HarnessKey | undefined {
  return harnessKeyOfWord(word);
}

/**
 * The CLI a preset half's login is written under: its own, except a tool beyond Claude Code and Codex (a GitHub Copilot token),
 * whose login is written under the preset's own CLI. The half names who spends it; this names the file it is kept in.
 */
const writtenUnder = (preset: ProviderPresetView, half: ProviderPresetView['halves'][number]): HarnessKey =>
  isSupportedHarnessKey(half.harness) ? half.harness : preset.harness;

/** Every `--env NAME=VALUE`, repeated or not. */
function envOptions(invocation: VerbInvocation): Record<string, string> {
  const raw = invocation.options.env;
  const pairs = raw === undefined || typeof raw === 'boolean' ? [] : typeof raw === 'string' ? [raw] : raw;
  const env: Record<string, string> = {};
  for (const pair of pairs) {
    const separator = pair.indexOf('=');
    if (separator <= 0) throw new LoginsCommandError(`Write --env as NAME=VALUE, not ${pair}`);
    env[pair.slice(0, separator)] = pair.slice(separator + 1);
  }
  return env;
}

/**
 * The environment half of `login add` (docs/provider-presets.md): nothing when none of its options is given, else an
 * environment login — from a preset's variables when one is named, a required empty plain one taken from the shell under
 * `--from-env`, each overridden by an `--env`, a secret as `${secret:NAME}` and never a value.
 */
async function environmentLogin(
  deps: LoginsCommandDeps,
  harness: HarnessKey,
  invocation: VerbInvocation,
  presetId: string | undefined,
  shell: Readonly<Record<string, string>>,
): Promise<{
  login: { store?: 'environment'; preset?: string; env?: Record<string, string>; cloudCredential?: string };
  preset?: ProviderPresetView;
}> {
  const given = envOptions(invocation);
  const cloudOption = textOption(invocation, 'cloud-credential');
  if (presetId === undefined && Object.keys(given).length === 0 && cloudOption === undefined) return { login: {} };
  const preset =
    presetId === undefined ? undefined : (await deps.gateway.presets()).presets.find(entry => entry.id === presetId);
  if (presetId !== undefined && preset === undefined) {
    throw new LoginsCommandError(`There is no preset ${presetId}: see \`${deps.binaryName} login presets\``);
  }
  if (preset?.offered.available === false) throw new LoginsCommandError(preset.offered.reason);
  if (
    preset !== undefined &&
    !preset.halves.some(half => half.offered.available && writtenUnder(preset, half) === harness)
  ) {
    throw new LoginsCommandError(`${preset.label} does not drive ${harnessName(harness)}`);
  }
  const defaults = Object.fromEntries(
    (preset?.variables ?? []).map(variable => [
      variable.name,
      variable.kind === 'secret' ? `\${secret:${variable.secret ?? variable.name}}` : (variable.value ?? ''),
    ]),
  );
  // The shell fills a required empty plain variable, or replaces a preset's default ({@link shellPlainValues}); a secret is stored, never read here.
  const { values: fromShell, keptPreset } = shellPlainValues(preset, shell);
  for (const name of keptPreset) {
    if (given[name] === undefined) {
      deps.out.warn(`${name} in this shell points elsewhere; kept the preset's. Pass --env to change it.`);
    }
  }
  const cloudCredential = cloudOption ?? preset?.cloudCredential?.suggested;
  return {
    login: {
      store: 'environment',
      ...(preset === undefined ? {} : { preset: preset.id }),
      env: { ...defaults, ...fromShell, ...given },
      ...(cloudCredential === undefined ? {} : { cloudCredential }),
    },
    ...(preset === undefined ? {} : { preset }),
  };
}

/** The words a person can name a tool by, read from the daemon's registry (a tool whose own CLI signs in is left out). */
function toolWords(catalog: ProviderPresetCatalog): string[] {
  return (catalog.tools ?? [])
    .filter(tool => tool.machine !== true)
    .map(tool => (isSupportedHarnessKey(tool.key) ? harnessCommandWord(tool.key) : tool.key));
}

/**
 * A tool the daemon's registry has, named as `login add <tool>`, becomes the provider preset that tool is signed in with:
 * the one preset it is offered for, or a refusal that lists them. A tool whose own CLI signs in once per machine has no login to add.
 * `undefined` when the word is no registered tool (or is a preset's own id, which wins).
 */
function presetOfTool(deps: LoginsCommandDeps, catalog: ProviderPresetCatalog, word: string): string | undefined {
  const key = word.toLowerCase();
  const tool = (catalog.tools ?? []).find(entry => entry.key === key);
  if (tool === undefined || catalog.presets.some(preset => preset.id === word)) return undefined;
  if (tool.machine === true) {
    throw new LoginsCommandError(
      `${tool.label} signs in with its own CLI, once per machine. Add a runtime: ${deps.binaryName} runtime add <name> --harness ${tool.key}`,
    );
  }
  const offered = catalog.presets.filter(preset =>
    preset.halves.some(half => half.harness === tool.key && half.offered.available),
  );
  const [only, ...rest] = offered;
  if (only === undefined) {
    throw new LoginsCommandError(
      `${tool.label} has no provider to sign in with: see \`${deps.binaryName} login presets\``,
    );
  }
  if (rest.length === 0) return only.id;
  throw new LoginsCommandError(
    [
      `${tool.label} works with several providers. Pick one:`,
      ...offered.map(preset => `  ${deps.binaryName} login add ${preset.id}  (${preset.label})`),
    ].join('\n'),
  );
}

/**
 * `login add <tool> [--label X] [--id X] [--no-sign-in] [--preset X] [--env NAME=VALUE] [--cloud-credential X]`,
 * or `login add <provider>` for a provider on `login presets`: a sign-in, or an environment login from a preset.
 * A tool whose only way in is one provider's key (Kiro, GitHub Copilot) resolves to that provider.
 *
 * A provider's secrets are asked for here (`provider-secrets.ts`): hidden at a terminal, or — with `--from-env`, which
 * also tells the provider from the shell's variables when none is named — taken from the shell, and stored in the
 * Vault. The login file gets the `${secret:NAME}` reference only.
 */
export const loginAdd: VerbBody = async (deps, invocation) => {
  await requireMayApply(deps);
  const fromEnv = flagOn(invocation, 'from-env');
  const word = invocation.args[0]?.trim() ?? '';
  if (word === '' && !fromEnv) {
    const names = toolWords(await deps.gateway.presets());
    const listed = names.length === 0 ? '' : ` (${names.join(', ')})`;
    throw new LoginsCommandError(
      `Name a tool${listed} or a provider: ${deps.binaryName} login add <tool-or-provider> — see \`${deps.binaryName} login presets\``,
    );
  }
  const shell = fromEnv ? shellVariables(deps) : {};
  const tool = toolOf(word);
  const viaTool =
    tool === undefined && word !== '' && textOption(invocation, 'preset') === undefined
      ? presetOfTool(deps, await deps.gateway.presets(), word)
      : undefined;
  const named = textOption(invocation, 'preset') ?? viaTool ?? (tool === undefined && word !== '' ? word : undefined);
  const presetId = named ?? (fromEnv ? detectedPreset(deps, await deps.gateway.presets(), shell).id : undefined);
  const provider =
    tool === undefined ? (await deps.gateway.presets()).presets.find(entry => entry.id === presetId) : undefined;
  if (tool === undefined && provider === undefined) {
    throw new LoginsCommandError(`There is no provider "${presetId}": see \`${deps.binaryName} login presets\``);
  }
  const harness = (tool ?? provider?.harness) as HarnessKey;
  const label = textOption(invocation, 'label');
  const taken = new Set((await deps.gateway.logins()).logins.map(entry => entry.id));
  const id = textOption(invocation, 'id') ?? suggestLoginId(harness, label ?? presetId, taken);
  const flags = changeFlags(invocation);
  const { login: environment, preset } = await environmentLogin(deps, harness, invocation, presetId, shell);
  // A dry run changes nothing, the Vault included: no prompt, no store.
  if (preset !== undefined && !flags.dryRun) {
    const needs = secretNeeds(preset, environment.env ?? {});
    await storeSecrets(deps, needs, shell, line => (flags.json ? undefined : deps.out.report(line)));
  }
  const outcome = await runChange(deps, {
    change: { kind: 'login.add', id, harness, ...(label === undefined ? {} : { label }), ...environment },
    destructive: false,
    flags,
  });
  if (outcome === undefined || flags.json) return;
  if (environment.store === 'environment') {
    deps.out.report(`Test it: ${deps.binaryName} login test ${id}`);
    return;
  }
  if (flagOn(invocation, 'no-sign-in') || invocation.options['sign-in'] === false) {
    deps.out.report(`Sign it in when you are ready: ${deps.binaryName} login signin ${id}`);
    return;
  }
  await runSignIn(deps, id);
};

/** `login signout <id>`: the harness's own logout; every runtime on it then needs sign-in. */
export const loginSignout: VerbBody = async (deps, invocation) => {
  await runChange(deps, {
    change: { kind: 'login.signout', id: loginArg(invocation) },
    destructive: true,
    flags: changeFlags(invocation),
  });
};

/** `login disable <id> [--until WHEN] [--reason TEXT]`: nothing new starts on it; running ferrets keep going. */
export const loginDisable: VerbBody = async (deps, invocation) => {
  const reason = parseReason(textOption(invocation, 'reason'));
  const until = textOption(invocation, 'until');
  await runChange(deps, {
    change: {
      kind: 'login.disable',
      id: loginArg(invocation),
      ...(reason === undefined ? {} : { reason }),
      ...(until === undefined ? {} : { until: parseUntil(until, deps.now()) as never }),
    },
    destructive: false,
    flags: changeFlags(invocation),
  });
};

/** `login enable <id>`: switch a disabled login back on. */
export const loginEnable: VerbBody = async (deps, invocation) => {
  await runChange(deps, {
    change: { kind: 'login.enable', id: loginArg(invocation) },
    destructive: false,
    flags: changeFlags(invocation),
  });
};

/** `login label <id> <label>` or `login label <id> --clear`. */
export const loginLabel: VerbBody = async (deps, invocation) => {
  const id = loginArg(invocation);
  const label = invocation.args[1]?.trim();
  const clear = flagOn(invocation, 'clear');
  if (!clear && (label === undefined || label === '')) {
    throw new LoginsCommandError(`Name the label, or pass --clear: ${deps.binaryName} login label ${id} work`);
  }
  await runChange(deps, {
    change: { kind: 'login.label', id, label: clear ? null : (label as string) },
    destructive: false,
    flags: changeFlags(invocation),
  });
};

/** `login rm <id>`: remove a login (refused while a runtime file uses it; a runtime derived from it goes with it). */
export const loginRm: VerbBody = async (deps, invocation) => {
  await runChange(deps, {
    change: { kind: 'login.remove', id: loginArg(invocation) },
    destructive: true,
    flags: changeFlags(invocation),
  });
};
