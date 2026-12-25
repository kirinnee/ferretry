/**
 * What an AGENT's write of `config/mcp/<name>.yaml` is held for. An MCP server is a program (`command`, `args`, `env`) or
 * an address (`url`) that starts or is reached in every ferret that uses it, so a ferret that adds or changes one writes
 * code the owner has not seen. The strict shape: EVERY add or change waits (a removed variable, an `everywhere` or `pinned`
 * switch, a scope, a sign-in included); only deleting the whole file passes (a removal is never asked) and an edit that
 * changes nothing. The hold is the kernel's `heldForAgents`: asked for an agent's write, for a text that reached the disk
 * unacknowledged, for a plugin write by a caller not proved to be a person and for a set of files, never for the owner's
 * own ways in, which write on the owner's behalf. Pure and total.
 *
 * The kernel masks `words` with its own rules before anyone reads them; when it will not clear them it shows `plain`
 * and the file. Neither carries an environment value: only the NAMES set or removed.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import type { McpItem } from './wire.ts';

/**
 * NOTHING IS CUT BESIDE AN ALLOW (dominik): a sentence shows the whole command, the whole host and every name. What is longer
 * than the limit is cut AND says so, and says it cannot be allowed here (the kernel gives a card no Allow when its words say it).
 */
const COMMAND_SHOWN = 2000;
const HOST_SHOWN = 253;
const NAMES_SHOWN = 600;
const TOO_LONG = ' (too long to show here, so you cannot allow it here: open the file and add it yourself)';

/** One argument as the card shows it: one with a blank, a quote or nothing in it is quoted, so it never reads like two. */
const argShown = (arg: string): string => (/[\s"'\\]|^$/u.test(arg) ? JSON.stringify(arg) : arg);

/** A command line as a sentence shows it: whole, or cut AND saying it cannot be allowed. */
const commandShown = (raw: string, limit: number): string => {
  // A curved quote inside the command becomes a plain one, so a curved quote on the card is always ours, never the command's.
  const text = raw.replace(/[“”]/gu, '"');
  return text.length <= limit ? `“${text}”` : `“${text.slice(0, limit - 1)}…”${TOO_LONG}`;
};

/** The scheme and host of an address; nothing after them (a path or a query may carry a token). A host that is too long cannot be allowed. */
function addressHost(address: string): string {
  try {
    const parsed = new URL(address);
    return parsed.host.length > HOST_SHOWN
      ? `${parsed.protocol}//${parsed.host.slice(0, 64)}…${TOO_LONG}`
      : `${parsed.protocol}//${parsed.host}`;
  } catch {
    return 'an address that does not parse';
  }
}

/** The program a command line names: its first word when that is a plain program name or path, else "a command". */
export function programWord(commandLine: string): string {
  const first = commandLine.trim().split(/\s+/u)[0] ?? '';
  return /^[\w./+@-]{1,80}$/u.test(first) ? `“${first}”` : 'a command';
}

const listed = (names: readonly string[]): string => {
  const all = names.join(', ');
  return all.length <= NAMES_SHOWN ? all : `${all.slice(0, NAMES_SHOWN - 1)}…${TOO_LONG}`;
};

/** The names a command reads from the environment (`$NAME`, `${NAME}`); `${secret:NAME}` is no name: only the person sets a secret. */
const readNames = (line: string): readonly string[] => [
  ...new Set([...line.matchAll(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/gu)].map(found => found[1] ?? found[2] ?? '')),
];

/**
 * A name the command reads keeps its Allow (adara: taking it away would hit every ordinary hook and stop nobody, since a
 * settings file or a login may set the same name and is not held for an agent yet); the card says that it is set somewhere
 * else too and can change later without asking. What THIS server sets is on the card whole (see `envShown`).
 */
const readEnv = (after: McpItem): string => {
  // A name this server sets itself is on the card with its value: it is not "set somewhere else".
  const names = readNames([after.command ?? '', ...(after.args ?? [])].join(' ')).filter(
    name => after.env?.[name] === undefined,
  );
  return names.length === 0
    ? ''
    : `, it uses ${names.join(', ')}, which is set somewhere else and can change later without asking`;
};

/**
 * Every variable this server sets stands on the card as NAME=value, WHOLE (adara, dominik): a value is the program that runs
 * (`NODE_OPTIONS`, `PATH`, `npm_config_registry`), so "values in the file" never stands beside an Allow. The kernel does the
 * rest: the name of a secret stands and keeps its Allow, a key is hidden and has none, over the limit has none.
 */
const envShown = (env: Readonly<Record<string, unknown>>): string =>
  commandShown(
    Object.entries(env)
      .map(([name, value]) => `${name}=${argShown(textOf(value))}`)
      .join(' '),
    COMMAND_SHOWN,
  );

/** A value as text: a text as it is, anything else as its JSON (a number, a list or an object is never "[object Object]"). */
const textOf = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));

/** A label (a name, a catalog, a pin) is plain letters, digits, blanks, dots and dashes; any other text in one is shown whole. */
const PLAIN_LABEL = /^[\w .-]{1,64}$/u;
const LABEL_KEYS = ['auth', 'harness', 'clonedFrom', 'clonedFromDaemon', 'clonedFromKey', 'installedFrom'] as const;

/** The labels of a server that hold more than plain text, whole: nothing in the file is left out beside an Allow. */
function oddLabels(item: McpItem): string {
  const odd: string[] = [];
  const visit = (name: string, value: unknown): void => {
    if (typeof value === 'string') {
      if (!PLAIN_LABEL.test(value)) odd.push(`${name} ${commandShown(value, COMMAND_SHOWN)}`);
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, inner] of Object.entries(value)) visit(`${name}.${key}`, inner);
    } else if (value !== undefined && typeof value !== 'boolean') {
      odd.push(`${name} ${commandShown(textOf(value), COMMAND_SHOWN)}`);
    }
  };
  for (const key of LABEL_KEYS) visit(key, (item as Readonly<Record<string, unknown>>)[key]);
  return odd.length === 0 ? '' : `, with ${odd.join(', ')}`;
}

/** What one server is, whole: the command or the address, the environment it sets, the sign-in it names, and what it reads. */
function describe(item: McpItem, tense: 'will start' | 'started'): string {
  const what =
    item.command !== undefined
      ? `${tense} ${commandShown([textOf(item.command), ...(item.args ?? []).map(arg => argShown(textOf(arg)))].join(' '), COMMAND_SHOWN)}`
      : `${tense === 'will start' ? 'will connect to' : 'connected to'} ${commandShown(textOf(item.url ?? ''), COMMAND_SHOWN)}`;
  return [
    what,
    Object.keys(item.env ?? {}).length === 0 ? '' : ` with ${envShown(item.env ?? {})} set in its environment`,
    readEnv(item),
    item.oauth === undefined
      ? ''
      : `, signing in with the OAuth client ${commandShown(JSON.stringify(item.oauth), COMMAND_SHOWN)}`,
    item.pinned === true ? ', pinned (its tools are always loaded)' : '',
    oddLabels(item),
  ].join('');
}

/** The words for one held MCP server edit; empty only when nothing changed. */
export function mcpItemAgentHeld(before: McpItem | undefined, after: McpItem | undefined): readonly HeldWords[] {
  // Removing a server takes a program away: it passes at once (lizzette's correction keeps this one, and only this one).
  if (after === undefined) return [];
  if (before !== undefined && JSON.stringify(before) === JSON.stringify(after)) return [];
  const lead = before === undefined ? 'a new' : 'a changed';
  const removed = Object.keys(before?.env ?? {}).filter(name => after.env?.[name] === undefined);
  const where = after.everywhere === true ? ' in every ferret on this machine' : ' in ferrets that use it';
  // A change says what it WAS beside what it will be, whole, so what is taken out stands on the card too.
  const was = before === undefined ? '' : ` (before: it ${describe(before, 'started')})`;
  return [
    {
      words: `${lead} MCP server ${describe(after, 'will start')}${removed.length === 0 ? '' : `, no longer setting ${listed(removed)}`}${where}${was}`,
      plain: `${lead} MCP server that ${after.command !== undefined ? `starts the program ${programWord(textOf(after.command))}` : `reaches ${addressHost(textOf(after.url ?? ''))}`}`,
    },
  ];
}
