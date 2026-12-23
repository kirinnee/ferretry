/**
 * What `fy mcp serve` needs to pass a ferret's tools line to a fresh `fy mcp serve` after the machine was updated
 * (`packages/plugins/mcp/cli/lib/serve/hand-over.ts` owns the protocol; this owns the facts only the shell knows: which
 * refusals mean another build, and by what name the harness started this process).
 */
import { KERNEL_REFUSALS } from '@ferretry/kernel/contract';
import { basename } from 'node:path';
import { UnreadableInventory } from './client.ts';
import { PluginPausedError } from './guard.ts';

/**
 * Set by an outer `fy mcp serve` in the environment of the fresh one it starts, and nowhere else. The fresh one starts no
 * process of its own: when it too is refused for another build it hands the request back and ends, so no chain of
 * processes grows. Not `FY_`-prefixed: it is no setting, and the shell's clean-up of `FY_*` variables must not remove it.
 */
export const SUCCESSOR_ENV = 'FERRETRY_TOOLS_SUCCESSOR';

/**
 * What a refusal says about the daemon's build, looked for through the error and its causes (a tool answer wraps the
 * guard's own error): `updated` when this process had already seen the machine match (`machine_updated`), `other` when the
 * daemon is another build than any this process saw match. A package turned off is a choice, and a daemon away is not
 * a build: neither is one.
 */
export function buildRefusalOf(error: unknown): 'updated' | 'other' | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && typeof current === 'object' && current !== null; depth += 1) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (code === KERNEL_REFUSALS.machineUpdated.code) return 'updated';
    if (current instanceof PluginPausedError && current.otherBuild) return 'other';
    // A plugin list in a shape this fy does not know (a newer protocol, one more field) is a build it never saw match.
    if (current instanceof UnreadableInventory) return 'other';
    current = cause;
  }
  return undefined;
}

/** What the harness started this process as, without the runtime that may run its source (`bun fy.ts` is `fy` to a harness). */
export function successorCommand(argv0: string, binary: string): string {
  const runtime = ['bun', 'node'].includes(basename(argv0));
  return runtime ? binary : argv0;
}
