import { type ChildProcessByStdio, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { DriverChild } from './driver.ts';

/** What the browser program is given of this machine's environment: what Chrome and its profile need, and nothing else. */
const BROWSER_ENVIRONMENT = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'XDG_RUNTIME_DIR',
  'XDG_STATE_HOME',
  'DBUS_SESSION_BUS_ADDRESS',
  'FONTCONFIG_FILE',
  'FY_CHROME_BIN',
  'FYW_STATE',
] as const;

/** The descriptor the host reports on. The host reads its number from `FYW_GROUPS_FD`; both programs spell it. */
const GROUPS_FD = 3;
const SWEEP_POLL_MS = 50;

const present = (group: number): boolean => {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Ends every process group the host left behind and waits until none is left. A group id is only ever signalled while it still
 * has a member (its id cannot be reused until then), and it is forgotten the moment it has none.
 */
async function sweep(groups: Set<number>): Promise<void> {
  while (groups.size > 0) {
    for (const group of groups) {
      if (!present(group)) groups.delete(group);
      else
        try {
          process.kill(-group, 'SIGKILL');
        } catch {
          // Gone between the check and the signal.
        }
    }
    if (groups.size > 0) await new Promise(resolve => setTimeout(resolve, SWEEP_POLL_MS));
  }
}

/** What the host says on the pipe of the process groups it starts (`+12`) and of those that are gone (`-12`). */
export function groupReports(
  reports: NodeJS.ReadableStream | null | undefined,
  tell: (group: number, began: boolean) => void,
): void {
  let partial = '';
  reports?.setEncoding('utf8');
  reports?.on('data', (text: string) => {
    partial += text;
    for (let end = partial.indexOf('\n'); end >= 0; end = partial.indexOf('\n')) {
      const line = partial.slice(0, end);
      partial = partial.slice(end + 1);
      const group = Number(line.slice(1));
      // Never this process, never "every process" (-1) or "this group" (0): only a real id the host named.
      if (!Number.isSafeInteger(group) || group <= 1 || group === process.pid) continue;
      if (line.startsWith('+')) tell(group, true);
      else if (line.startsWith('-')) tell(group, false);
    }
  });
  reports?.on('error', () => undefined);
}

/**
 * Starts the browser program. `exited` settles when the program AND every process group it reported (Chrome's, which it starts
 * apart from itself) have ended: a program killed while Chrome still ran is not "gone" until its Chrome is.
 */
export function startBrowserProgram(
  command: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): DriverChild {
  const [program = '', ...args] = command;
  const groupsKnown = process.platform !== 'win32';
  const environment = Object.fromEntries([
    ...BROWSER_ENVIRONMENT.flatMap(name => (env[name] === undefined ? [] : [[name, env[name]]])),
    ...(groupsKnown ? [['FYW_GROUPS_FD', String(GROUPS_FD)]] : []),
  ]);
  // The fourth pipe carries the host's reports of the process groups it starts; without a group id to signal it stays unused.
  const child = spawn(program, args, {
    env: environment,
    stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
  }) as ChildProcessByStdio<Writable, Readable, null>;
  child.stdout.setEncoding('utf8');
  child.stdin.on('error', () => undefined);
  const groups = new Set<number>();
  groupReports(child.stdio[GROUPS_FD] as NodeJS.ReadableStream | null | undefined, (group, began) => {
    if (began) groups.add(group);
    else groups.delete(group);
  });
  const exited = new Promise<number | null>(resolve =>
    child.once('close', code => void sweep(groups).then(() => resolve(code))),
  );
  child.once('error', () => undefined);
  return {
    output: child.stdout as unknown as AsyncIterable<string>,
    write: (text: string) => void child.stdin.write(text),
    exited,
    kill: (signal: 'SIGTERM' | 'SIGKILL') => void child.kill(signal),
  };
}
