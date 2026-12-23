/**
 * What an AGENT's write of `config/codex/settings/<name>.yaml` is held for: EVERY key and flag, taking one out too, except a
 * short harmless list (how Codex reasons and speaks, never what it runs, reaches or may do). `notify`, `mcp_servers`,
 * `model_providers`, `hooks`, `sandbox_mode`, `approval_policy`, `shell_environment_policy`, `projects`, `-c key=value` of any
 * other key, `--profile`, `--add-dir`, `--sandbox` and the rest wait: a new Codex version adds keys, so a list of bad ones
 * would always be behind. The owner's own ways in are not held (`loosens` keeps its own, narrower meaning).
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { type FlagUnit, heldSettingsItem } from '@ferretry/std/held-words';
import type { SettingsItem } from './wire.ts';

const HARMLESS_SETTINGS: ReadonlySet<string> = new Set([
  'model',
  'model_reasoning_effort',
  'model_reasoning_summary',
  'model_verbosity',
  'personality',
  'hide_agent_reasoning',
  'show_raw_agent_reasoning',
]);

const VALUE_FLAGS: ReadonlySet<string> = new Set(['--model', '-m', '-c', '--config']);

/** `-c key=value` is harmless only for a key on the list, with a plain value; `--model`/`-m` always. */
const harmlessFlag = (unit: FlagUnit): boolean => {
  if (unit.name === '--model' || unit.name === '-m') return true;
  if (unit.name !== '-c' && unit.name !== '--config') return false;
  const equals = unit.value?.indexOf('=') ?? -1;
  if (unit.value === undefined || equals <= 0) return false;
  return HARMLESS_SETTINGS.has(unit.value.slice(0, equals)) && /^[\w."' -]{1,60}$/u.test(unit.value.slice(equals + 1));
};

export const settingsItemAgentHeld = (
  before: SettingsItem | undefined,
  after: SettingsItem | undefined,
): readonly HeldWords[] =>
  heldSettingsItem('Codex settings component', before, after, {
    harmlessSettings: HARMLESS_SETTINGS,
    takesValue: name => VALUE_FLAGS.has(name),
    harmlessFlag,
  });
