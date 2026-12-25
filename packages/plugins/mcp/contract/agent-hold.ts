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
 * settings file or a login may set the same name and is not held for an agent yet), and the card says what it stands for: the
 * value this server sets, whole, and that another place may set it and change it later without asking.
 */
const readEnv = (after: McpItem): string => {
  const names = readNames([after.command ?? '', ...(after.args ?? [])].join(' '));
  if (names.length === 0) return '';
  const own = names.filter(name => after.env?.[name] !== undefined);
  const shown = own.map(name => `${name}=${String(after.env?.[name]).replace(/[“”]/gu, '"')}`).join(' ');
  const tooLong = shown.length > NAMES_SHOWN;
  return [
    own.length === 0
      ? ''
      : `, reading ${tooLong ? `${shown.slice(0, NAMES_SHOWN - 1)}…${TOO_LONG}` : `“${shown}” from its own environment`}`,
    `, it uses ${names.join(', ')}, which is set somewhere else and can change later without asking`,
  ].join('');
};

/** The words for one held MCP server edit; empty only when nothing changed. */
export function mcpItemAgentHeld(before: McpItem | undefined, after: McpItem | undefined): readonly HeldWords[] {
  // Removing a server takes a program away: it passes at once (lizzette's correction keeps this one, and only this one).
  if (after === undefined) return [];
  if (before !== undefined && JSON.stringify(before) === JSON.stringify(after)) return [];
  const lead = before === undefined ? 'a new' : 'a changed';
  const what =
    after.command !== undefined
      ? `will start ${commandShown([after.command, ...(after.args ?? [])].join(' '), COMMAND_SHOWN)}`
      : `will connect to ${addressHost(after.url ?? '')} (the full address is in the file)`;
  const set = Object.keys(after.env ?? {});
  const removed = Object.keys(before?.env ?? {}).filter(name => after.env?.[name] === undefined);
  const env = [
    set.length === 0 ? '' : ` with ${listed(set)} set in its environment (values in the file)`,
    readEnv(after),
    removed.length === 0 ? '' : `, no longer setting ${listed(removed)}`,
  ].join('');
  const where = after.everywhere === true ? ' in every ferret on this machine' : ' in ferrets that use it';
  return [
    {
      words: `${lead} MCP server ${what}${env}${where}`,
      plain: `${lead} MCP server that ${after.command !== undefined ? `starts the program ${programWord(after.command)}` : `reaches ${addressHost(after.url ?? '')}`}`,
    },
  ];
}
