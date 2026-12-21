import { fileURLToPath } from 'node:url';
import type { McpWrapperCommand, McpWrapperEvent } from '@ferretry/plugin-mcp/contract';
import { MCP_WRAPPER_URL } from '../../../mcp/daemon/adapters/wrapper-process.ts';
import type { WrapperLauncher, WrapperProcess } from '../../../mcp/daemon/lib/wrapper/lane.ts';

/** A real wrapper child, with fake tokens supplied only on its control channel. */
export class ProofWrapperLauncher implements WrapperLauncher {
  readonly children: ReturnType<typeof Bun.spawn>[] = [];

  start(onEvent: (event: McpWrapperEvent) => void): WrapperProcess {
    const child = Bun.spawn([process.execPath, fileURLToPath(MCP_WRAPPER_URL)], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
      env: {},
    });
    this.children.push(child);
    void (async () => {
      const decoder = new TextDecoder();
      let pending = '';
      for await (const chunk of child.stdout) {
        pending += decoder.decode(chunk, { stream: true });
        for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
          onEvent(JSON.parse(pending.slice(0, end)) as McpWrapperEvent);
          pending = pending.slice(end + 1);
        }
      }
    })();
    return {
      send: (command: McpWrapperCommand) => {
        child.stdin.write(`${JSON.stringify(command)}\n`);
        child.stdin.flush();
      },
      kill: () => void child.kill(),
      exited: child.exited,
    };
  }

  async close(): Promise<void> {
    for (const child of this.children) child.kill();
    await Promise.all(this.children.map(child => child.exited));
  }
}
