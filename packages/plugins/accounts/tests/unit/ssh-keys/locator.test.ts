import { describe, expect, test } from 'bun:test';
import { programLocator } from '../../../daemon/lib/program-locator.ts';

/** A machine whose PATH has a state-home folder (a ferret's shims) in front of the system's. */
function ports(
  over: { found?: string | undefined; stateHome?: string[]; path?: string | undefined; throws?: boolean } = {},
) {
  const asked: string[][] = [];
  return {
    asked,
    ports: {
      daemonPath: () => ('path' in over ? over.path : '/home/o/.ferretry/shims:/usr/bin:relative:/usr/bin'),
      which: async (_name: string, options: { readonly directories: readonly string[] }) => {
        asked.push([...options.directories]);
        return 'found' in over ? over.found : '/usr/bin/ssh';
      },
      stateHomeHolding: async (path: string) => {
        if (over.throws === true) throw new Error('fence');
        return (over.stateHome ?? ['/home/o/.ferretry/shims']).some(folder => path.startsWith(folder))
          ? '/home/o'
          : undefined;
      },
    },
  };
}

const what = { name: 'ssh', trustedWith: 'an SSH key' };

describe('which ssh runs with a key', () => {
  test('is the real one: state-home folders and relative ones are left out of the search, and the answer is absolute', async () => {
    const world = ports();
    const located = await programLocator(what, world.ports)();
    expect(located).toEqual({ program: '/usr/bin/ssh', path: '/usr/bin' });
    expect(world.asked).toEqual([['/usr/bin']]);
  });

  test('a program found only inside the state home is refused, and so is one not found at all, in words', async () => {
    await expect(programLocator(what, ports({ found: '/home/o/.ferretry/shims/ssh' }).ports)()).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining("inside Ferretry's own folders"),
    });
    await expect(programLocator(what, ports({ found: undefined }).ports)()).rejects.toMatchObject({
      message: expect.stringContaining('no ssh program was found'),
    });
    await expect(programLocator(what, ports({ found: 'ssh' }).ports)()).rejects.toMatchObject({
      message: expect.stringContaining('no ssh program was found'),
    });
  });

  test('a fence that cannot be checked is a refusal, not a guess; no PATH at all is searched as none', async () => {
    await expect(programLocator(what, ports({ throws: true }).ports)()).rejects.toMatchObject({
      message: expect.stringContaining('could not check'),
    });
    const bare = ports({ path: undefined });
    expect((await programLocator(what, bare.ports)()).program).toBe('/usr/bin/ssh');
    expect(bare.asked).toEqual([[]]);
  });
});
