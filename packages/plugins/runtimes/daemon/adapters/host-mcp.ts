/**
 * `RuntimesHostMcpPort` over the host's files: for each harness, the one file it keeps its own MCP servers in, and only
 * that table of it. The files and table names are the harness kit's (`mcpImport`), never the caller's. A link, a folder
 * that is a link, a file too large or one that does not parse answers a sentence naming the file and nothing of it.
 */
import { join, relative } from 'node:path';
import type { HostMcpTable, RuntimesHarnessKit } from '../../contract/index.ts';
import { hostFolderOf, supportedKinds } from '../lib/harness-kind.ts';
import type { HarnessKind } from '../lib/manifest.ts';
import { parseSettings } from '../lib/settings.ts';
import type { HostFiles } from './ports.ts';

export interface HostMcpDeps {
  readonly files: Pick<HostFiles, 'lstat' | 'readText'>;
  readonly userHome: string;
  readonly maxBytes: number;
}

type McpImport = NonNullable<RuntimesHarnessKit['mcpImport']>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

async function tableOf(deps: HostMcpDeps, kind: HarnessKind, spec: McpImport): Promise<HostMcpTable | undefined> {
  // `mcp`: the one file beside the home. `settings`: the harness's own settings file, inside its home.
  const folder = spec.document === 'mcp' ? deps.userHome : join(deps.userHome, hostFolderOf(kind));
  const path = join(folder, spec.file);
  const file = `~/${relative(deps.userHome, path)}`;
  const base = { harness: kind, file, format: spec.format };
  const unread: HostMcpTable = { ...base, problem: `${file} could not be read.` };
  try {
    if (folder !== deps.userHome) {
      const home = await deps.files.lstat(folder);
      if (home === undefined) return undefined;
      if (home.kind !== 'directory') return unread;
    }
    const info = await deps.files.lstat(path);
    if (info === undefined) return undefined;
    if (info.kind !== 'file' || info.size > deps.maxBytes) return unread;
    const text = await deps.files.readText(path);
    if (text === undefined) return undefined;
    if (text.trim() === '') return base;
    const servers = parseSettings(text, spec.format)[spec.table];
    return isRecord(servers) ? { ...base, servers } : base;
  } catch {
    // The parser's and the disk's words can quote the file: none of them leaves here.
    return unread;
  }
}

/** Reads each harness's own server table NOW. Nothing is kept between calls. */
export async function readHostMcpTables(
  deps: HostMcpDeps,
  kits: ReadonlyMap<HarnessKind, RuntimesHarnessKit>,
): Promise<readonly HostMcpTable[]> {
  const tables = await Promise.all(
    supportedKinds().map(async kind => {
      const spec = kits.get(kind)?.mcpImport;
      return spec === undefined ? undefined : await tableOf(deps, kind, spec);
    }),
  );
  return tables.filter(table => table !== undefined);
}
