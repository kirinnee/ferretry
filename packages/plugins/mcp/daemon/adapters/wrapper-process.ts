import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { fileURLToPath } from 'node:url';
import {
  type McpWrapperCommand,
  type McpWrapperEvent,
  McpWrapperEventSchema,
  MCP_WRAPPER_PROGRAM,
} from '../../contract/index.ts';
import type { WrapperLauncher, WrapperProcess } from '../lib/wrapper/lane.ts';

/** The wrapper's program: a module of this plugin, embedded by name in a compiled `fyd` (manifest `workers`). */
export const MCP_WRAPPER_URL = new URL('../worker/mcp-wrapper.ts', import.meta.url);

/** The program a wrapper child runs: the daemon's own executable, told to be the wrapper. */
export interface WrapperCommand {
  readonly program: string;
  readonly args: readonly string[];
}

/**
 * What to run for a wrapper. Compiled, the executable is `fyd` itself and its `--plugin-child` mode runs the embedded
 * program (`packages/core/kernel/host/plugin-child.ts`), the only form the manifest's `$daemon` spawn permission allows.
 * From source the runtime runs the module by path, which the spawn guard refuses: a daemon run from source parks its
 * wrappers, saying so (the same limit as the voice host).
 */
export function wrapperCommand(execPath: string, moduleUrl: string = import.meta.url): WrapperCommand {
  return moduleUrl.endsWith('.ts')
    ? { program: execPath, args: [fileURLToPath(MCP_WRAPPER_URL)] }
    : { program: execPath, args: ['--plugin-child', MCP_WRAPPER_PROGRAM] };
}

/** Reads a byte stream as lines, whole, until it ends. */
async function eachLine(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    let end = pending.indexOf('\n');
    while (end >= 0) {
      onLine(pending.slice(0, end));
      pending = pending.slice(end + 1);
      end = pending.indexOf('\n');
    }
  }
}

/**
 * Starts the wrapper as a CHILD PROCESS of the daemon through the kernel's spawn port, with no environment of its own
 * (the sealed base only) and nothing in its arguments: the server, the address and the token all arrive on its stdin,
 * which is also how it learns that the daemon is gone. Its stdout carries its {@link McpWrapperEvent}s, one per line;
 * its stderr is read and dropped (the wrapper writes nothing there that is worth keeping, and nothing that is a secret).
 */
export class SpawnWrapperLauncher implements WrapperLauncher {
  constructor(
    private readonly spawn: SpawnPort,
    private readonly command: WrapperCommand,
  ) {}

  start(onEvent: (event: McpWrapperEvent) => void): WrapperProcess {
    const child: ChildHandle = this.spawn.start(this.command.program, [...this.command.args], {
      sealed: true,
      env: {},
      ownGroup: true,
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
    void eachLine(child.stderr, () => undefined).catch(() => undefined);
    return {
      send: (command: McpWrapperCommand): void => {
        try {
          child.write(`${JSON.stringify(command)}\n`);
        } catch {
          // The process is gone; its exit is what the lane acts on.
        }
      },
      kill: (): void => {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
      },
      exited: child.exited,
    };
  }
}
