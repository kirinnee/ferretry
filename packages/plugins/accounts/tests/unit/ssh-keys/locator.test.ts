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
      bindProgram: async (program: string) => ({
        program,
        check: { argv: [], expected: '' },
        verify: async () => true,
      }),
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
  for (const name of ['ssh-agent', 'ssh-keygen']) {
    test.each(['missing', 'lookup throws', 'binding throws', 'unbound'])(
      `${name} retries an initially failed %s on the next approval`,
      async failure => {
        const w = ports({ found: `/usr/bin/${name}` });
        let installed = false;
        let lookups = 0;
        const locate = programLocator(
          { name, trustedWith: 'a private key' },
          {
            ...w.ports,
            which: async () => {
              lookups++;
              if (!installed && failure === 'lookup throws') throw new Error('lookup failed');
              return !installed && failure === 'missing' ? undefined : `/usr/bin/${name}`;
            },
            bindProgram: async program => {
              if (!installed && failure === 'binding throws') throw new Error('binding failed');
              return !installed && failure === 'unbound' ? undefined : await w.ports.bindProgram(program);
            },
          },
        );
        await expect(locate()).rejects.toMatchObject({ status: 403 });
        installed = true;
        expect((await locate()).program).toBe(`/usr/bin/${name}`);
        expect((await locate()).program).toBe(`/usr/bin/${name}`);
        expect(lookups).toBe(2);
      },
    );
  }

  test('concurrent initial refusals share one lookup and leave the next approval free to retry', async () => {
    const w = ports();
    let lookups = 0;
    const locate = programLocator(what, {
      ...w.ports,
      which: async () => (++lookups === 1 ? undefined : '/usr/bin/ssh'),
    });
    const refused = await Promise.allSettled([locate(), locate()]);
    expect(refused.map(answer => answer.status)).toEqual(['rejected', 'rejected']);
    expect(lookups).toBe(1);
    expect((await locate()).program).toBe('/usr/bin/ssh');
    expect(lookups).toBe(2);
  });

  test.each(['ssh-agent', 'ssh-keygen'])(
    '%s refuses an executable the kernel cannot bind before it receives a key',
    async name => {
      const w = ports({ found: `/untrusted/bin/${name}`, path: '/untrusted/bin' });
      const bindProgram = async () => undefined;
      await expect(
        programLocator({ name, trustedWith: 'a private key' }, { ...w.ports, bindProgram })(),
      ).rejects.toMatchObject({ status: 403 });
    },
  );

  test('pins the canonical program once and refuses changed identity rather than rebinding the replacement', async () => {
    const w = ports({ found: '/usr/bin/ssh-agent' });
    let valid = true;
    let bindings = 0;
    const locate = programLocator(
      { name: 'ssh-agent', trustedWith: 'a private key' },
      {
        ...w.ports,
        bindProgram: async () => {
          bindings++;
          return { program: '/usr/lib/ssh-agent', check: { argv: [], expected: '' }, verify: async () => valid };
        },
      },
    );
    expect((await locate()).program).toBe('/usr/lib/ssh-agent');
    valid = false;
    await expect(locate()).rejects.toMatchObject({ status: 403 });
    expect(bindings).toBe(1);
  });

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
