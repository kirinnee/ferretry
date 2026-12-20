/**
 * What names one project key's agent: its socket (`<key>.sock`) and public key file (`<key>.pub`).
 *
 * A project id is a UUID, too long to put in a unix socket path on macOS (104 bytes: the folder is already about 50), so the
 * name is a short, stable digest of the (project, account) pair: `pk-` and 16 hex characters. Stable across runs (a ferret
 * that outlives a daemon restart keeps its `SSH_AUTH_SOCK`), one per pair, and plain letters, digits and `-`, so it is safe
 * as a file name and matches what the boot sweep recognises as this plugin's own agent.
 */
import { createHash } from 'node:crypto';

export type AgentKey = string;

/** The name of one project key's agent and public file: `pk-` and 16 lowercase hex characters (19 bytes). */
export function agentKey(projectId: string, accountId: string): AgentKey {
  const digest = createHash('sha256').update(`${projectId}\n${accountId}`).digest('hex');
  return `pk-${digest.slice(0, 16)}`;
}
