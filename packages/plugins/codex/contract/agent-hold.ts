/**
 * What an AGENT's write of `config/codex/settings/<name>.yaml` is held for: EVERY key and flag, taking one out too, except a
 * short harmless list (how Codex reasons and speaks, never what it runs, reaches or may do). `notify`, `mcp_servers`,
 * `model_providers`, `hooks`, `sandbox_mode`, `approval_policy`, `shell_environment_policy`, `projects`, `-c key=value` of any
 * other key, `--profile`, `--add-dir`, `--sandbox` and the rest wait: a new Codex version adds keys, so a list of bad ones
 * would always be behind. The owner's own ways in are not held (`loosens` keeps its own, narrower meaning).
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { type FlagUnit, heldSettingsItem, isPlainWord } from '@ferretry/std/held-words';
import type { SettingsItem } from './wire.ts';

/**
 * Top-level Codex settings that are harmless, each with the one line why: it can change only how Codex looks or which model
 * answers, never what it runs, reaches or may do. A key with no line here waits (`notify`, `mcp_servers`, `model_providers`,
 * `hooks`, `sandbox_mode`, `approval_policy`, `shell_environment_policy`, `projects` and every unknown key). The value must
 * also be a plain scalar (`isPlainWord`).
 */
const HARMLESS_SETTINGS: ReadonlyMap<string, string> = new Map([
  ['model', 'picks which model answers'],
  ['model_reasoning_effort', 'how long the model thinks; the same model, the same permissions'],
  ['model_reasoning_summary', 'how much of its reasoning is summarised on screen'],
  ['model_verbosity', 'how long its answers are'],
  ['hide_agent_reasoning', 'whether its reasoning shows on screen'],
  ['show_raw_agent_reasoning', 'whether its raw reasoning shows on screen'],
]);

const VALUE_FLAGS: ReadonlySet<string> = new Set(['--model', '-m', '-c', '--config']);

/**
 * `--model` / `-m` with a plain model word (picks which model answers) are harmless; `-c key=value` only for a key in
 * `HARMLESS_SETTINGS` with a plain value. A flag without its value, with an `=value` of its own, or with a value that is not a
 * plain word waits, as does every other flag (`--profile`, `--add-dir`, `--sandbox`...).
 */
const harmlessFlag = (unit: FlagUnit): boolean => {
  if (unit.value === undefined) return false;
  if (unit.name === '--model' || unit.name === '-m') return isPlainWord(unit.value);
  if (unit.name !== '-c' && unit.name !== '--config') return false;
  const equals = unit.value.indexOf('=');
  if (equals <= 0) return false;
  return HARMLESS_SETTINGS.has(unit.value.slice(0, equals)) && isPlainWord(unit.value.slice(equals + 1));
};

export const settingsItemAgentHeld = (
  before: SettingsItem | undefined,
  after: SettingsItem | undefined,
): readonly HeldWords[] =>
  heldSettingsItem('Codex settings component', before, after, {
    harmlessSettings: new Set(HARMLESS_SETTINGS.keys()),
    takesValue: name => VALUE_FLAGS.has(name),
    harmlessFlag,
  });
