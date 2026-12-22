import type { WorkersPort } from '../../../contract/index.ts';

/**
 * A host with no worker threads: a start is refused, as a machine that cannot start one would refuse it. A boot or a stop
 * that is not about a worker then never pays for a real thread (about 100 ms each); the kernel's receipt store, which tries
 * to open one at boot, says so in the log and every `via: 'kernel'` route stays refused, which these worlds never call.
 */
export const noWorkers: WorkersPort = {
  start: () => {
    throw new Error('this test host starts no worker threads');
  },
};
