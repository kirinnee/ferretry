import { describe, expect, test } from 'bun:test';
import { type AppleToolsFacts, APPLE_GIT_STUB, type PathKind } from '../../../host/adapters/apple-git-stub.ts';
import { bunSpawn } from '../../../host/adapters/process.ts';

/** A Mac written longhand: the paths that exist on it, and every path the guard asked about. */
const machine = (present: Readonly<Record<string, PathKind>>): AppleToolsFacts & { readonly looked: string[] } => {
  const looked: string[] = [];
  return {
    platform: 'darwin',
    looked,
    kind: path => {
      looked.push(path);
      return present[path];
    },
  };
};

/** Real children (the integration tier): the guard answers before a child exists, and leaves every other start alone. */
describe('bunSpawn on a Mac without developer tools, over real children', () => {
  const noTools = machine({ [APPLE_GIT_STUB]: 'file' });
  const spawn = bunSpawn(
    { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/Users/sam' },
    undefined,
    undefined,
    {},
    {},
    undefined,
    undefined,
    noTools,
  );

  test('another program is not looked at: it starts, or fails for its own reasons', async () => {
    const result = await spawn.run('/bin/echo', ['hello']).catch((error: unknown) => error);
    expect(result).toMatchObject({ exitCode: 0 });
  });

  test('a search path with no git in it is the plain "not found" of the spawn, and the guard only looks', async () => {
    const present: Record<string, PathKind> = { [APPLE_GIT_STUB]: 'file' };
    const facts = machine(present);
    const live = bunSpawn(
      { PATH: '/nonexistent-v4g', HOME: '/Users/sam' },
      undefined,
      undefined,
      {},
      {},
      undefined,
      undefined,
      facts,
    );
    // PATH here holds no git, so nothing resolves to the stub: the real "not found" of Bun, not our guard, answers.
    await expect(live.run('git', ['--version'])).rejects.toMatchObject({ code: 'ENOENT' });
    expect(facts.looked).toEqual(['/nonexistent-v4g/git']);
  });
});
