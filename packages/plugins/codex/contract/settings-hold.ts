/**
 * What an AGENT's write of `config/codex/settings/<name>.yaml` is held for (the kernel's `heldForAgents`): EVERY key and flag,
 * taking one out too, except the short list here (how Codex thinks and speaks, never what it runs, reaches or may do).
 * `notify`, `hooks`, `mcp_servers`, `model_providers`, `sandbox_mode`, `approval_policy`, `shell_environment_policy`, `projects`,
 * every other `-c key=value` and every other flag wait, and so does a key this list does not know: a new Codex version adds
 * keys, so a list of bad ones would always be behind. The owner's own ways in are not held (`loosens` keeps its own, narrower
 * meaning).
 *
 * How to add a key: read it in the reference (https://learn.chatgpt.com/docs/config-file/config-reference) and write the one
 * line why it can start nothing, load nothing and point nowhere, with a check of its value.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { type HarmlessValue, heldSettingsItem, isModelWord, isOnOff, oneOfWords } from '@ferretry/std';
import { configKeyOf, launchFlagsKept, launchPassesAll } from './launch-flags.ts';
import type { SettingsItem } from './wire.ts';

const HARMLESS_SETTINGS: ReadonlyMap<string, HarmlessValue> = new Map([
  ['model', { why: 'which model answers, at the same login', allows: isModelWord }],
  [
    'model_reasoning_effort',
    {
      why: 'how long the model thinks',
      allows: oneOfWords('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'),
    },
  ],
  [
    'model_reasoning_summary',
    { why: 'how much of its thinking the screen sums up', allows: oneOfWords('auto', 'concise', 'detailed', 'none') },
  ],
  ['model_verbosity', { why: 'how long its answers are', allows: oneOfWords('low', 'medium', 'high') }],
  ['hide_agent_reasoning', { why: 'whether the screen shows its thinking', allows: isOnOff }],
  ['show_raw_agent_reasoning', { why: 'whether the screen shows its thinking as it is', allows: isOnOff }],
]);

/** The value of a `-c key=value` as the settings file would hold it: `true`, `"high"` and `high` alike. */
const configValue = (text: string): unknown => {
  const value = text.trim();
  if (value === 'true' || value === 'false') return value === 'true';
  return /^"[^"\\]*"$/u.test(value) ? value.slice(1, -1) : value;
};

/** Whether one word the launch passes (`--model=x`, `-mx`, `-cKEY=v`) is on the list. A `-c` key must be one of the names above exactly. */
const harmlessFlag = (word: string): boolean => {
  const after = (start: string): string | undefined => (word.startsWith(start) ? word.slice(start.length) : undefined);
  const long = word.startsWith('--');
  const model = long ? after('--model=') : after('-m');
  if (model !== undefined) return isModelWord(model);
  const assignment = long ? after('--config=') : after('-c');
  if (assignment === undefined) return false;
  const harmless = HARMLESS_SETTINGS.get(configKeyOf(assignment));
  return harmless?.allows(configValue(assignment.slice(assignment.indexOf('=') + 1))) === true;
};

/**
 * The flags that wait, read by the LAUNCH's own rule (`launchFlagsKept`; a second reading would let through what the two read
 * differently). A list with a word the launch leaves out waits whole, as it is written: a word of no flag (the launch joins the
 * words of every settings item before it reads them, so it can become the value of the flag another item ends with), and a flag
 * the launch decides itself (a permission mode, a conversation): the owner reads its value too, or there is no Allow.
 */
export const flagsThatWait = (words: readonly string[]): readonly string[] =>
  launchPassesAll(words) ? launchFlagsKept(words).filter(word => !harmlessFlag(word)) : words;

export const settingsItemAgentHeld = (
  before: SettingsItem | undefined,
  after: SettingsItem | undefined,
): readonly HeldWords[] =>
  heldSettingsItem('Codex settings file', before, after, { settings: HARMLESS_SETTINGS, flagsThatWait });
