import { spawn } from 'node:child_process';
import { stdioLink } from '../../../bus/index.ts';
import type { HostedChild, HostedSpawn } from '../lib/supervisor.ts';
import { ExecutableBuildCheck } from './build.ts';

/** One cached fingerprint of the running daemon, before an installed pathname can be replaced. */
const daemonBuild = new ExecutableBuildCheck({
  executable: process.platform === 'linux' ? '/proc/self/exe' : process.execPath,
  source: !Bun.main.startsWith('/$bunfs/'),
});

/**
 * Starts a hosted process with stdin/stdout as the bus, dropping stderr without reading its words (rule 5).
 * Every pipe has an error handler before the child starts; a late flush error remains handled after teardown.
 * A program that cannot start rejects, which the supervisor counts as a crash.
 */
export function nodeHostedSpawn(startProcess: typeof spawn = spawn): HostedSpawn {
  return {
    verify: plan => daemonBuild.verify(plan),
    start: plan =>
      new Promise<HostedChild>((resolve, reject) => {
        const [program, ...args] = plan.argv;
        const child = startProcess(program as string, args, { env: { ...plan.env }, stdio: ['pipe', 'pipe', 'pipe'] });
        const link = stdioLink(child.stdout, child.stdin);
        child.stderr.on('error', () => link.close());
        child.stderr.resume();
        const exited = new Promise<number | string>(done => {
          child.once('exit', (code, signal) => done(code ?? signal ?? 'unknown'));
        });
        child.on('error', error => {
          link.close();
          reject(error);
        });
        child.once('spawn', () =>
          resolve({
            link,
            exited,
            kill: () => {
              child.kill('SIGKILL');
            },
          }),
        );
      }),
  };
}
