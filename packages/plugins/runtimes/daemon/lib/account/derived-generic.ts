/**
 * A ready row BY ITSELF for the agents outside the account model (Kiro, Antigravity, OpenCode and any later one): every ready login
 * that has no runtime of its own and that one of those agents can spend yields one, derived at read time and never written, as it
 * is for Claude Code and Codex (`derived-runtimes.ts`, E0 of the several-accounts plan).
 *
 * What it does NOT do, so nothing of today is read differently:
 *  - a login that Claude Code or Codex takes is left to `deriveRuntimes` (its row, its order, its installed check are unchanged);
 *  - a login that any explicit runtime already names gets nothing (the person's own file wins, and no existing row moves);
 *  - a login the person removed the runtime of stays without one (`withoutRuntime`);
 *  - a machine sign-in (the program's own, no login record) derives nothing: there is no login to hang a row on.
 *
 * The agent is the first the login is OFFERED for (`offeredFor ?? harnesses`, Logins' rule) that is registered with runtime support
 * and installed here. The row has no profile of its own (a plain one: these agents take only model sets) and no pin: its model is the
 * agent's own default, read when it is shown or started.
 *
 * Pure: no filesystem, no clock.
 */
import type { LoginView } from '@ferretry/plugin-logins/contract';
import type { RuntimeFile } from '../../../contract/index.ts';
import { supportedKindOfKey } from '../harness-kind.ts';
import { derivedRuntimeName, usable } from './derived-runtimes.ts';
import { isRuntimeName } from './schema.ts';

/** One registered agent outside the account model, as far as a derived row needs to know it. */
export interface GenericAgent {
  readonly key: string;
  /** Whether its program is installed here. */
  readonly installed: boolean;
  /** Whether its only sign-in is the computer's own (no login record, so nothing is derived for it). */
  readonly machine: boolean;
}

/** The profile name a derived row of another agent carries: it names no profile file, so nothing reads one. */
export const derivedGenericProfile = (key: string): string => `plain-${key}`;

export function deriveGenericRuntimes(from: {
  readonly logins: readonly LoginView[];
  readonly agents: readonly GenericAgent[];
  /** The runtimes the person's files hold, by name. */
  readonly explicit: ReadonlyMap<string, RuntimeFile>;
  readonly withoutRuntime: readonly string[];
}): ReadonlyMap<string, RuntimeFile> {
  const out = new Map<string, RuntimeFile>();
  const spendable = new Map(from.agents.filter(agent => !agent.machine && agent.installed).map(a => [a.key, a]));
  if (spendable.size === 0) return out;
  const named = new Set([...from.explicit.values()].map(file => file.login as string));
  const removed = new Set(from.withoutRuntime);
  const loginIds = new Set(from.logins.map(login => login.id as string));
  for (const login of from.logins) {
    const id = login.id as string;
    if (!usable(login) || removed.has(id) || named.has(id)) continue;
    // Claude Code and Codex logins are `deriveRuntimes`'s: unchanged, whether or not their program is installed.
    if (login.harnesses.some(key => supportedKindOfKey(key) !== undefined)) continue;
    const key = (login.offeredFor ?? login.harnesses).find(candidate => spendable.has(candidate));
    if (key === undefined || !isRuntimeName(id)) continue;
    const name = derivedRuntimeName(
      id,
      candidate => from.explicit.has(candidate) || out.has(candidate) || (candidate !== id && loginIds.has(candidate)),
    );
    if (name === undefined) continue;
    out.set(name, { harness: key, login: id, profile: derivedGenericProfile(key) } as RuntimeFile);
  }
  return out;
}
