import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * ONE INTEGRATION FILE RUNS A COMMAND ON A WORKER WITH NOTHING STOOD IN: the real daemon, the real `fy` and the worker's own program. The worker
 * must be enrolled before it starts, so the file writes its key file and the owner's key with the worker's own writers, and signs with the same
 * passkey in software as Remotes' tests. Only this file, and only these five.
 */
const FILE = 'packages/cli/tests/integration/worker-commands-real-daemon.test.ts';
const SEAMS = new Set([
  'agent/key-file.ts',
  'agent/device-key.ts',
  'agent/commands/owner.ts',
  'tests/support/owner-passkey.ts',
  'tests/support/real-command-worker.ts',
]);

export const workerCommandsRealExemption = (edge: ImportEdge): boolean =>
  edge.from.endsWith(FILE) &&
  edge.toPkg?.name === '@ferretry/plugin-remotes' &&
  SEAMS.has(edge.specifier.replace('../../../plugins/remotes/', ''));
