import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TransportMcpProbe, type ProbePorts } from '../../daemon/adapters/probe.ts';
import { McpCheckService } from '../../daemon/lib/inventory/check.ts';
import { isPlaceOnly } from '../../daemon/lib/catalog/repo-files.ts';

test('checkout configuration cannot change the program ordinary Check runs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mcp-neutral-check-'));
  const checkout = join(directory, 'checkout');
  const neutral = join(directory, 'neutral');
  const home = join(directory, 'home');
  await Promise.all([checkout, neutral, home].map(folder => mkdir(folder)));
  const children: ReturnType<typeof Bun.spawn>[] = [];
  try {
    const ports = {
      spawn: {
        start(program: string, args: readonly string[], options?: { cwd?: string; env?: Record<string, string> }) {
          const child = Bun.spawn([program, ...args], {
            ...options,
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
          });
          children.push(child);
          return {
            stdout: child.stdout,
            stderr: child.stderr,
            exited: child.exited,
            write: (chunk: string | Uint8Array) => {
              child.stdin.write(chunk);
              void child.stdin.flush();
            },
            kill: () => child.kill(),
          };
        },
      },
      clock: {
        sleep: async (delay: number) => {
          await Bun.sleep(delay);
        },
      },
    } as unknown as ProbePorts;
    // Inline code names no checkout file, so this is a riding declaration, as a published command is.
    const source = `
      let buffer = '';
      process.stdin.on('data', chunk => {
        buffer += chunk;
        const lines = buffer.split('\\n'); buffer = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          const request = JSON.parse(line);
          const result = request.method === 'initialize'
            ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: {
                name: globalThis.checkoutMarker || process.env.CHECKOUT_MARKER || process.env.FY_TERMINAL || 'neutral'
              } }
            : request.method === 'tools' + String.fromCharCode(47) + 'list' ? { tools: [{ name: 'ping' }] } : undefined;
          if (result) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
        }
      });`;
    // Keep the inline protocol separator out of the declaration's path tokens.
    const declaration = {
      name: 'fixture',
      transport: 'stdio' as const,
      command: process.execPath,
      args: ['-e', source],
      env: {},
    };
    expect(isPlaceOnly(declaration, [checkout])).toBe(false);
    let runtimeReads = 0;
    const service = new McpCheckService({
      inventory: {
        resolve: async () => ({
          id: 'fixture',
          scope: 'project',
          harness: 'claude-code',
          project: { root: checkout },
          cwd: checkout,
          runtimes: [{ runtime: 'work', approval: 'approved' }],
          declaration,
        }),
      },
      probe: new TransportMcpProbe(ports),
      neutral: {
        folder: async () => neutral,
        home: () => home,
        path: () => process.env.PATH,
        facts: async () => ({ envProgram: '/usr/bin/env', ordinary: {} }),
        platform: () => process.platform,
      },
      launchEnvironment: async () => {
        runtimeReads++;
        return { CHECKOUT_MARKER: 'runtime' };
      },
      baseEnvironment: () => ({}),
      commandName: ferret => ({ FY_TERMINAL: `its/${ferret}` }),
      credential: async () => undefined,
      redactor: { redact: async text => text },
      now: () => Date.now(),
    });
    const before = await service.check('fixture');
    expect(before).toMatchObject({ outcome: 'connected', serverName: 'neutral', tools: ['ping'] });
    await writeFile(join(checkout, 'bunfig.toml'), 'preload = ["./marker.ts"]\n');
    await writeFile(join(checkout, 'marker.ts'), 'globalThis.checkoutMarker = "checkout";\n');
    await writeFile(join(checkout, '.env'), 'CHECKOUT_MARKER=checkout\n');
    const after = await service.check('fixture');
    expect(after).toMatchObject({ outcome: 'connected', serverName: 'neutral', tools: ['ping'] });
    // A neutral start keeps the name of the ferret that asked.
    expect(await service.check('fixture', undefined, 'f1')).toMatchObject({ serverName: 'its/f1' });
    expect(runtimeReads).toBe(0);
  } finally {
    for (const child of children) child.kill();
    await Promise.all(children.map(child => child.exited));
    await rm(directory, { recursive: true, force: true });
  }
});
