/**
 * What an AGENT's write of `config/claude-code/hooks/<name>.yaml` is held for. A hook is a command Claude Code runs on an
 * event in every ferret whose profile names it (a Codex hook is held the same way, owner ruling !A525 item 9). The strict
 * shape: EVERY change waits, and TAKING HOOKS AWAY waits too (an entry taken out, an event dropped, the whole file
 * deleted): a hook can be a guard (a PreToolUse check), so a removal loosens (owner correction 2026-12-23). Only a change
 * of the description, and the very same hooks, pass. The hold is the kernel's `heldForAgents`: asked for an
 * agent's write, a text that reached the disk unacknowledged, a plugin write by a caller not proved to be a person and a set
 * of files, never for the owner's own ways in. Pure and total.
 *
 * The kernel masks `words` with its own rules before anyone reads them; when it will not clear them it shows `plain` and the
 * file. A hook's command is shown as written; the kernel's rule for text that may hold a credential decides whether it stays.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldSettingsItem } from '@ferretry/std/held-words';
import type { HooksItem, SettingsItem } from './wire.ts';

/** How much of one command a sentence shows before it says it was cut; the owner's file view shows the whole. */
const COMMAND_SHOWN = 120;
/** How much of the whole list a sentence shows before it counts the rest. */
const LIST_SHOWN = 240;
const DEPTH = 4;

const cut = (text: string, limit: number): string => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`);

/** Every `command` string an entry holds, nested groups included, in order. */
function commandsOf(entry: unknown, depth = 0): readonly string[] {
  if (depth > DEPTH || typeof entry !== 'object' || entry === null) return [];
  if (Array.isArray(entry)) return entry.flatMap(item => commandsOf(item, depth + 1));
  const record = entry as Readonly<Record<string, unknown>>;
  return [
    ...(typeof record.command === 'string' ? [record.command] : []),
    ...Object.entries(record)
      .filter(([key]) => key !== 'command')
      .flatMap(([, value]) => commandsOf(value, depth + 1)),
  ];
}

/** The program a command line names: its first word when that is a plain program name or path, else "a command". */
const programWord = (commandLine: string): string => {
  const first = commandLine.trim().split(/\s+/u)[0] ?? '';
  return /^[\w./+@-]{1,80}$/u.test(first) ? `\`${first}\`` : 'a command';
};

/** Whether `after` is `before` with entries taken out and nothing else: the same order, nothing added, changed or moved. */
function onlyTakenOut(before: readonly unknown[], after: readonly unknown[]): boolean {
  let at = 0;
  for (const entry of after) {
    const wanted = JSON.stringify(entry);
    while (at < before.length && JSON.stringify(before[at]) !== wanted) at += 1;
    if (at >= before.length) return false;
    at += 1;
  }
  return true;
}

/** The words for one held hooks edit; empty when what is left is the old list with entries taken out (or a description). */
export function hooksItemAgentHeld(before: HooksItem | undefined, after: HooksItem | undefined): readonly HeldWords[] {
  if (after === undefined) {
    const words = 'the Claude Code hooks file is being deleted, which takes its hooks (a guard may be among them) away';
    return before === undefined ? [] : [{ words, plain: words }];
  }
  if (before !== undefined && JSON.stringify(before.hooks) === JSON.stringify(after.hooks)) return [];
  const events = Object.entries(after.hooks);
  if (before !== undefined) {
    const dropped = Object.keys(before.hooks).filter(event => after.hooks[event] === undefined);
    const takenOut =
      events.every(([event, entries]) => onlyTakenOut(before.hooks[event] ?? [], entries)) &&
      (dropped.length > 0 || events.some(([event, entries]) => entries.length < (before.hooks[event] ?? []).length));
    if (takenOut) {
      const words = `a changed Claude Code hook list takes hooks (a guard may be among them) away on ${[...dropped, ...events.filter(([event, entries]) => entries.length < (before.hooks[event] ?? []).length).map(([event]) => event)].join(', ')}`;
      return [{ words, plain: 'a changed Claude Code hook list takes hooks away' }];
    }
  }
  const lead = before === undefined ? 'a new' : 'a changed';
  // Only what is new or changed is named; an entry the owner already approved is not repeated.
  const approved = (event: string, entry: unknown): boolean =>
    (before?.hooks[event] ?? []).some(old => JSON.stringify(old) === JSON.stringify(entry));
  const lines = events.flatMap(([event, entries]) =>
    entries.filter(entry => !approved(event, entry)).map(entry => ({ event, commands: commandsOf(entry) })),
  );
  const words = lines.map(
    ({ event, commands }) =>
      `on ${event}: ${commands.length === 0 ? 'a hook this machine cannot describe' : commands.map(command => `\`${cut(command, COMMAND_SHOWN)}\``).join(' and ')}`,
  );
  let shown = '';
  let count = 0;
  for (const line of words) {
    const next = shown === '' ? line : `${shown}; ${line}`;
    if (shown !== '' && next.length > LIST_SHOWN) break;
    shown = cut(next, LIST_SHOWN);
    count += 1;
  }
  const more = words.length - count;
  // What the change takes away is named too, beside what it adds: a guard can go in the same save that brings a new hook.
  const goneOn = Object.entries(before?.hooks ?? {})
    .filter(([event, entries]) =>
      entries.some(old => !(after.hooks[event] ?? []).some(now => JSON.stringify(now) === JSON.stringify(old))),
    )
    .map(([event]) => event);
  const takes = goneOn.length === 0 ? '' : ` and takes hooks (a guard may be among them) away on ${goneOn.join(', ')}`;
  const programs = [
    ...new Set(lines.flatMap(({ commands }) => (commands.length === 0 ? ['a hook'] : commands.map(programWord)))),
  ].slice(0, 6);
  return [
    {
      words: `${lead} Claude Code hook will run ${shown === '' ? 'nothing the machine can describe' : shown}${more > 0 ? ` and ${String(more)} more (see the file)` : ''}${takes}`,
      plain: `${lead} Claude Code hook that runs ${programs.length === 0 ? 'a command' : programs.join(', ')}${takes}`,
    },
  ];
}

/**
 * Top-level Claude settings known to be harmless while their value stays a plain string, number or boolean: how it looks and
 * what it says, nothing that starts a program, loads one, reaches an address or widens a permission. A short list on
 * purpose: a new Claude version adds keys, and every key not on it waits.
 */
const HARMLESS_SETTINGS: ReadonlySet<string> = new Set([
  'model',
  'theme',
  'language',
  'outputStyle',
  'verbose',
  'alwaysThinkingEnabled',
  'spinnerTipsEnabled',
  'cleanupPeriodDays',
  'includeCoAuthoredBy',
  'editorMode',
]);

/** Launch flags known to be harmless; the others (`--plugin-dir`, `--add-dir`, `--agents`, `--allowedTools`, `--settings`, `--mcp-config`...) wait. */
const HARMLESS_FLAGS: ReadonlySet<string> = new Set(['--model', '--effort', '--fallback-model', '--verbose']);
const VALUE_FLAGS: ReadonlySet<string> = new Set(['--model', '--effort', '--fallback-model']);

/**
 * What an AGENT's write of `config/claude-code/settings/<name>.yaml` is held for: EVERY key and flag, taking one out too,
 * except the short harmless list above. A `statusLine`, an `apiKeyHelper`, `hooks`, `env` (a base address), `permissions`,
 * `enabledPlugins` and any flag that starts or loads a program or changes the address or permissions all wait. The owner's
 * own ways in are not held (`loosens` keeps its own, narrower meaning).
 */
export const settingsItemAgentHeld = (
  before: SettingsItem | undefined,
  after: SettingsItem | undefined,
): readonly HeldWords[] =>
  heldSettingsItem('Claude Code settings component', before, after, {
    harmlessSettings: HARMLESS_SETTINGS,
    takesValue: name => VALUE_FLAGS.has(name),
    harmlessFlag: unit => HARMLESS_FLAGS.has(unit.name),
  });
