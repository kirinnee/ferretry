import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { WorkerAccessPorts } from '../lib/ports.ts';

/** An end somebody decided. Every other one (a crash, a login that ended, a restart) is one a ferret comes back from. */
const CHOSEN: ReadonlySet<string> = new Set(['stopped', 'completed', 'clean_exit']);

export function ferretsOf(
  ferrets: Pick<FerretsApi, 'get' | 'mayTouch' | 'rosterComplete'>,
): WorkerAccessPorts['ferrets'] {
  return {
    belongs: (holder, runner) => ferrets.mayTouch(holder, runner),
    name: async ferret => (await ferrets.get(ferret).catch(() => undefined))?.name ?? 'A ferret',
    stands: async ferret => {
      const found = await ferrets.get(ferret).catch(() => null);
      if (found === null) return 'here';
      // Not in the roster is only "gone" once the roster is whole.
      if (found === undefined) return (await ferrets.rosterComplete?.().catch(() => false)) === true ? 'gone' : 'here';
      return found.state === 'stopped' && found.cause !== undefined && CHOSEN.has(found.cause.kind)
        ? 'chosen-end'
        : 'here';
    },
  };
}
