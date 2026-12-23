/**
 * What an AGENT's write of `config/mcp/<name>.yaml` is held for. An MCP server is a program (`command`, `args`, `env`)
 * or an address (`url`) that starts or is reached in every ferret that uses it, so a ferret that adds or changes one
 * writes code the owner has not seen. The hold is the kernel's `heldForAgents`: asked for an agent's write and for a text
 * that reached the disk unacknowledged (a hand edit, a copied file), never for the owner's own ways in (the app's MCP
 * page, `fy mcp add`, an import, a catalogue or registry install), which write on the owner's behalf and are
 * acknowledged. A removal is never asked. Pure and total.
 *
 * The sentence says WHAT WILL START: the command and its arguments, the address's host only (a path or a query may carry
 * a token), the NAMES of the environment variables set (never a value), and where it applies. The file's own path is on
 * the Request the owner reads.
 */
import type { McpItem } from './wire.ts';

/** How much of a command line a sentence shows before it says it was cut; the owner's file view shows the whole. */
const COMMAND_SHOWN = 160;
/** How many environment variable names a sentence lists before it counts the rest. */
const ENV_NAMES_SHOWN = 6;

const cut = (text: string, limit: number): string => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`);

/** The scheme and host of an address; nothing after them (a path or a query may carry a token). */
function addressHost(address: string): string {
  try {
    const parsed = new URL(address);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return 'an address that does not parse';
  }
}

/** The environment variable names the edit adds or changes: a name only taken away is a narrowing and is not listed. */
const changedEnvNames = (before: McpItem | undefined, after: McpItem): readonly string[] =>
  Object.entries(after.env ?? {})
    .filter(([name, value]) => before?.env?.[name] !== value)
    .map(([name]) => name);

/** Whether what is started or reached differs: the command and its words, or the address with its sign-in. */
const startsSomethingElse = (before: McpItem | undefined, after: McpItem): boolean =>
  before === undefined ||
  before.command !== after.command ||
  JSON.stringify(before.args ?? null) !== JSON.stringify(after.args ?? null) ||
  before.url !== after.url ||
  before.auth !== after.auth ||
  JSON.stringify(before.oauth ?? null) !== JSON.stringify(after.oauth ?? null);

/** The words for one held MCP server edit; empty when the edit starts nothing new (a description, a pin, a removal of a variable). */
export function mcpItemAgentHeld(before: McpItem | undefined, after: McpItem): readonly string[] {
  const names = changedEnvNames(before, after);
  const wider = after.everywhere === true && before?.everywhere !== true;
  if (!startsSomethingElse(before, after) && names.length === 0 && !wider) return [];
  const what =
    after.command !== undefined
      ? `will start \`${cut([after.command, ...(after.args ?? [])].join(' '), COMMAND_SHOWN)}\``
      : `will connect to ${addressHost(after.url ?? '')} (its path and query are in the file)`;
  const env =
    names.length === 0
      ? ''
      : ` with ${names.slice(0, ENV_NAMES_SHOWN).join(', ')}${names.length > ENV_NAMES_SHOWN ? ` and ${String(names.length - ENV_NAMES_SHOWN)} more` : ''} set in its environment (the values are in the file)`;
  const where = after.everywhere === true ? ' in every ferret on this machine' : ' in each ferret that uses it';
  return [`${before === undefined ? 'a new' : 'a changed'} MCP server ${what}${env}${where}`];
}
