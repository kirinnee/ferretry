import { describe, expect, test } from 'bun:test';
import { nixGear } from '../../../daemon/adapters/nix-gear.ts';
import { NIX_SEARCH_PATH } from '../../../daemon/lib/nix-recipes.ts';

describe('the look at Nix over the spawn port', () => {
  const ran: string[] = [];
  const gear = (said: string) =>
    nixGear({
      spawn: {
        run: async (_program: string, args: readonly string[]) => {
          ran.push(args.join(' '));
          return { exitCode: 0, stdout: said, stderr: '' } as never;
        },
      },
      paths: { stateHomeHolding: async () => '/home/sam/.ferretry' } as never,
      fetch: { request: async () => new Response('') },
      state: { read: async () => ({ ok: true, value: undefined }) } as never,
      platform: 'linux',
      home: () => '/home/sam',
      now: () => 'x',
    });

  test('a Nix that lives only in a profile folder the daemon path does not name is found: the look searches the Nix path itself', async () => {
    const probe = await gear('nixdir\nsystemd\narch x86_64\nfree 90000000\nnix nix (Nix) 2.31.0\n').probe(true);
    expect(probe.nixAnswers).toBe('2.31.0');
    // the look runs with the Nix folders in front: ~/.nix-profile/bin, the default profile and NixOS's folder
    expect(ran.at(-1)).toContain(NIX_SEARCH_PATH);
    expect(NIX_SEARCH_PATH).toContain('.nix-profile/bin');
    expect(NIX_SEARCH_PATH).toContain('/nix/var/nix/profiles/default/bin');
  });

  test('/nix is there but nothing answers: it is half (named, never run over), not "there"', async () => {
    const probe = await gear('nixdir\nsystemd\narch x86_64\nfree 90000000\n').probe(true);
    expect(probe.nixAnswers).toBeUndefined();
    expect(probe.nixDir).toBe(true);
  });
});

describe('where the Nix profile lives', () => {
  const gearAt = (held: string) =>
    nixGear({
      spawn: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) as never },
      paths: { stateHomeHolding: async () => held } as never,
      fetch: { request: async () => new Response('') },
      state: { read: async () => ({ ok: true, value: undefined }) } as never,
      platform: 'linux',
      home: () => '/home/sam',
      now: () => 'x',
    });

  test('outside the Ferretry home (it is swapped when a person goes back), only for the default home', async () => {
    const root = await gearAt('/home/sam/.ferretry').dataHome();
    expect(root).toBe('/home/sam/.local/share/ferretry');
    expect(root?.startsWith('/home/sam/.ferretry')).toBe(false);
    expect(await gearAt('/home/sam/other').dataHome()).toBeUndefined();
  });
});
