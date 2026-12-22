/**
 * "What agents may control" (Settings › Agents) THROUGH THE FILE THAT HOLDS IT, `limits.yaml`
 * (`contract/agent-control-file.ts` says why and owns the reading and the edit): like Agent permissions and Keep in
 * sync, the page reads and writes the owner's file, so Save is never a `machine.settings` change Runtimes would refuse.
 * The routes are the kernel's (`GET`/`PUT /v1/config/file`); the etag travels in the body and the daemon refuses a file
 * that moved. A widening comes back `pending` (held for the owner), never silently applied.
 */

import {
  type AgentControl,
  agentControlOf,
  LIMITS_FILE,
  sameAgentControl,
  withAgentControl,
} from '../../contract/index.ts';
import type { RuntimesClient } from './client.ts';
import { readConfigFile, writeConfigFile } from './config-files.ts';

/** What `limits.yaml` says now; `null` when it cannot be read. */
export async function readAgentControl(client: RuntimesClient): Promise<AgentControl | null> {
  return agentControlOf((await readConfigFile(client, LIMITS_FILE)).text);
}

export type AgentControlSave = 'applied' | 'broken' | 'held';

/** Sets the switches against the etag the file was read at. */
export async function saveAgentControl(client: RuntimesClient, next: AgentControl): Promise<AgentControlSave> {
  const file = await readConfigFile(client, LIMITS_FILE);
  const edited = withAgentControl(file.text, next);
  if (edited === null) return 'broken';
  // The disk already says it: in effect only when nothing waits (a pending file's disk text is the waiting one).
  if (sameAgentControl(agentControlOf(file.text), next)) return file.state === 'pending' ? 'held' : 'applied';
  const written = await writeConfigFile(client, LIMITS_FILE, edited, file.etag);
  return written.outcome === 'pending' ? 'held' : 'applied';
}
