/**
 * "What agents may control" (Settings › Agents) saved ONE SWITCH AT A TIME, through Ferrets' own route
 * (`PATCH /v1/ferrets/agent-control`, `contract/agent-control-file.ts`). The page starts from the switches IN EFFECT
 * (`GET /v1/runtimes/machine`), never from the text on disk, and sends only the switches the person changed: a change
 * that waits in `limits.yaml` (a ferret's `files: true`) is neither put into effect nor discarded by it, and a switch
 * that waits as ON is replaced by the person's newer word (the answer says so). A widening comes back `held`, never
 * silently applied. The disk text is read only to SAY that something waits (`readAgentControl`).
 */

import {
  AGENT_CONTROL_ROUTE,
  type AgentControl,
  AgentControlSaveAnswerSchema,
  agentControlOf,
  LIMITS_FILE,
} from '../../contract/index.ts';
import type { RuntimesClient } from './client.ts';
import { readConfigFile } from './config-files.ts';

/** What the file on disk says, and whether a change of it waits for the owner (its text is then the waiting one). */
export async function readAgentControl(
  client: RuntimesClient,
): Promise<{ readonly onDisk: AgentControl | null; readonly waiting: boolean }> {
  const file = await readConfigFile(client, LIMITS_FILE);
  return { onDisk: agentControlOf(file.text), waiting: file.state === 'pending' };
}

export interface AgentControlSaved {
  /** `held`: a switch the person turned ON waits for the owner; the others (turned off) are in effect. */
  readonly held: boolean;
  /** Every switch IN EFFECT afterwards. */
  readonly agentControl: AgentControl;
  /** What still waits in `limits.yaml` (sentences, no values). */
  readonly waiting: readonly string[];
  /** What this save took out of a waiting change because it named the same switch. */
  readonly replaced: readonly string[];
  /** `limits.yaml` has a problem: nothing newer than its last good version is in effect. */
  readonly problem: boolean;
}

const KINDS: readonly (keyof AgentControl)[] = ['terminals', 'browsers', 'files', 'ferretrySettings', 'pageScripts'];

/**
 * Sends the switches `next` changes against `inEffect`, one call each (a save is judged as a whole, so a switch turned off
 * is never held because a switch turned on beside it is): turning OFF first, then ON.
 */
export async function saveAgentControl(
  client: RuntimesClient,
  inEffect: AgentControl,
  next: AgentControl,
): Promise<AgentControlSaved> {
  const changed = KINDS.filter(kind => next[kind] !== inEffect[kind]);
  const ordered = [...changed.filter(kind => !next[kind]), ...changed.filter(kind => next[kind])];
  let held = false;
  let agentControl = inEffect;
  let waiting: readonly string[] = [];
  const replaced = new Set<string>();
  let problem = false;
  for (const kind of ordered) {
    const answer = AgentControlSaveAnswerSchema.parse(
      await client.call(AGENT_CONTROL_ROUTE, { body: { [kind]: next[kind] } }),
    );
    held = held || answer.outcome === 'pending';
    agentControl = answer.agentControl;
    waiting = answer.waiting;
    for (const sentence of answer.replaced) replaced.add(sentence);
    problem = answer.problem;
  }
  return { held, agentControl, waiting, replaced: [...replaced], problem };
}
