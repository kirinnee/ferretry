/**
 * The MCP server tables of the host's OWN two setup files, read for one person's request (the MCP first run). A table
 * holds keys, so this is not part of {@link RuntimesPort}: it is its own port, and only MCP may hold it.
 *
 * Read only. No path comes from the caller, no other key of those files is answered, and nothing here is kept: what a
 * call answers goes into the secret store or is dropped, never into an answer, an event, an error or a log.
 */
import { definePort } from '@ferretry/kernel/contract';

/** One harness's own file, as far as its MCP servers go. */
export interface HostMcpTable {
  readonly harness: string;
  /** The file as the person knows it: `~/.claude.json`. */
  readonly file: string;
  /** How the file is written, which is how its entries are read. */
  readonly format: 'json' | 'toml';
  /** The server table alone, each entry as written. Absent: the file holds none, or could not be read. */
  readonly servers?: Readonly<Record<string, unknown>>;
  /** The file is there and could not be read: one sentence naming it, with nothing of what it holds. */
  readonly problem?: string;
}

export interface RuntimesHostMcpApi {
  /** Reads the files now. A file that is not there is left out. */
  read(): Promise<readonly HostMcpTable[]>;
}

export const RuntimesHostMcpPort = definePort<RuntimesHostMcpApi>('runtimes-host-mcp', { takers: ['mcp'] });
