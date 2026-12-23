import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * The queue-restart process fixture must discard the REAL LaunchGate's snapshot, then launch through that required
 * source. A fake would not reproduce the missing-snapshot refusal. It also uses Packs' real adapter and decision to
 * prove a re-decided queued child never counts itself twice. Only these three edges from this one fixture are allowed.
 */
export function queuedLaunchExemption(edge: ImportEdge): boolean {
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/core-ferrets' ||
    edge.from !== resolve(edge.fromPkg.dir, 'tests/fixtures/queued-launch-process.ts') ||
    edge.toArea !== 'daemon'
  )
    return false;
  return [
    ['@ferretry/plugin-runtimes', 'daemon/lib/launch-gate.ts'],
    ['@ferretry/plugin-packs', 'daemon/adapters/ferrets.ts'],
    ['@ferretry/plugin-packs', 'daemon/lib/hooks.ts'],
  ].some(
    ([name, file]) =>
      edge.toPkg?.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg.dir, file!),
  );
}
