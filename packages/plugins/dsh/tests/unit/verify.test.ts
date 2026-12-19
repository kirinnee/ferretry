import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { DSH_NODE_VERSION, DSH_VERSION } from '../../contract/index.ts';
import { NODE_VERSION, runsPinnedDsh } from '../../daemon/lib/verify.ts';

/** What the pinned Node and dsh entry say when asked their version: each can answer, fail, or not start at all. */
function kernelWith(options: {
  placeable?: boolean;
  node?: 'throws' | string;
  entry?: 'throws' | string;
  nodeExit?: number;
}): { kernel: Pick<KernelPorts, 'roots' | 'spawn'>; ran: string[][] } {
  const ran: string[][] = [];
  const kernel = {
    roots: {
      root: () => ({
        resolve: (relative: string) =>
          options.placeable === false ? { ok: false } : { ok: true, value: `/homes/${relative}` },
        ensurePrivateDirectory: async () => undefined,
      }),
    },
    spawn: {
      run: async (_program: string, args: readonly string[]) => {
        ran.push([...args]);
        const answer = args[0] === '--version' ? options.node : options.entry;
        if (answer === 'throws') throw new Error('spawn ENOENT');
        return {
          exitCode: args[0] === '--version' ? (options.nodeExit ?? 0) : 0,
          signal: null,
          stdout: `${answer}\n`,
          stderr: '',
        };
      },
    },
  } as unknown as Pick<KernelPorts, 'roots' | 'spawn'>;
  return { kernel, ran };
}
const GOOD = { node: `v${DSH_NODE_VERSION}`, entry: DSH_VERSION };

describe('whether a Node and a dsh entry are the pinned ones', () => {
  test('the Node on v24.23.x and the entry on exactly the pinned release are; the entry is asked only after the Node answered', async () => {
    const f = kernelWith(GOOD);
    expect(await runsPinnedDsh(f.kernel, '/n/node', '/n/bin.js')).toBe(true);
    expect(f.ran).toEqual([['--version'], ['/n/bin.js', '--version']]);
  });

  test.each([
    ['a probe home that cannot be placed', { ...GOOD, placeable: false }],
    ['a Node that cannot be started', { ...GOOD, node: 'throws' as const }],
    ['a Node that fails', { ...GOOD, nodeExit: 1 }],
    ['a Node of another release', { ...GOOD, node: 'v24.21.0' }],
    ['an entry that cannot be started', { ...GOOD, entry: 'throws' as const }],
    ['an entry of another dsh release', { ...GOOD, entry: '0.2.3-alpha.3' }],
  ])('%s is not the pinned runtime', async (_name, options) => {
    expect(await runsPinnedDsh(kernelWith(options).kernel, '/n/node', '/n/bin.js')).toBe(false);
  });

  test('the Node pattern takes v24.23 patch releases only', () => {
    expect(NODE_VERSION.test('v24.23.9')).toBe(true);
    expect(NODE_VERSION.test('v24.24.0')).toBe(false);
  });
});
