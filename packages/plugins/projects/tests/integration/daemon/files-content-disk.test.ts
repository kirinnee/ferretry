import { afterEach, describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { ProjectIndexCache } from '../../../daemon/features/files/cache.ts';
import { placeOf } from '../../../daemon/features/files/pins.ts';
import { fileContentRoute } from '../../../daemon/features/files/routes.ts';
import { kernelBrowser } from '../../../daemon/features/folders/adapter.ts';
import { fakeMachine, registryOver } from '../../unit/daemon/support.ts';
import { cleanUp, put, world } from './files-support.ts';

/**
 * The project file reader's privacy look over a REAL disk (&F14336): the content route asks the file list's own policy, over
 * the kernel's real `imports` root, for the project folder and every folder on the way. Ferrets' reader is a stand-in that
 * records what it was asked, so "nothing was read" is what the test counts.
 */
afterEach(cleanUp);

const callWith = (id: string, path: string): CallContext =>
  ({
    request: { query: new Map([['path', [path]]]), text: async () => '' },
    params: new Map([['id', id]]),
  }) as unknown as CallContext;

async function setup() {
  const w = await world();
  await put(w.project, {
    'src/a.txt': 'hello',
    '.ssh/config': 'Host x',
    '.aws/credentials': '[default]',
    '.env': 'TOKEN=abc',
    'src/.env.local': 'TOKEN=abc',
    '.gnupg/pubring.kbx': 'k',
    'keys/id_rsa': 'PRIVATE',
    'deep/x/auth.json': '{}',
    'deep/x/note.txt': 'beside a sign-in file',
  });
  const base = registryOver(fakeMachine([w.project], {}, [], { home: w.user }));
  const made = await base.registry.register({ kind: 'existing-folder', path: w.project });
  if (!made.ok) throw new Error('not registered');
  const asked: string[] = [];
  const ferrets = {
    readProjectFileAsPerson: async (_folder: string, path: string) => {
      asked.push(path);
      return { path, content: 'x' };
    },
  };
  const browser = kernelBrowser(w.kernel as never);
  const route = fileContentRoute(
    base.registry,
    new ProjectIndexCache(
      async () => ({ files: [], summary: {} as never }),
      () => 0,
    ),
    placeOf(browser),
    () => ferrets,
    () => w.deps.pins({ expired: () => false, remainingMs: () => 5000 }),
  );
  const attempt = async (path: string) => {
    try {
      const response = await route(callWith(made.value.id, path));
      return { status: response.status };
    } catch (error) {
      const failure = error as { status: number; code: string };
      return { status: failure.status, code: failure.code };
    }
  };
  return { asked, attempt };
}

describe('GET /v1/projects/:id/files/content over a real disk', () => {
  test('an ordinary file is read, and the folder it sits in was judged ordinary', async () => {
    const w = await setup();
    expect(await w.attempt('src/a.txt')).toEqual({ status: 200 });
    expect(w.asked).toEqual(['src/a.txt']);
  });

  test('a key store or sign-in folder inside the project, or one holding a sign-in file, is refused and nothing is read', async () => {
    const w = await setup();
    const results: Record<string, unknown> = {};
    for (const path of [
      '.ssh/config',
      '.aws/credentials',
      '.env',
      'src/.env.local',
      '.gnupg/pubring.kbx',
      'keys/id_rsa',
      'deep/x/note.txt',
      'deep/x/auth.json',
    ]) {
      results[path] = await w.attempt(path);
    }
    expect(results).toEqual({
      '.ssh/config': { status: 403, code: 'project_folder_private' },
      '.aws/credentials': { status: 403, code: 'project_file_private' },
      '.env': { status: 403, code: 'project_file_private' },
      'src/.env.local': { status: 403, code: 'project_file_private' },
      '.gnupg/pubring.kbx': { status: 403, code: 'project_folder_private' },
      'keys/id_rsa': { status: 403, code: 'project_folder_private' },
      'deep/x/note.txt': { status: 403, code: 'project_folder_private' },
      'deep/x/auth.json': { status: 403, code: 'project_folder_private' },
    });
    expect(w.asked).toEqual([]);
  });
});
