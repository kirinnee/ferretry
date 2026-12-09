import { createHash } from 'node:crypto';
import type { AcpMcpServerSpec } from '../../../contract/index.ts';

/** The address with no sign-in, query or fragment: those are where a token lives, so they never reach the digest. */
const bareUrl = (text: string): string => {
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return text.split(/[?#]/u)[0] ?? '';
  }
};

/**
 * A stable identity for one MCP server's CONFIG, so a per-run "Allow this tool" grant cannot follow a server whose name was
 * re-pointed at another command or address. It is the SHA-256 of canonical JSON (fixed key order) of
 * `{name, transport, command + args}` for a stdio server or `{name, transport, url}` for an HTTP one.
 *
 * What it deliberately leaves out: env values and names, header values and names, and anything in a URL after its path (user,
 * password, query, fragment). Those carry credentials, and a credential must neither change a grant's identity nor be
 * recoverable from it. The cost, declared in docs/mcp-apps-frame.md: a re-keyed credential or a changed query keeps a grant.
 */
export function serverDigest(spec: AcpMcpServerSpec): string {
  const identity =
    'command' in spec
      ? { name: spec.name, transport: 'stdio', command: spec.command, args: spec.args }
      : { name: spec.name, transport: spec.type, url: bareUrl(spec.url) };
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
