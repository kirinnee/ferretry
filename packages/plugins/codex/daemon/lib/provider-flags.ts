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

/** The flags this launch gets from the login's provider: none when the settings name a provider; the model's only when nothing names one. */
export function providerFlags(
  provider: Extract<CodexLoginProvider, { kind: 'provider' }>,
  settings: { readonly document: Readonly<Record<string, unknown>>; readonly flags: readonly string[] },
  chosenModel: string | undefined,
): { readonly args: readonly string[]; readonly modelArgs: readonly string[] } | undefined {
  if (settingsName(settings.document, settings.flags, 'model_provider')) return undefined;
  const namesModel = chosenModel !== undefined || settingsName(settings.document, settings.flags, 'model');
  return { args: provider.args, modelArgs: namesModel ? [] : provider.modelArgs };
}
