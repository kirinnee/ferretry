/**
 * GitHub's real release of the `gh` Ferretry brings, once a night: every system's file is the pinned one and holds the pinned program, the one
 * for this computer runs, and the pin is not too old. A red row here files an issue and stops nobody's work.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickRelease } from '@ferretry/core-ferrets/contract';
import { oneFileOfZip } from '../../../../core/ferrets/contract/pinned-zip.ts';
import { GH_PROGRAM, GH_RELEASED_AT } from '../../daemon/lib/gh-release.ts';

const sum = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

describe('the real gh release', () => {
  for (const release of GH_PROGRAM.releases)
    test(`${release.target}: the file and the program in it are the pinned ones`, async () => {
      const archive = new Uint8Array(await (await fetch(release.url)).arrayBuffer());
      expect(archive.byteLength).toBe(release.bytes);
      expect(sum(archive)).toBe(release.sha256);
      const member = release.member ?? GH_PROGRAM.member;
      const program =
        release.zip === true
          ? await oneFileOfZip(archive, member, 100_000_000)
          : new Uint8Array(Bun.spawnSync(['tar', '-xzOf', '-', member], { stdin: archive }).stdout);
      expect(program?.byteLength).toBe(release.programBytes);
      expect(sum(program as Uint8Array)).toBe(release.programSha256);
      const here = pickRelease(Bun.spawnSync(['uname', '-sm']).stdout.toString(), GH_PROGRAM.releases);
      if (here?.target !== release.target) return;
      const folder = await mkdtemp(join(tmpdir(), 'real-gh-'));
      try {
        await Bun.write(join(folder, 'gh'), program as Uint8Array, { mode: 0o700 });
        const said = Bun.spawnSync([join(folder, 'gh'), '--version'], { env: { HOME: folder } });
        expect(said.stdout.toString()).toStartWith(`gh version ${GH_PROGRAM.version} `);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }, 180_000);

  test('the pin is at most 60 days old: a newer gh with its security fixes reaches people only with a change of gh-release.ts', () => {
    expect((Date.now() - Date.parse(GH_RELEASED_AT)) / 86_400_000).toBeLessThanOrEqual(60);
  });
});
