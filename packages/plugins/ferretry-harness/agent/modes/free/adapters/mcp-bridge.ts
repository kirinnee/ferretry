// Written for Ferretry; the idea (MCP reached from bash, never turned into model tools) is microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/mcp.py — MIT, Copyright (c) Microsoft Corporation.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Masker } from '../../../tools/mask.ts';
import type { McpPort } from '../lib/mcp-port.ts';
import { formatToolList, formatToolSchema, parseCallArguments, parseShimRequest, shimScript } from '../lib/mcp-shim.ts';

const MCP_CALL_TIMEOUT_MS = 120_000;
const SWEEP_MS = 100;

export interface McpBridge {
  /** The directory to put first on a command's PATH: it holds `fy-mcp`. */
  readonly binDir: string;
  close(): void;
}

const read = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

/** The answer files, `code` last and by rename, so the shim that waits for `code` never sees half an answer. */
function answer(dir: string, out: string, code: number): void {
  writeFileSync(join(dir, 'out'), out.endsWith('\n') || out === '' ? out : `${out}\n`);
  writeFileSync(join(dir, 'code.tmp'), String(code));
  renameSync(join(dir, 'code.tmp'), join(dir, 'code'));
}

async function serve(dir: string, mcp: McpPort, signal: AbortSignal, mask: Masker): Promise<void> {
  // What a tool returns goes to the model, the journal and the transcript: a secret value in it is masked first.
  const reply = (out: string, code: number): void => answer(dir, mask.apply(out), code);
  const request = parseShimRequest({
    server: read(join(dir, 'server')),
    tool: read(join(dir, 'tool')),
    args: read(join(dir, 'args')),
  });
  if ('error' in request) return reply(request.error, 2);
  const servers = mcp.servers();
  if (!servers.includes(request.server)) {
    return reply(`fy-mcp: no MCP server named ${request.server}. Servers: ${servers.join(', ') || 'none'}`, 2);
  }
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(MCP_CALL_TIMEOUT_MS)]);
  try {
    if (request.kind === 'list') return reply(formatToolList(request.server, mcp.listTools(request.server)), 0);
    if (request.kind === 'describe') {
      const tool = mcp.listTools(request.server).find(t => t.name === request.tool);
      return tool
        ? reply(formatToolSchema(tool), 0)
        : reply(`fy-mcp: ${request.server} has no tool named ${request.tool}`, 2);
    }
    const args = parseCallArguments(request.args);
    if (!args.ok) return reply(args.message, 2);
    const result = await mcp.callTool(request.server, request.tool, args.value, bounded);
    return reply(result.text, result.isError ? 1 : 0);
  } catch (e) {
    return reply(`fy-mcp: ${e instanceof Error ? e.message : String(e)}`, 1);
  }
}

/**
 * Put `fy-mcp` on disk and answer what it drops into the mailbox. The mailbox is inside the session's own `.state`,
 * mode 0700; the shim exists only while this agent does (a stale mailbox is swept at start).
 */
export function startMcpBridge(sessionStateDir: string, mcp: McpPort, signal: AbortSignal, mask: Masker): McpBridge {
  const mailbox = join(sessionStateDir, 'mcp');
  const calls = join(mailbox, 'calls');
  const binDir = join(mailbox, 'bin');
  rmSync(mailbox, { recursive: true, force: true });
  mkdirSync(calls, { recursive: true, mode: 0o700 });
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const shim = join(binDir, 'fy-mcp');
  writeFileSync(shim, shimScript(mailbox));
  chmodSync(shim, 0o755);

  const taken = new Set<string>();
  const sweep = (): void => {
    if (!existsSync(calls)) return;
    const names = readdirSync(calls);
    for (const name of taken) if (!names.includes(name)) taken.delete(name);
    for (const name of names) {
      const dir = join(calls, name);
      if (taken.has(name) || !existsSync(join(dir, 'ready')) || existsSync(join(dir, 'code'))) continue;
      taken.add(name);
      void serve(dir, mcp, signal, mask).catch(() => undefined); // the shell that asked may be gone (its timeout killed it)
    }
  };
  const timer = setInterval(sweep, SWEEP_MS);
  return {
    binDir,
    close: () => {
      clearInterval(timer);
      rmSync(mailbox, { recursive: true, force: true });
    },
  };
}
