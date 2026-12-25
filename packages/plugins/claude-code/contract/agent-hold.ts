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
import type { HooksItem } from './wire.ts';

/** How much of one command a sentence shows before it says it was cut; the owner's file view shows the whole. */
const COMMAND_SHOWN = 2000;
/** How much of the whole list a sentence shows before it counts the rest. */
const LIST_SHOWN = 2400;
/** What a cut says: it cannot be allowed (the kernel gives a card no Allow when its words say it). */
const TOO_LONG = ' (too long to show here, so you cannot allow it here: open the file and add it yourself)';
const DEPTH = 4;

/** One argument as the card shows it: one with a blank, a quote or nothing in it is quoted, so it never reads like two. */
const argShown = (arg: string): string => (/[\s"'\\]|^$/u.test(arg) ? JSON.stringify(arg) : arg);

/** A command line as a sentence shows it: cut at the limit AND saying so, because the dangerous part can stand at the end. */
const commandShown = (raw: string, limit: number): string => {
  // A curved quote inside the command becomes a plain one, so a curved quote on the card is always ours, never the command's.
  const text = raw.replace(/[“”]/gu, '"');
  return text.length <= limit ? `“${text}”` : `“${text.slice(0, limit - 1)}…”${TOO_LONG}`;
};

/** The whole list as a sentence shows it: cut at the limit AND saying so. */
const listShown = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…${TOO_LONG}`;

/** What an entry runs: each command line (a command's string `args` joined on, as Claude Code's exec form runs them) and how many hooks of another kind sit beside them. */
interface Runs {
  readonly commands: readonly string[];
  readonly others: number;
}

/** The command line one hook runs: its `command` and, when it has them, its string `args` (the exec form). */
const lineOf = (record: Readonly<Record<string, unknown>>, command: string): string => {
  const args = Array.isArray(record.args) ? record.args.filter((arg): arg is string => typeof arg === 'string') : [];
  return args.length === 0 ? command : [command, ...args.map(argShown)].join(' ');
};

/** Every command an entry holds, nested groups included, in order; a hook that names a `type` but no command counts as another kind. */
function runsOf(entry: unknown, depth = 0): Runs {
  if (typeof entry !== 'object' || entry === null) return { commands: [], others: 0 };
  // Nested deeper than this reads: it is COUNTED as a hook of a kind this machine does not know, never dropped.
  if (depth > DEPTH) return { commands: [], others: Object.keys(entry).length === 0 ? 0 : 1 };
  if (Array.isArray(entry)) {
    const inner = entry.map(item => runsOf(item, depth + 1));
    return { commands: inner.flatMap(run => run.commands), others: inner.reduce((sum, run) => sum + run.others, 0) };
  }
  const record = entry as Readonly<Record<string, unknown>>;
  // The entry's own command AND everything inside it (a group may carry a `command` of its own beside the hooks it holds).
  const own = typeof record.command === 'string' ? [lineOf(record, record.command)] : [];
  const inner = Object.entries(record)
    .filter(([key]) => key !== 'command' && key !== 'args')
    .map(([, value]) => runsOf(value, depth + 1));
  return {
    commands: [...own, ...inner.flatMap(run => run.commands)],
    others: (own.length === 0 && record.type !== undefined ? 1 : 0) + inner.reduce((sum, run) => sum + run.others, 0),
  };
}

/** Whether a `timeout` stands anywhere in an entry. */
function holdsTimeout(entry: unknown, depth = 0): boolean {
  if (depth > DEPTH || typeof entry !== 'object' || entry === null) return false;
  if (Array.isArray(entry)) return entry.some(item => holdsTimeout(item, depth + 1));
  const record = entry as Readonly<Record<string, unknown>>;
  return record.timeout !== undefined || Object.values(record).some(value => holdsTimeout(value, depth + 1));
}

/** The entries of `was` that `now` no longer holds, counted: of two equal hooks with one gone, the one gone is named. */
function goneOf(was: readonly unknown[], now: readonly unknown[]): readonly unknown[] {
  const left = new Map<string, number>();
  for (const entry of now) {
    const key = JSON.stringify(entry);
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  return was.filter(entry => {
    const key = JSON.stringify(entry);
    const count = left.get(key) ?? 0;
    if (count > 0) left.set(key, count - 1);
    return count === 0;
  });
}

/** The names a command reads from the environment (`$NAME`, `${NAME}`); `${secret:NAME}` is no name. */
const readNames = (line: string): readonly string[] => [
  ...new Set([...line.matchAll(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/gu)].map(found => found[1] ?? found[2] ?? '')),
];

/** A label is plain letters, digits, blanks, dots and dashes; any other text in one is shown whole. */
const PLAIN_LABEL = /^[\w .-]{1,64}$/u;

/**
 * Whether an entry holds nothing but what the words below can say whole: a command (with args of texts only), a timeout, a
 * matcher, a status message, and groups of those. Anything else (an http or agent hook, a `shell`, an `env`, an args list
 * with a number in it) is not described in short words: the entry stands on the card WHOLE, as its JSON, so nothing that runs
 * is left out beside an Allow.
 */
function plainEntry(entry: unknown, depth = 0): boolean {
  // A group of several commands where any timeout stands: a timeout that moves to the neighbour would read the same, so it is shown whole.
  if (depth === 0 && runsOf(entry).commands.length > 1 && holdsTimeout(entry)) return false;
  if (depth > DEPTH) return false;
  if (Array.isArray(entry)) return entry.every(item => plainEntry(item, depth + 1));
  if (typeof entry !== 'object' || entry === null) return false;
  const record = entry as Readonly<Record<string, unknown>>;
  // A `type` or `args` with no `command` of its own runs nothing the words could say: shown whole.
  if ((record.type !== undefined || record.args !== undefined) && typeof record.command !== 'string') return false;
  return Object.entries(record).every(([key, value]) => {
    switch (key) {
      case 'type':
        return value === 'command';
      case 'command':
        return typeof value === 'string';
      case 'matcher':
        // A matcher deeper than the top of an entry is not on the card in words: shown whole.
        return typeof value === 'string' && depth === 0;
      case 'statusMessage':
        // A status message is shown to the person, never run; only plain words are left out of the card.
        return typeof value === 'string' && PLAIN_LABEL.test(value);
      case 'timeout':
        return typeof value === 'number';
      case 'args':
        return Array.isArray(value) && value.every(arg => typeof arg === 'string');
      case 'hooks':
        return Array.isArray(value) && plainEntry(value, depth + 1);
      default:
        return false;
    }
  });
}

/** An event name is free text in the file: a plain one is shown as it is, any other WHOLE in quotes (never "does not know" beside an Allow). */
const eventShown = (event: string): string =>
  /^[A-Za-z]{1,40}$/u.test(event) ? event : commandShown(event, COMMAND_SHOWN);

/**
 * What decides WHEN a hook runs is on the card: the `matcher` and the `timeout` of the entry and of every group in it (a guard whose
 * matcher goes from "Bash" to "Nothing", or whose timeout goes to almost nothing, guards no more). Only `statusMessage` is left out.
 */
function whenOf(entry: unknown, depth = 0): readonly string[] {
  if (depth > DEPTH || typeof entry !== 'object' || entry === null) return [];
  if (Array.isArray(entry)) return entry.flatMap(item => whenOf(item, depth + 1));
  const record = entry as Readonly<Record<string, unknown>>;
  return [
    ...(typeof record.matcher === 'string' ? [`matcher ${commandShown(record.matcher, COMMAND_SHOWN)}`] : []),
    ...(typeof record.timeout === 'number' ? [`timeout ${String(record.timeout)}`] : []),
    ...(Array.isArray(record.hooks) ? whenOf(record.hooks, depth + 1) : []),
  ];
}

/** The program a command line names: its first word when that is a plain program name or path, else "a command". */
const programWord = (commandLine: string): string => {
  const first = commandLine.trim().split(/\s+/u)[0] ?? '';
  return /^[\w./+@-]{1,80}$/u.test(first) ? `“${first}”` : 'a command';
};

/** A hook entry that says nothing at all (no keys, no items): 'no command', not 'a kind this machine does not know'. */
const isEmptyEntry = (entry: unknown): boolean =>
  entry === null ||
  entry === undefined ||
  (Array.isArray(entry) ? entry.length === 0 : typeof entry === 'object' && Object.keys(entry as object).length === 0);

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

/** What a command reads from the environment says it is set somewhere else too, and can change later without asking. */
const readNote = (commands: readonly string[]): string => {
  const names = readNames(commands.join(' '));
  return names.length === 0
    ? ''
    : `, it uses ${names.join(', ')}, which is set somewhere else and can change later without asking`;
};

/** One entry as a line of words: what it runs, and when. */
function describeLine({
  event,
  entry,
  commands,
  others,
}: {
  readonly event: string;
  readonly entry: unknown;
  readonly commands: readonly string[];
  readonly others: number;
}): string {
  return !isEmptyEntry(entry) && !plainEntry(entry)
    ? `on ${eventShown(event)}: ${commandShown(JSON.stringify(entry), COMMAND_SHOWN)}`
    : `on ${eventShown(event)}${whenOf(entry)
        .map(part => `, ${part}`)
        .join(
          '',
        )}: ${commands.length === 0 ? (isEmptyEntry(entry) ? 'a hook with no command' : 'a hook of a kind this machine does not know') : `${commands.map(command => commandShown(command, COMMAND_SHOWN)).join(' and ')}${others > 0 ? ' and a hook of a kind this machine does not know (see the file)' : ''}${readNote(commands)}`}`;
}

/** What went out between two hook lists, as lines: each hook named, and an empty list of an event too. */
function wentLines(
  before: Readonly<Record<string, readonly unknown[]>>,
  after: Readonly<Record<string, readonly unknown[]>>,
): readonly string[] {
  return Object.entries(before).flatMap(([event, entries]) => {
    const gone = goneOf(entries, after[event] ?? []);
    if (gone.length > 0) return gone.map(entry => describeLine({ event, entry, ...runsOf(entry) }));
    return entries.length === 0 && after[event] === undefined ? [`on ${eventShown(event)}: an empty list`] : [];
  });
}

/** The words for one held hooks edit; empty when what is left is the old list with entries taken out (or a description). */
export function hooksItemAgentHeld(before: HooksItem | undefined, after: HooksItem | undefined): readonly HeldWords[] {
  if (after === undefined) {
    if (before === undefined) return [];
    const plain =
      'the Claude Code hooks file is being deleted, which removes its hooks (one of them may be a safety check)';
    // The hooks that go stand on the card with their commands, as a taken-out hook does.
    const words = `${plain} (taken out: ${listShown(wentLines(before.hooks, {}).join('; '), LIST_SHOWN)})`;
    return [{ words, plain }];
  }
  // A description is never run; plain words pass, any other text in a NEW description stands on the card whole.
  const described =
    after.description !== undefined && after.description !== before?.description && !PLAIN_LABEL.test(after.description)
      ? `, with the description ${commandShown(after.description, COMMAND_SHOWN)}`
      : '';
  // The order of the EVENT names says nothing (each event is a key); the order of a list under one does.
  const canon = (hooks: HooksItem['hooks']): string =>
    JSON.stringify(
      Object.keys(hooks)
        .sort()
        .map(event => [event, hooks[event]]),
    );
  if (before !== undefined && canon(before.hooks) === canon(after.hooks)) {
    return described === ''
      ? []
      : [
          {
            words: `a changed Claude Code hook list${described}`,
            plain: 'a changed Claude Code hook list with a description',
          },
        ];
  }
  const events = Object.entries(after.hooks);
  if (before !== undefined) {
    const dropped = Object.keys(before.hooks).filter(event => after.hooks[event] === undefined);
    const takenOut =
      events.every(([event, entries]) => onlyTakenOut(before.hooks[event] ?? [], entries)) &&
      (dropped.length > 0 || events.some(([event, entries]) => entries.length < (before.hooks[event] ?? []).length));
    if (takenOut) {
      const words = `a changed Claude Code hook list removes hooks (one of them may be a safety check) on ${[...dropped, ...events.filter(([event, entries]) => entries.length < (before.hooks[event] ?? []).length).map(([event]) => event)].map(eventShown).join(', ')}`;
      // The hooks that go are NAMED, not only counted: a guard that goes stands on the card with its command.
      const gone = wentLines(before.hooks, after.hooks);
      return [
        {
          words: `${words} (taken out: ${listShown(gone.join('; '), LIST_SHOWN)})${described}`,
          plain: 'a changed Claude Code hook list removes hooks',
        },
      ];
    }
  }
  const lead = before === undefined ? 'a new' : 'a changed';
  // Only what is new or changed is named; an entry the owner already approved is not repeated.
  const kept = (event: string): boolean => {
    const was = (before?.hooks[event] ?? []).map(old => JSON.stringify(old));
    const now = (after.hooks[event] ?? []).map(entry => JSON.stringify(entry));
    // The entries both lists hold, in the order each list has them: another ORDER is a change the card must show.
    const wasSet = new Set(was);
    const nowSet = new Set(now);
    return (
      JSON.stringify(was.filter(item => nowSet.has(item))) === JSON.stringify(now.filter(item => wasSet.has(item)))
    );
  };
  // Asked once per event, and the old entries as a set: a file of thousands of entries must not stall the daemon's one thread (adara).
  const known = new Map(
    events.map(([event]) => [
      event,
      kept(event) ? new Set((before?.hooks[event] ?? []).map(old => JSON.stringify(old))) : new Set<string>(),
    ]),
  );
  const approved = (event: string, entry: unknown): boolean => known.get(event)?.has(JSON.stringify(entry)) === true;
  const lines = events.flatMap(([event, entries]) =>
    entries.filter(entry => !approved(event, entry)).map(entry => ({ event, entry, ...runsOf(entry) })),
  );
  const words = lines.map(describeLine);
  // What a change takes out or replaces stands on the card WHOLE too, beside what it adds (adara: a removed guard is named).
  const wasLines = wentLines(before?.hooks ?? {}, after.hooks);
  const was = wasLines.length === 0 ? '' : ` (before: ${listShown(wasLines.join('; '), LIST_SHOWN)})`;
  // Every line is an entry that was already there: the same hooks, in another order.
  const oldEntries = new Map<string, Set<string>>();
  const oldSet = (event: string): Set<string> => {
    const have = oldEntries.get(event);
    if (have !== undefined) return have;
    const made = new Set((before?.hooks[event] ?? []).map(old => JSON.stringify(old)));
    oldEntries.set(event, made);
    return made;
  };
  const reordered =
    before !== undefined &&
    lines.length > 0 &&
    lines.every(({ event, entry }) => oldSet(event).has(JSON.stringify(entry)));
  let shown = '';
  let count = 0;
  for (const line of words) {
    const next = shown === '' ? line : `${shown}; ${line}`;
    if (shown !== '' && next.length > LIST_SHOWN) break;
    shown = listShown(next, LIST_SHOWN);
    count += 1;
  }
  const more = words.length - count;
  // What the change takes away is named too, beside what it adds: a guard can go in the same save that brings a new hook.
  const goneOn = Object.entries(before?.hooks ?? {})
    .filter(([event, entries]) => goneOf(entries, after.hooks[event] ?? []).length > 0)
    .map(([event]) => event);
  const takes =
    goneOn.length === 0
      ? ''
      : ` and removes hooks (one of them may be a safety check) on ${goneOn.map(eventShown).join(', ')}`;
  const allPrograms = [
    ...new Set(lines.flatMap(({ commands }) => (commands.length === 0 ? ['a hook'] : commands.map(programWord)))),
  ];
  const programs = allPrograms.slice(0, 6);
  return [
    {
      words: `${lead} Claude Code hook ${shown === '' ? 'has no command' : `will run ${shown}`}${more > 0 ? ` and ${String(more)} more${TOO_LONG}` : ''}${takes}${was}${reordered ? ' (the same hooks in another order)' : ''}${described}`,
      plain: `${lead} Claude Code hook that runs ${programs.length === 0 ? 'a command' : programs.join(', ')}${allPrograms.length > programs.length ? ' and more (see the file)' : ''}${lines.some(({ entry, commands, others }) => others > 0 || (commands.length === 0 && !isEmptyEntry(entry))) ? ' and a hook of a kind this machine does not know' : ''}${takes}`,
    },
  ];
}
