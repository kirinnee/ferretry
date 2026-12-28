/**
 * What a login's own Codex provider adds to ONE launch, given what the profile's settings already say. Pure.
 *
 * The profile's own settings win: a provider or a model its settings name (in the settings document that becomes `config.toml`,
 * or in a `-c` / `--model` flag of an item) is the person's choice, and ours is left out for exactly that key. Anything the
 * launch itself sets (the model it was asked for) wins too, so the provider's own model is only the default of a launch that
 * names none. The login's flags go in front of the settings' own flags (`buildCodexLaunchArgv`), as its wrapper's do.
 */
import type { CodexLoginProvider } from '@ferretry/plugin-logins/contract';
import { launchFlagsKept } from '../../contract/index.ts';

/** A config assignment's key as Codex reads it: before the first `=`, quotes and spaces taken out. */
const keyOf = (assignment: string): string => {
  const equals = assignment.indexOf('=');
  return (equals > 0 ? assignment.slice(0, equals) : '').replace(/["'\s]/gu, '');
};

/** The `key=value` words the flags set, read the way the launch keeps them (`launchFlagsKept`: every item one word, its value attached). */
function assignments(flags: readonly string[]): readonly string[] {
  return launchFlagsKept(flags).flatMap(word =>
    word.startsWith('--config=') ? [word.slice('--config='.length)] : /^-c[^-]/u.test(word) ? [word.slice(2)] : [],
  );
}

/** Whether the settings (their document, or their flags) name this config key. */
export function settingsName(
  document: Readonly<Record<string, unknown>>,
  flags: readonly string[],
  key: 'model' | 'model_provider',
): boolean {
  if (key in document) return true;
  if (assignments(flags).some(assignment => keyOf(assignment) === key)) return true;
  return (
    key === 'model' &&
    launchFlagsKept(flags).some(
      word => word === '--model' || word.startsWith('--model=') || /^-m[^-]/u.test(word) || word === '-m',
    )
  );
}

/** A TOML key as Codex splits a dotted path: bare when it can be, quoted otherwise. */
const tomlKey = (name: string): string => (/^[A-Za-z0-9_-]+$/u.test(name) ? name : JSON.stringify(name));

/**
 * The flags that keep a login's own KEY out of what Codex copies: ONE `-c shell_environment_policy.set.<NAME>=""` per key variable
 * the login's template marks as a secret. Codex replays `set` over the environment of every command it runs AND leaves the real
 * value out of the `shell_snapshots/*.sh` file it writes at each start (measured on 0.170.0: the value is in no file of the machine
 * home, the model's commands see an empty variable, and the provider still reads its `env_key` itself and is authenticated). A
 * dotted `set` key joins the table, so a list the person's own `config.toml` (or any other layer) holds is never replaced the way a
 * `-c ...exclude=[..]` would replace it. Placed LAST in the launch, so a `set` of the same name in the settings does not undo it.
 */
export function keyKeepOutFlags(names: readonly string[]): readonly string[] {
  return names.flatMap(name => ['-c', `shell_environment_policy.set.${tomlKey(name)}=""`]);
}

type KeyedLogin = Extract<CodexLoginProvider, { kind: 'provider' | 'secrets' }>;

/**
 * What this launch gets from the login: the provider's flags (none when the settings name a provider; the model's only when nothing
 * names one) and, for any login that hands Codex its own key, the flags that keep it out of Codex's files.
 */
export function providerFlags(
  provider: KeyedLogin,
  settings: { readonly document: Readonly<Record<string, unknown>>; readonly flags: readonly string[] },
  chosenModel: string | undefined,
): { readonly args: readonly string[]; readonly modelArgs: readonly string[]; readonly keepOut: readonly string[] } {
  const keepOut = keyKeepOutFlags(provider.keyVariables);
  if (provider.kind === 'secrets' || settingsName(settings.document, settings.flags, 'model_provider'))
    return { args: [], modelArgs: [], keepOut };
  const namesModel = chosenModel !== undefined || settingsName(settings.document, settings.flags, 'model');
  return { args: provider.args, modelArgs: namesModel ? [] : provider.modelArgs, keepOut };
}

/** What a launch records of the login's flags: the provider's own and the keep-out ones, so a changed set reads as a relaunch. `undefined` for none. */
export function recordedProviderFlags(
  flags: { readonly args: readonly string[]; readonly keepOut: readonly string[] } | undefined,
): readonly string[] | undefined {
  return flags === undefined ? undefined : [...flags.args, ...flags.keepOut];
}

/** The folder, in a ferret's Codex home, where Codex writes its copy of the shell environment at every start (`shell_snapshots/<id>.sh`). */
export const SNAPSHOT_FOLDER = 'shell_snapshots';
