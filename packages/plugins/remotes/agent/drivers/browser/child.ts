import { spawn } from 'node:child_process';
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

export function startBrowserProgram(
  command: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): DriverChild {
  const [program = '', ...args] = command;
  const environment = Object.fromEntries(
    BROWSER_ENVIRONMENT.flatMap(name => (env[name] === undefined ? [] : [[name, env[name]]])),
  );
  const child = spawn(program, args, { env: environment, stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdout.setEncoding('utf8');
  child.stdin.on('error', () => undefined);
  const exited = new Promise<number | null>(resolve => child.once('close', code => resolve(code)));
  child.once('error', () => undefined);
  return {
    output: child.stdout as unknown as AsyncIterable<string>,
    write: (text: string) => void child.stdin.write(text),
    exited,
    kill: (signal: 'SIGTERM' | 'SIGKILL') => void child.kill(signal),
  };
}
