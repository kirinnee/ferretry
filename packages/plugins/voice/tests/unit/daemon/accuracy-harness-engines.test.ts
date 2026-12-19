import { describe, expect, test } from 'bun:test';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DiskFiles } from '../../realworld/disk-files.ts';
import {
  allocatePrivateEngineDirs,
  canonicalDestination,
  refuseSharedCache,
  SHARED_ENGINE_CACHE,
} from '../../realworld/voice-accuracy/private-engines.ts';

const withTemp = (run: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'accuracy-guard-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe('the accuracy harness never gets the shared engine cache', () => {
  test('a path in or equal to the shared cache throws', () => {
    expect(() => refuseSharedCache(SHARED_ENGINE_CACHE)).toThrow();
    expect(() => refuseSharedCache(`${SHARED_ENGINE_CACHE}/real/speech`)).toThrow();
    expect(() => refuseSharedCache(`${SHARED_ENGINE_CACHE}/../vc-native-bench/real/reply`)).toThrow();
  });

  test('a destination that does not exist yet is judged by where it would really be', () => {
    expect(() => refuseSharedCache(`${SHARED_ENGINE_CACHE}/not/yet/created/speech`)).toThrow();
    expect(() => refuseSharedCache(`${SHARED_ENGINE_CACHE}/a/missing/../../b`)).toThrow();
    withTemp(dir => {
      // a missing folder, then `..` back out and over to the cache, however deep the temp folder is
      expect(() => refuseSharedCache(`${dir}/missing/../${relative(dir, SHARED_ENGINE_CACHE)}/x`)).toThrow();
    });
  });

  test('a symlinked parent (or a dangling link) into the cache is refused, existing destination or not', () => {
    withTemp(dir => {
      symlinkSync(`${SHARED_ENGINE_CACHE}/real`, join(dir, 'link'));
      expect(() => refuseSharedCache(join(dir, 'link'))).toThrow();
      expect(() => refuseSharedCache(join(dir, 'link', 'speech'))).toThrow();
      expect(() => refuseSharedCache(join(dir, 'link', 'new', 'deeper', 'reply'))).toThrow();
      symlinkSync(join(dir, 'link'), join(dir, 'link2'));
      expect(() => refuseSharedCache(join(dir, 'link2', 'x'))).toThrow();
      expect(existsSync(join(dir, 'link', 'new'))).toBe(false);
    });
  });

  test('a symlink loop is refused, not followed forever', () => {
    withTemp(dir => {
      symlinkSync(join(dir, 'b'), join(dir, 'a'));
      symlinkSync(join(dir, 'a'), join(dir, 'b'));
      expect(() => canonicalDestination(join(dir, 'a', 'x'))).toThrow();
    });
  });

  test('a private path passes, existing or not, and a missing one is allocated private', () => {
    withTemp(dir => {
      expect(refuseSharedCache(join(dir, 'not', 'yet', 'speech'))).toBe(join(dir, 'not', 'yet', 'speech'));
      expect(existsSync(join(dir, 'not'))).toBe(false);
    });
    expect(refuseSharedCache('/tmp/claude-1000/vc-native-bench-other/x')).toBe(
      '/tmp/claude-1000/vc-native-bench-other/x',
    );
    withTemp(dir => {
      const env: Record<string, string | undefined> = { FY_REPLY_VOICE_DIR: join(dir, 'reply') };
      allocatePrivateEngineDirs(env);
      expect(env.FY_REPLY_VOICE_DIR).toBe(join(dir, 'reply'));
      expect(env.FY_VOICE_ENGINE_DIR).toMatch(/voiceacc-FY_VOICE_ENGINE_DIR-/);
      expect(existsSync(env.FY_VOICE_ENGINE_DIR as string)).toBe(true);
      rmSync(env.FY_VOICE_ENGINE_DIR as string, { recursive: true, force: true });
    });
  });

  test('no folders given: each run allocates fresh, different ones', () => {
    const first: Record<string, string | undefined> = {};
    const second: Record<string, string | undefined> = {};
    allocatePrivateEngineDirs(first);
    allocatePrivateEngineDirs(second);
    try {
      expect(first.FY_VOICE_ENGINE_DIR).not.toBe(second.FY_VOICE_ENGINE_DIR);
      expect(first.FY_REPLY_VOICE_DIR).not.toBe(second.FY_REPLY_VOICE_DIR);
      expect(first.FY_VOICE_ENGINE_DIR).not.toBe(first.FY_REPLY_VOICE_DIR);
    } finally {
      for (const env of [first, second])
        for (const dir of [env.FY_VOICE_ENGINE_DIR, env.FY_REPLY_VOICE_DIR])
          if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a shared path given through the environment throws before anything is allocated or installed', () => {
    for (const bad of [`${SHARED_ENGINE_CACHE}/real/speech`, `${SHARED_ENGINE_CACHE}/fresh-not-yet/speech`]) {
      const env: Record<string, string | undefined> = { FY_VOICE_ENGINE_DIR: bad };
      expect(() => allocatePrivateEngineDirs(env)).toThrow();
      expect(env.FY_REPLY_VOICE_DIR).toBeUndefined();
    }
    const env2: Record<string, string | undefined> = { FY_REPLY_VOICE_DIR: `${SHARED_ENGINE_CACHE}/real/reply` };
    expect(() => allocatePrivateEngineDirs(env2)).toThrow();
    expect(env2.FY_VOICE_ENGINE_DIR).toBeUndefined();
  });

  test('a symlinked or hard-linked pin is replaced itself: what it linked to is never written', async () => {
    const bytes = new TextEncoder().encode('the pinned bytes');
    const file = {
      role: 'pin',
      label: 'pin',
      url: 'x',
      bytes: bytes.byteLength,
      sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
    };
    const dir = mkdtempSync(join(tmpdir(), 'accuracy-link-'));
    try {
      const shared = join(dir, 'shared');
      writeFileSync(shared, 'shared cache bytes');
      for (const [kind, link] of [
        ['symlink', symlinkSync],
        ['hardlink', linkSync],
      ] as const) {
        const folder = join(dir, `private-${kind}`);
        rmSync(folder, { recursive: true, force: true });
        const priv = new DiskFiles(folder);
        await priv.write({ role: 'seed' }, new Uint8Array());
        link(shared, join(folder, 'pin'));
        await priv.put(
          file,
          (async function* () {
            yield bytes;
          })(),
        );
        expect(readFileSync(shared, 'utf8')).toBe('shared cache bytes');
        expect(readFileSync(join(folder, 'pin'), 'utf8')).toBe('the pinned bytes');
        link(shared, join(folder, 'other'));
        await priv.write({ role: 'other' }, bytes);
        expect(readFileSync(shared, 'utf8')).toBe('shared cache bytes');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
