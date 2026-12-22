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
import { readConfigFile, reasonOf } from './config-files.ts';

/** What the file on disk says, and whether a change of it waits for the owner (its text is then the waiting one). */
export async function readAgentControl(client: RuntimesClient): Promise<{
  readonly onDisk: AgentControl | null;
  readonly waiting: boolean;
  readonly invalid: boolean;
  /** The etag of the text on disk: what a save's answer is compared with to know the file still says what it said. */
  readonly etag: string;
}> {
  const file = await readConfigFile(client, LIMITS_FILE);
  return {
    onDisk: agentControlOf(file.text),
    waiting: file.state === 'pending',
    invalid: file.state === 'invalid',
    etag: file.etag,
  };
}

export interface AgentControlSaved {
  /** `held`: a switch the person turned ON waits for the owner; the others (turned off) are in effect. */
  readonly held: boolean;
  /** Every switch IN EFFECT afterwards: from the last answer, or what it was when no call got through. */
  readonly agentControl: AgentControl;
  /** What still waits in `limits.yaml` (sentences, no values). */
  readonly waiting: readonly string[];
  /** What this save took out of a waiting change because it named the same switch. */
  readonly replaced: readonly string[];
  /** `limits.yaml` has a problem: nothing newer than its last good version is in effect. */
  readonly problem: boolean;
  /** The etag of the file after the last answered call, `null` when no call got an answer. */
  readonly etag: string | null;
  /** A call that failed (a `409`, a refusal, no network): the switch it was for and the reason. The calls before it are in effect. */
  readonly failure: { readonly switch: keyof AgentControl; readonly reason: string } | null;
  /** The switches that were NOT saved: the one that failed and every one after it. */
  readonly notSaved: readonly (keyof AgentControl)[];
}

const KINDS: readonly (keyof AgentControl)[] = ['terminals', 'browsers', 'files', 'ferretrySettings', 'pageScripts'];

/**
 * Sends the switches `next` changes against `inEffect`, one call each (a save is judged as a whole, so a switch turned off
 * is never held because a switch turned on beside it is): turning OFF first, then ON. `also` names switches to send even
 * when `next` agrees with what is in effect: a waiting ON is only dropped by saying OFF again ("Keep it off").
 * If a call fails the ones before it are already in effect: the answer says what IS in effect and which switches were not saved.
 */
export async function saveAgentControl(
  client: RuntimesClient,
  inEffect: AgentControl,
  next: AgentControl,
  also: readonly (keyof AgentControl)[] = [],
): Promise<AgentControlSaved> {
  const changed = KINDS.filter(kind => next[kind] !== inEffect[kind] || also.includes(kind));
  const ordered = [...changed.filter(kind => !next[kind]), ...changed.filter(kind => next[kind])];
  let held = false;
  let agentControl = inEffect;
  let waiting: readonly string[] = [];
  let problem = false;
  let etag: string | null = null;
  let failure: AgentControlSaved['failure'] = null;
  const replaced = new Set<string>();
  const notSaved: (keyof AgentControl)[] = [];
  for (const [index, kind] of ordered.entries()) {
    try {
      const answer = AgentControlSaveAnswerSchema.parse(
        await client.call(AGENT_CONTROL_ROUTE, { body: { [kind]: next[kind] } }),
      );
      held = held || answer.outcome === 'pending';
      agentControl = answer.agentControl;
      waiting = answer.waiting;
      problem = answer.problem;
      etag = answer.etag;
      for (const sentence of answer.replaced) replaced.add(sentence);
    } catch (error) {
      failure = { switch: kind, reason: reasonOf(error) };
      notSaved.push(...ordered.slice(index));
      break;
    }
  }
  return { held, agentControl, waiting, replaced: [...replaced], problem, etag, failure, notSaved };
}
