import { spawn } from 'node:child_process';
import { stdioLink } from '../../../bus/index.ts';
import type { HostedChild, HostedSpawn } from '../lib/supervisor.ts';

/**
 * Starts a hosted process the plain way: its stdin and stdout are the bus, its stderr is dropped (the host never
 * reads a process's own words: docs/process-bus.md rule 5), and its environment is exactly the plan's. A start that
 * fails (no such program) rejects, which the supervisor counts as a crash.
 */
export function nodeHostedSpawn(): HostedSpawn {
  return {
    start: plan =>
      new Promise<HostedChild>((resolve, reject) => {
        const [program, ...args] = plan.argv;
        const child = spawn(program as string, args, { env: { ...plan.env }, stdio: ['pipe', 'pipe', 'ignore'] });
        const exited = new Promise<number | string>(done => {
          child.once('exit', (code, signal) => done(code ?? signal ?? 'unknown'));
        });
        child.once('error', reject);
        child.once('spawn', () =>
          resolve({
            link: stdioLink(child.stdout, child.stdin),
            exited,
            kill: () => {
              child.kill('SIGKILL');
            },
          }),
        );
      }),
  };
}
