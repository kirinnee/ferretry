import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LINK_SCRIPT, nixGear } from '../../../daemon/adapters/nix-gear.ts';
import { NIX_SEARCH_PATH } from '../../../daemon/lib/nix-recipes.ts';

const profile = (root: string, name: string, programs: string[]): string => {
  const dir = join(root, name, 'bin');
  mkdirSync(dir, { recursive: true });
  for (const program of programs) {
    writeFileSync(join(dir, program), '#!/bin/sh\n');
    chmodSync(join(dir, program), 0o755);
  }
  return join(root, name);
};
const run = (profileDir: string, now: string, home: string) =>
  Bun.spawnSync(['sh', '-c', LINK_SCRIPT, 'link', profileDir, now], { env: { PATH: '/usr/bin:/bin', HOME: home } });

describe('the link switch (real sh, a temp folder)', () => {
  test('the first move makes the link; a bigger new profile moves it; the old one is not lost', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixlink-'));
    const a = profile(root, 'a', ['tmux']);
    const b = profile(root, 'b', ['tmux', 'git']);
    const now = join(root, 'now');
    expect(run(a, now, root).exitCode).toBe(0);
    expect(readlinkSync(now)).toBe(a);
    expect(run(b, now, root).exitCode).toBe(0);
    expect(readlinkSync(now)).toBe(b);
  });

  test('old profile with git and tmux, new one with only fonts: exit 3 and the link stays', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixlink-'));
    const old = profile(root, 'old', ['tmux', 'git']);
    const fonts = profile(root, 'new', ['fc-list']);
    const now = join(root, 'now');
    symlinkSync(old, now);
    const got = run(fonts, now, root);
    expect(got.exitCode).toBe(3);
    expect(readlinkSync(now)).toBe(old);
  });

  test('an empty now/bin (the star stays a star) does not block the move', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixlink-'));
    const empty = profile(root, 'empty', []);
    const next = profile(root, 'next', ['tmux']);
    const now = join(root, 'now');
    symlinkSync(empty, now);
    expect(run(next, now, root).exitCode).toBe(0);
    expect(readlinkSync(now)).toBe(next);
  });
});

describe('the look at Nix over the spawn port', () => {
  const gear = (said: string) =>
    nixGear({
      spawn: {
        run: async (_program: string, args: readonly string[]) => {
          const text = args.join(' ');
          return { exitCode: 0, stdout: text.includes('uname') ? 'x86_64\n' : said, stderr: '' } as never;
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
    expect(probe.nixDir).toBe(true);
    expect(NIX_SEARCH_PATH).toContain('/nix/var/nix/profiles/default/bin');
  });

  test('/nix is there but nothing answers: it is half (named, never run over), not "there"', async () => {
    const probe = await gear('nixdir\nsystemd\narch x86_64\nfree 90000000\n').probe(true);
    expect(probe.nixAnswers).toBeUndefined();
    expect(probe.nixDir).toBe(true);
  });
});

describe('the way back (real sh)', () => {
  test('a tmux found only inside now/bin (it is on the daemon path) still gets the ~/.local/bin link', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixback-'));
    const home = join(root, 'home');
    mkdirSync(home);
    const a = profile(root, 'a', ['tmux']);
    const now = join(root, 'now');
    const got = Bun.spawnSync(['sh', '-c', LINK_SCRIPT, 'link', a, now], {
      env: { PATH: `${now}/bin:/usr/bin:/bin`, HOME: home },
    });
    expect(got.exitCode).toBe(0);
    expect(readlinkSync(join(home, '.local/bin/tmux'))).toBe(`${now}/bin/tmux`);
  });
  test('a tmux elsewhere on the path means no link is made', () => {
    const root = mkdtempSync(join(tmpdir(), 'nixback-'));
    const home = join(root, 'home');
    mkdirSync(home);
    const own = profile(root, 'own', ['tmux']);
    const a = profile(root, 'a', ['tmux']);
    const now = join(root, 'now');
    const got = Bun.spawnSync(['sh', '-c', LINK_SCRIPT, 'link', a, now], {
      env: { PATH: `${own}/bin:${now}/bin:/usr/bin:/bin`, HOME: home },
    });
    expect(got.exitCode).toBe(0);
    expect(() => readlinkSync(join(home, '.local/bin/tmux'))).toThrow();
  });
});
