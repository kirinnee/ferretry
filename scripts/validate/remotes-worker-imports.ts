/**
 * The worker program (`fyw`, `packages/plugins/remotes/agent/`) is a standalone process on another machine, not a plugin half, and
 * it must run the SAME pairing client the browser runs and read the SAME relay advertisement: a copy of either would be a second
 * reading of one protocol. It checks the owner's passkey with Access's own check, for the same reason. So it may import exactly four leaf entries, each its owner's published seam for it, and nothing else of
 * another package. Its integration proof drives the real rendezvous and Access's real pairing service, through exactly the
 * private fixtures named below (the same pattern as `move-relay-imports.ts`); no product half gains an edge.
 */
import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

const PROGRAM_SEAMS: ReadonlySet<string> = new Set([
  '@ferretry/app/pair-client',
  '@ferretry/plugin-access/passkey-check',
  '@ferretry/kernel/worker',
  '@ferretry/plugin-connections/discovery',
]);

const FIXTURES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  '@ferretry/plugin-connections': { 'tests/support/worker-machine.ts': ['tests/support/rendezvous-bridge.ts'] },
  '@ferretry/plugin-access': {
    'tests/support/worker-machine.ts': [
      'daemon/adapters/pairing/state-pairing-repository.ts',
      'daemon/lib/pairing/index.ts',
      'daemon/lib/wire.ts',
    ],
  },
};

/**
 * The phone screen's proof runs the REAL Remotes link under the Devices plugin (a fake worker over the real W3 socket), so that one
 * test file may load Remotes' daemon half. The worker-phones proof runs the real worker's phones lane (`phones-worker`, the one export
 * that composes it) on that same real link, so that one support file (used by the worker-phones tests) may load it too. No product half gains an edge: Devices reaches Remotes
 * only through its contract.
 */
const DEVICES_PROOFS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['tests/integration/phone-link.test.ts', new Set(['@ferretry/plugin-remotes/daemon'])],
  [
    'tests/support/worker-lane.ts',
    new Set(['@ferretry/plugin-remotes/daemon', '@ferretry/plugin-remotes/phones-worker']),
  ],
]);

/**
 * Commands on a worker: the page makes the passkey the worker checks and reads its public half with the SAME check the worker uses (Access's
 * `passkey-check`), and one proof runs a real browser's answer against the worker's own code (`commands-worker`). Exactly these files.
 */
const WORKER_ACCESS: ReadonlyMap<string, string> = new Map([
  ['app/lib/make-passkey.ts', '@ferretry/plugin-access/passkey-check'],
  ['app/lib/sign-yes.ts', '@ferretry/plugin-access/passkey-check'],
  ['tests/integration/app/yes-in-chrome.test.ts', '@ferretry/plugin-remotes/commands-worker'],
]);

export function isRemotesWorkerImport(edge: ImportEdge): boolean {
  if (edge.fromPkg.name === '@ferretry/plugin-worker-access')
    return WORKER_ACCESS.get(edge.from.slice(edge.fromPkg.dir.length + 1)) === edge.specifier;
  if (edge.fromPkg.name === '@ferretry/plugin-devices')
    return (
      edge.fromArea === 'tests' &&
      edge.toPkg?.name === '@ferretry/plugin-remotes' &&
      DEVICES_PROOFS.get(edge.from.slice(edge.fromPkg.dir.length + 1))?.has(edge.specifier) === true
    );
  if (edge.fromPkg.name !== '@ferretry/plugin-remotes') return false;
  const from = edge.from.slice(edge.fromPkg.dir.length + 1);
  if (from.startsWith('agent/')) return PROGRAM_SEAMS.has(edge.specifier);
  const target = edge.toPkg;
  if (edge.fromArea !== 'tests' || target === undefined) return false;
  return (
    FIXTURES[target.name]?.[from]?.some(
      file => resolve(dirname(edge.from), edge.specifier) === resolve(target.dir, file),
    ) === true
  );
}
