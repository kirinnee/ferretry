// Written for Ferretry; the command surface follows microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/mcp.py (MIT, Copyright (c) Microsoft Corporation): MCP is reached from bash, never turned into model tools.

/** One request the shell shim dropped into the mailbox. */
export type ShimRequest =
  | { readonly kind: 'list'; readonly server: string }
  | { readonly kind: 'describe'; readonly server: string; readonly tool: string }
  | { readonly kind: 'call'; readonly server: string; readonly tool: string; readonly args: string };

/** What the files of one mailbox entry say: `server`, `tool` and `args` (the last two may be absent). */
export function parseShimRequest(files: {
  readonly server: string | null;
  readonly tool: string | null;
  readonly args: string | null;
}): ShimRequest | { readonly error: string } {
  const server = (files.server ?? '').trim();
  if (!server) return { error: 'fy-mcp: no server named' };
  if (files.tool === null || files.tool === '') return { kind: 'list', server };
  if (files.args === null) return { kind: 'describe', server, tool: files.tool };
  return { kind: 'call', server, tool: files.tool, args: files.args };
}

/** The arguments of a call: a JSON object (an empty string means none). */
export function parseCallArguments(
  args: string,
): { readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false; readonly message: string } {
  if (args.trim() === '') return { ok: true, value: {} };
  try {
    const value: unknown = JSON.parse(args);
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      return { ok: false, message: 'fy-mcp: the arguments must be a JSON object' };
    return { ok: true, value: value as Record<string, unknown> };
  } catch (e) {
    return {
      ok: false,
      message: `fy-mcp: the arguments are not valid JSON (${e instanceof Error ? e.message : String(e)})`,
    };
  }
}

export interface ToolInfo {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
}

const firstLine = (s: string | undefined): string =>
  (s ?? '')
    .split('\n')
    .find(l => l.trim() !== '')
    ?.trim() ?? '';

export const formatToolList = (server: string, tools: readonly ToolInfo[]): string =>
  tools.length === 0
    ? `${server}: no tools`
    : tools.map(t => (firstLine(t.description) ? `${t.name} — ${firstLine(t.description)}` : t.name)).join('\n');

export const formatToolSchema = (tool: ToolInfo): string =>
  `${tool.name}${tool.description ? `\n${tool.description}` : ''}\ninput schema:\n${JSON.stringify(tool.inputSchema ?? { type: 'object' }, null, 2)}`;

const quote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * The `fy-mcp` script: POSIX sh, so it needs nothing the machine may not have. It drops its request into a mailbox
 * directory the agent watches (a Unix socket needs a client program that bash does not have), waits for the answer
 * files, prints the output and exits with the code. Arguments travel in files, never through another shell.
 */
export function shimScript(mailbox: string): string {
  return `#!/bin/sh
# fy-mcp: reach this ferret's MCP servers from bash. Written by the Ferretry agent for this session; do not edit.
#   fy-mcp <server>                list the server's tools
#   fy-mcp <server> <tool>         show a tool with its input schema
#   fy-mcp <server> <tool> '<json>' call it (use '{}' for no arguments)
MAILBOX=${quote(mailbox)}
if [ "$#" -lt 1 ] || [ "$#" -gt 3 ]; then
  echo "usage: fy-mcp <server> [<tool> ['<JSON arguments>']]" >&2
  exit 2
fi
[ -d "$MAILBOX/calls" ] || { echo "fy-mcp: the agent that owns this shell is not running" >&2; exit 3; }
dir=$(mktemp -d "$MAILBOX/calls/c.XXXXXXXX") || exit 3
printf '%s' "$1" > "$dir/server"
[ "$#" -ge 2 ] && printf '%s' "$2" > "$dir/tool"
[ "$#" -ge 3 ] && printf '%s' "$3" > "$dir/args"
: > "$dir/ready"
while [ ! -f "$dir/code" ]; do sleep 0.05; done
cat "$dir/out"
code=$(cat "$dir/code")
rm -rf "$dir"
exit "\${code:-1}"
`;
}
