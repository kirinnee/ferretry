/**
 * A ready row BY ITSELF for the agents outside the account model (Kiro, OpenCode and any later one): every ready login that has no
 * runtime of its own and that one of those agents can spend yields one, derived at read time, as it is for Claude Code and Codex
 * (`derived-runtimes.ts`, E0 of the several-accounts plan). It is written only when a person edits it or adds a runtime beside it
 * (the same change writes it, as for Claude Code and Codex: both stay).
 *
 * The agent is the first the login is OFFERED for (`offeredFor ?? harnesses`, Logins' rule) that is installed here, Claude Code and
 * Codex first: a login one of those two can run, and that is installed, is `deriveRuntimes`'s and gets nothing here. So a GLM key on a
 * computer with only OpenCode gets one row under OpenCode. A row that exists STANDS: once made, its login stays on that agent (the
 * caller keeps `stands`), so installing Claude Code later does not move it.
 *
 * Not derived: a login any file of the person's names, a login the person removed the runtime of (`withoutRuntime`), a login that
 * needs a sign-in, and a machine sign-in (no login record to hang a row on).
 *
 * Pure: no filesystem, no clock.
 */
import { type LoginView, planWarning } from '@ferretry/plugin-logins/contract';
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

/** The profile name a derived row of another agent carries until it is written: a plain one (these agents take only model sets). */
export const derivedGenericProfile = (key: string): string => `plain-${key}`;

export interface DerivedGeneric {
  /** The rows, by name. */
  readonly rows: ReadonlyMap<string, RuntimeFile>;
  /** The agent each derived row's login stands on, by login id: what the caller keeps so a later install does not move a row. */
  readonly stood: ReadonlyMap<string, string>;
}

export function deriveGenericRuntimes(from: {
  readonly logins: readonly LoginView[];
  readonly agents: readonly GenericAgent[];
  /** The runtimes the person's files hold, by name. */
  readonly explicit: ReadonlyMap<string, RuntimeFile>;
  readonly withoutRuntime: readonly string[];
  /** The plugin keys of Claude Code and Codex that are installed here; `undefined` when that is not known (then they count as installed). */
  readonly installedKinds?: readonly string[] | undefined;
  /** The agent a login's row stood on at an earlier look, by login id. */
  readonly stands?: ReadonlyMap<string, string> | undefined;
}): DerivedGeneric {
  const rows = new Map<string, RuntimeFile>();
  const stood = new Map<string, string>();
  const spendable = new Map(from.agents.filter(agent => !agent.machine).map(agent => [agent.key, agent]));
  if (spendable.size === 0) return { rows, stood };
  // The agents a login's explicit runtimes are on: a STANDING row is taken away only by a file of its own agent (a Claude Code or Codex
  // runtime added on the same login is only what the person added), while a login with no row yet is covered by any file naming it.
  const namedOn = new Map<string, Set<string | undefined>>();
  for (const file of from.explicit.values())
    namedOn.set(file.login as string, (namedOn.get(file.login as string) ?? new Set()).add(file.harness));
  const removed = new Set(from.withoutRuntime);
  const loginIds = new Set(from.logins.map(login => login.id as string));
  for (const login of from.logins) {
    const id = login.id as string;
    if (!usable(login) || removed.has(id) || !isRuntimeName(id)) continue;
    const offered = login.offeredFor ?? login.harnesses;
    const standing = from.stands?.get(id);
    const on = namedOn.get(id);
    if (on !== undefined && (standing === undefined || on.has(standing))) continue;
    // A maker's coding plan (GLM, Qwen) gets no row BY ITSELF on an agent its plan does not list (Copilot, Ferretry Free, Strict): nobody
    // picked it and nobody read the warning. The plan's own lists are Logins' (`plan-rules.ts`); Add still offers it, with the warning.
    const allowed = (candidate: string): boolean => planWarning(login, candidate) === undefined;
    let key: string | undefined;
    if (
      standing !== undefined &&
      spendable.has(standing) &&
      allowed(standing) &&
      login.harnesses.some(candidate => candidate === standing)
    )
      key = standing;
    else {
      // Claude Code and Codex first: one that is installed takes the login, and it is `deriveRuntimes`'s.
      const ofClaudeOrCodex = offered.filter(candidate => supportedKindOfKey(candidate) !== undefined);
      if (
        ofClaudeOrCodex.some(candidate => from.installedKinds === undefined || from.installedKinds.includes(candidate))
      )
        continue;
      key = offered.find(candidate => spendable.get(candidate)?.installed === true && allowed(candidate));
    }
    if (key === undefined) continue;
    const name = derivedRuntimeName(
      id,
      candidate => from.explicit.has(candidate) || rows.has(candidate) || (candidate !== id && loginIds.has(candidate)),
    );
    if (name === undefined) continue;
    rows.set(name, { harness: key, login: id, profile: derivedGenericProfile(key) } as RuntimeFile);
    stood.set(id, key);
  }
  return { rows, stood };
}
