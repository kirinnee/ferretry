/**
 * `RootWriteOptions.beforeReplace` on the testing host's roots, as on the real one (`tests/integration/host/roots.test.ts`): a
 * plugin's unit test meets the last look it asks for. One case for the `work` root and one for `project-files`: the hook is
 * asked once for a replace, a throw or rejection replaces nothing and is raised as it is, and a write without it is as before.
 */
import { expect, test } from 'bun:test';
import type { FencedPath } from '../../../contract/bound.ts';
import type { RootHandle } from '../../../contract/ports.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { testHost } from '../../../testing/index.ts';
import type { FerretId } from '../../../contract/ids.ts';

const at = (root: RootHandle, path: string): FencedPath => {
  const resolved = root.resolve(path);
  if (!resolved.ok) throw new Error(resolved.error);
  return resolved.value;
};

/** Asks the hook for a write, then for a refusing one (sync, then async), and answers what each left in the file. */
async function lastLook(root: RootHandle, path: string, read: () => Promise<string>) {
  const asked: number[] = [];
  await root.writeText(at(root, path), 'new', {
    replaceExisting: true,
    beforeReplace: (...args: unknown[]) => {
      asked.push(args.length);
    },
  });
  const afterAllowed = await read();
  const no = new Error('no');
  const refused: unknown[] = [];
  for (const beforeReplace of [
    () => {
      throw no;
    },
    async () => {
      throw no;
    },
  ])
    refused.push(await root.writeText(at(root, path), 'newer', { replaceExisting: true, beforeReplace }).catch(e => e));
  return { asked, afterAllowed, refused: refused.map(error => error === no), kept: await read() };
}

test('the work double asks the last look once, and a throw or rejection replaces nothing', async () => {
  let kernel: Parameters<Parameters<typeof implementDaemon>[1]['build']>[0]['kernel'] | undefined;
  const plugin = implementDaemon(
    definePlugin({
      id: 'writer',
      title: 'Writer',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      permissions: { roots: ['work'] },
    }),
    {
      build: ({ kernel: built }) => {
        kernel = built;
        return {};
      },
    },
  );
  const host = await testHost({ plugins: [plugin] });
  try {
    host.putRoot('work', 'doc.txt', 'old');
    const root = kernel?.roots.root('work', { ferret: 'F1' as FerretId }) as RootHandle;
    const result = await lastLook(root, 'doc.txt', async () => await root.readText(at(root, 'doc.txt')));
    expect(result).toEqual({ asked: [0], afterAllowed: 'new', refused: [true, true], kept: 'new' });
  } finally {
    await host.stop();
  }
});

test('the project-files double asks the last look once, and a throw or rejection replaces nothing', async () => {
  let kernel: Parameters<Parameters<typeof implementDaemon>[1]['build']>[0]['kernel'] | undefined;
  const plugin = implementDaemon(
    definePlugin({
      id: 'writer',
      title: 'Writer',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      permissions: { roots: ['project-files'], projectFiles: ['.mcp.json'] },
    }),
    {
      build: ({ kernel: built }) => {
        kernel = built;
        return {};
      },
    },
  );
  const host = await testHost({ plugins: [plugin], ownerHome: '/home/owner', fenceHome: '/home/owner/.test-home' });
  try {
    const root = kernel?.roots.root('project-files', { subfolder: '/home/owner/proj' }) as RootHandle;
    await root.writeText(at(root, '.mcp.json'), 'old');
    const result = await lastLook(root, '.mcp.json', async () => await root.readText(at(root, '.mcp.json')));
    expect(result).toEqual({ asked: [0], afterAllowed: 'new', refused: [true, true], kept: 'new' });
  } finally {
    await host.stop();
  }
});
