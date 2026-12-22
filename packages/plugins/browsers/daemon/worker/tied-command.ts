import type { SpawnPort } from '@ferretry/kernel/contract';

/**
 * `spawn` with every long-lived child it starts tied to this daemon: each `start` asks the kernel for `tied: true`.
 *
 * The kernel owns the rest (`@ferretry/kernel` `host/tied-start.ts`): it checks the program asked for against this
 * manifest's own `permissions.spawn`, starts it as it would untied, runs a watcher of its own beside it, and names the daemon as the owner. This
 * plugin holds no shell grant and writes no shell. What `run` runs to completion is bounded by the kernel already and is
 * passed through.
 *
 * Why Chrome, the private display, the VNC and the worker are tied: none notices that the daemon which started it is
 * gone, so a daemon killed with SIGKILL left them adopted by the user manager and running until somebody found them.
 */
export const tiedSpawn = (spawn: Pick<SpawnPort, 'start' | 'run'>): Pick<SpawnPort, 'start' | 'run'> => ({
  run: async (program, args, options) => await spawn.run(program, args, options),
  start: (program, args, options) => spawn.start(program, args, { ...options, tied: true }),
});
