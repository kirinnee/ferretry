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

/** How much of a command line a sentence shows before it says it was cut; the owner's file view shows the whole. */
const COMMAND_SHOWN = 160;
/** The longest a name or a host is shown: a longer one is cut (a file may hold a name of any length, and the rule that judges the sentence is bounded). */
const MAX_NAME = 64;
/** How many environment variable names a sentence lists before it counts the rest. */
const ENV_NAMES_SHOWN = 6;

/** A command line as a sentence shows it: cut at the limit AND saying so, because the dangerous part can stand at the end. */
const commandShown = (raw: string, limit: number): string => {
  // A curved quote inside the command becomes a plain one, so a curved quote on the card is always ours, never the command's.
  const text = raw.replace(/[“”]/gu, '"');
  return text.length <= limit ? `“${text}”` : `“${text.slice(0, limit - 1)}…” (cut, the whole command is in the file)`;
};

/** The scheme and host of an address; nothing after them (a path or a query may carry a token). */
function addressHost(address: string): string {
  try {
    const parsed = new URL(address);
    // The END of a host says whose it is: a long one keeps its last letters, with a sign in front that the start is cut.
    const host = parsed.host.length > MAX_NAME ? `…${parsed.host.slice(-MAX_NAME)}` : parsed.host;
    return `${parsed.protocol}//${host}`;
  } catch {
    return 'an address that does not parse';
  }
}

/** The program a command line names: its first word when that is a plain program name or path, else "a command". */
export function programWord(commandLine: string): string {
  const first = commandLine.trim().split(/\s+/u)[0] ?? '';
  return /^[\w./+@-]{1,80}$/u.test(first) ? `“${first}”` : 'a command';
}

const listed = (names: readonly string[]): string =>
  `${names
    .slice(0, ENV_NAMES_SHOWN)
    .map(name => (name.length > MAX_NAME ? `${name.slice(0, MAX_NAME)}…` : name))
    .join(', ')}${names.length > ENV_NAMES_SHOWN ? ` and ${String(names.length - ENV_NAMES_SHOWN)} more` : ''}`;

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
