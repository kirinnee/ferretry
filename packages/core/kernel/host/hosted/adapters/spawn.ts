import { END_ORDER } from '@ferretry/std';
import { spawn } from 'node:child_process';
import { childEndsBefore } from '../../adapters/end-order.ts';
import { stdioLink } from '../../../bus/index.ts';
import type { HostedChild, HostedSpawn } from '../lib/supervisor.ts';
import { ExecutableBuildCheck } from './build.ts';

let cachedBuild: ExecutableBuildCheck | undefined;

/**
 * One fingerprint of the running daemon, taken the first time a hosted spawn is built (never at module load, so a
 * process that merely imports this file does not read its own executable), then shared by every later spawn.
 */
function daemonBuild(): ExecutableBuildCheck {
  cachedBuild ??= new ExecutableBuildCheck({
    executable: process.platform === 'linux' ? '/proc/self/exe' : process.execPath,
    source: !Bun.main.startsWith('/$bunfs/'),
  });
  return cachedBuild;
}

/**
 * Starts a hosted process with stdin/stdout as the bus, dropping stderr without reading its words (rule 5).
 * The process's own `error` listener is attached before anything else can throw, so a failed start (no file
 * descriptors left, no such program) is a rejection and never an uncaught event. Every pipe has an error handler
 * before the child starts; a late flush error remains handled after teardown.
 * A program that cannot start rejects, which the supervisor counts as a crash.
 */
export function nodeHostedSpawn(startProcess: typeof spawn = spawn): HostedSpawn {
  const build = daemonBuild();
  return {
    verify: plan => build.verify(plan),
    start: plan =>
      new Promise<HostedChild>((resolve, reject) => {
        const [program, ...args] = plan.argv;
        const child = startProcess(program as string, args, {
          env: { ...plan.env },
          stdio: ['pipe', 'pipe', 'ignore'],
        });
        let link: ReturnType<typeof stdioLink> | undefined;
        child.on('error', error => {
          link?.close();
          reject(error);
        });
        const { stdout, stdin } = child;
        if (!stdout || !stdin) {
          // Out of descriptors: the runtime hands back no pipes, and the real cause arrives as the `error` above.
          child.kill('SIGKILL');
          reject(new Error('the hosted process could not open its pipes'));
          return;
        }
        const bus = stdioLink(stdout, stdin);
        link = bus;
        const exited = new Promise<number | string>(done => {
          child.once('exit', (code, signal) => done(code ?? signal ?? 'unknown'));
        });
        child.once('spawn', () => {
          // The scope wrapper execs in place, so this is the helper's own number: ended before the daemon, after the ferrets.
          if (child.pid !== undefined) childEndsBefore(child.pid, END_ORDER.helper);
          resolve({
            link: bus,
            exited,
            kill: () => {
              child.kill('SIGKILL');
            },
          });
        });
      }),
  };
}
