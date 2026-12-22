import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import type { McpWrapperCommand, McpWrapperEvent } from '@ferretry/plugin-mcp/contract';
import { MCP_WRAPPER_URL } from '../../../mcp/daemon/adapters/wrapper-process.ts';
import type { WrapperLauncher, WrapperProcess } from '../../../mcp/daemon/lib/wrapper/lane.ts';

/** A real HTTP upstream independent of the DOM globals an app test may have registered in the same unit process. */
export async function proofUpstream(reply: (authorization: string | undefined) => { status: number; body: unknown }) {
  const server = createServer((request, response) => {
    const answer = reply(request.headers.authorization);
    response.writeHead(answer.status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(answer.body));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the proof upstream has no TCP port');
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    },
  };
}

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
