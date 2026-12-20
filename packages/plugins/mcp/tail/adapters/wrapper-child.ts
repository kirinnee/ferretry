import { spawn } from 'node:child_process';
import { type McpWrapperEvent, McpWrapperEventSchema } from '../../contract/index.ts';
import { wrapperCommand } from '../../daemon/adapters/wrapper-process.ts';
import type { HostedWrapper, WrapperSpawner } from '../lib/wrapper-host.ts';

/**
 * The names a wrapper child inherits from the Tail host, by name: what any program needs to find itself and its certificates, and
 * nothing the host was launched with besides (never a credential). The same short list a sealed child of the daemon gets.
 */
const CHILD_ENVIRONMENT_NAMES: readonly string[] = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR'];

function childEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of CHILD_ENVIRONMENT_NAMES) {
    const value = source[name];
    if (typeof value === 'string') picked[name] = value;
  }
  return picked;
}

/** Reads a byte stream as lines, whole, until it ends. */
async function eachLine(stream: AsyncIterable<Buffer | string>, onLine: (line: string) => void): Promise<void> {
  let pending = '';
  for await (const chunk of stream) {
    pending += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let end = pending.indexOf('\n');
    while (end >= 0) {
      onLine(pending.slice(0, end));
      pending = pending.slice(end + 1);
      end = pending.indexOf('\n');
    }
  }
}

/**
 * Starts the MCP wrapper as a CHILD OF THE TAIL HOST: the same program the daemon used to start itself (`fyd --plugin-child
 * mcp-wrapper`), with a short environment and nothing in its arguments (the server, the address and the token all arrive on its
 * stdin). This is the one raw spawn of the host's MCP service: the host is its own process, outside any kernel, and a wrapper
 * must be a child of the host so it ends with it. The host's stdin pipe is how the wrapper learns the host is gone: it leaves
 * when stdin closes, even when the host was killed hard.
 */
export function childWrapperSpawner(
  execPath: string = process.execPath,
  env: Readonly<Record<string, string | undefined>> = process.env,
): WrapperSpawner {
  return {
    start: (onEvent: (event: McpWrapperEvent) => void): HostedWrapper => {
      const command = wrapperCommand(execPath);
      const child = spawn(command.program, [...command.args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: childEnvironment(env),
      });
      const exited = new Promise<number | null>(resolve => {
        // A child that cannot start (the program is not there) is gone, not a thrown error across the bus.
        child.once('error', () => resolve(null));
        child.once('close', code => resolve(code));
      });
      void eachLine(child.stdout, line => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return;
        }
        const event = McpWrapperEventSchema.safeParse(parsed);
        if (event.success) onEvent(event.data);
      }).catch(() => undefined);
      // The wrapper writes nothing to stderr worth keeping and nothing that is a secret; it is read so the pipe never fills.
      void eachLine(child.stderr, () => undefined).catch(() => undefined);
      // A pipe that closes under a write is the wrapper being gone; its exit is what the host acts on.
      child.stdin.on('error', () => undefined);
      return {
        write: line => child.stdin.write(line),
        drained: () =>
          new Promise<void>(resolve => {
            child.stdin.once('drain', resolve);
            child.once('close', () => resolve());
          }),
        kill: () => void child.kill('SIGKILL'),
        exited,
      };
    },
  };
}
