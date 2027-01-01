import { resolve, dirname } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * THE INTEGRATION FILES WHERE A WORKER COMPUTER IS WHOLE, with nothing stood in: the real daemon, the real `fy` and the worker's own program. The
 * worker must be enrolled before it starts, so their one support file writes its key file and the owner's key with the worker's own writers, and
 * signs with the same passkey in software as Remotes' tests. Only these files, and only these four of Remotes.
 */
export const WORKER_REAL_FILES = [
  'packages/cli/tests/integration/support/worker-computer.ts',
  'packages/cli/tests/integration/worker-commands-real-daemon.test.ts',
  'packages/cli/tests/integration/worker-terminals-real-daemon.test.ts',
] as const;
const SEAMS = [
  'agent/key-file.ts',
  'agent/commands/owner.ts',
  'tests/support/owner-passkey.ts',
  'tests/support/real-command-worker.ts',
] as const;

export const workerCommandsRealExemption = (edge: ImportEdge): boolean =>
  WORKER_REAL_FILES.some(file => edge.from.endsWith(file)) &&
  edge.toPkg?.name === '@ferretry/plugin-remotes' &&
  SEAMS.some(seam => resolve(dirname(edge.from), edge.specifier).endsWith(`/plugins/remotes/${seam}`));
