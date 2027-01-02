/**
 * What an AGENT's write of `config/claude-code/settings/<name>.yaml` is held for (the kernel's `heldForAgents`): EVERY key and
 * flag, taking one out too, except the short list here. A `statusLine`, an `apiKeyHelper`, `hooks`, `env` (an address),
 * `permissions`, `enabledPlugins` and any flag that loads a program or changes what may be done all wait, and so does a key this
 * list does not know: a new Claude version adds keys, so a list of bad ones would always be behind. The owner's own ways in are
 * not held (`loosens` keeps its own, narrower meaning). One kind of change to `permissions` and `skillOverrides` does pass: one that
 * only denies a tool more or hides a skill (`light-start.ts`).
 *
 * How to add a key: read it in https://code.claude.com/docs/en/settings-reference and write the one line why it can start
 * nothing, load nothing and point nowhere, with a check of its value. NOT here on purpose: `outputStyle` (a set of
 * instructions, also one somebody wrote), `language` (passed on word for word as an instruction), a `custom:` theme (a file,
 * also a plugin's), `fastMode` and `ultracode` (they spend more).
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { type HarmlessValue, heldSettingsItem, isModelWord, isOnOff, oneOfWords } from '@ferretry/std';
import { launchFlagsKept, launchPassesAll } from './launch-flags.ts';
import { onlyMakesLighter } from './light-start.ts';
import type { SettingsItem } from './wire.ts';

const HARMLESS_SETTINGS: ReadonlyMap<string, HarmlessValue> = new Map([
  ['model', { why: 'which model answers, at the same login', allows: isModelWord }],
  ['effortLevel', { why: 'how long the model thinks', allows: oneOfWords('low', 'medium', 'high', 'xhigh') }],
  ['alwaysThinkingEnabled', { why: 'whether the model thinks first', allows: isOnOff }],
  [
    'theme',
    {
      why: 'the colours of the screen; only the built-in ones',
      allows: oneOfWords('auto', 'dark', 'light', 'dark-daltonized', 'light-daltonized', 'dark-ansi', 'light-ansi'),
    },
  ],
  ['editorMode', { why: 'the keys of the input box', allows: oneOfWords('normal', 'vim') }],
  ['verbose', { why: 'how much of a tool call the screen shows', allows: isOnOff }],
  ['spinnerTipsEnabled', { why: 'whether tips show while it waits', allows: isOnOff }],
  ['prefersReducedMotion', { why: 'whether the screen moves', allows: isOnOff }],
  ['showThinkingSummaries', { why: 'whether the screen shows its thinking', allows: isOnOff }],
  ['includeCoAuthoredBy', { why: 'one line in the text of a commit', allows: isOnOff }],
]);

const HARMLESS_FLAGS: ReadonlyMap<string, HarmlessValue> = new Map([
  ['--model', { why: 'which model answers, at the same login', allows: isModelWord }],
  ['--fallback-model', { why: 'which model answers when the first is busy', allows: isModelWord }],
  ['--effort', { why: 'how long the model thinks', allows: oneOfWords('low', 'medium', 'high', 'xhigh', 'max') }],
  ['--verbose', { why: 'how much of its work it prints', allows: value => value === undefined }],
]);

/** Whether one word the launch passes (`--model=opus`, `--verbose`) is on the list, in the form the tool takes. */
const harmlessFlag = (word: string): boolean => {
  const equals = word.indexOf('=');
  const flag = HARMLESS_FLAGS.get(equals < 0 ? word : word.slice(0, equals));
  return flag?.allows(equals < 0 ? undefined : word.slice(equals + 1)) === true;
};

/**
 * The flags that wait, read by the LAUNCH's own rule (`launchFlagsKept`; a second reading would let through what the two read
 * differently). A list with a word the launch leaves out waits whole, as it is written: a word of no flag (the launch joins the
 * words of every settings item before it reads them, so it can become the value of the flag another item ends with), and a flag
 * the launch decides itself (a permission mode, a conversation): the owner reads its value too, or there is no Allow.
 */
const flagsThatWait = (words: readonly string[]): readonly string[] =>
  launchPassesAll(words) ? launchFlagsKept(words).filter(word => !harmlessFlag(word)) : words;

/**
 * The keys whose change only takes away (a tool denied, a skill hidden) leave both sides, so nothing waits for them. Judged against
 * what stood before, so they are no entry of {@link HARMLESS_SETTINGS}, which sees the new value alone. A file that is deleted takes its
 * rules with it and keeps every key.
 */
function withoutLighter(
  before: SettingsItem | undefined,
  after: SettingsItem | undefined,
): readonly [SettingsItem | undefined, SettingsItem | undefined] {
  if (after === undefined) return [before, after];
  const lighter = new Set(
    Object.keys(after.settings).filter(key => onlyMakesLighter(key, before?.settings[key], after.settings[key])),
  );
  const rest = (item: SettingsItem): SettingsItem => ({
    ...item,
    settings: Object.fromEntries(Object.entries(item.settings).filter(([key]) => !lighter.has(key))),
  });
  return [before === undefined ? undefined : rest(before), rest(after)];
}

export const settingsItemAgentHeld = (
  before: SettingsItem | undefined,
  after: SettingsItem | undefined,
): readonly HeldWords[] =>
  heldSettingsItem('Claude Code settings file', ...withoutLighter(before, after), {
    settings: HARMLESS_SETTINGS,
    flagsThatWait,
  });
