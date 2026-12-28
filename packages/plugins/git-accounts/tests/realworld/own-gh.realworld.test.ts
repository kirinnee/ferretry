/**
 * GitHub's real release of the `gh` Ferretry brings, once a night: every system's file is the pinned one and holds the pinned program, the one
 * for this computer runs, and the pin is not too old. A red row here files an issue and stops nobody's work.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickRelease } from '@ferretry/core-ferrets/contract';
import { oneFileOfZip } from '../../../../core/ferrets/contract/pinned-zip.ts';
import { GH_FILE_HOSTS } from '../../contract/index.ts';
import { GH_PROGRAM, GH_RELEASED_AT } from '../../daemon/lib/gh-release.ts';
import { COMPUTER_HAS_GH, linkedMachine } from '../support/linked-machine.ts';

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
        await writeFile(join(folder, 'gh'), program as Uint8Array, { mode: 0o700 });
        const said = Bun.spawnSync([join(folder, 'gh'), '--version'], { env: { HOME: folder } });
        expect(said.stdout.toString()).toStartWith(`gh version ${GH_PROGRAM.version} `);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }, 180_000);

  test.skipIf(COMPUTER_HAS_GH)(
    'a fresh home on a computer without gh: the project is linked, and gh runs; nobody was asked and nothing was installed by hand',
    async () => {
      const machine = await linkedMachine({ mayReach: ['github.com', ...GH_FILE_HOSTS] });
      try {
        await machine.link();
        const began = Date.now();
        // What a ferret does at once: its first gh waits for the download.
        const said = await machine.gh('--version');
        console.log(`own gh: the first answer came after ${Date.now() - began} ms`);
        expect(said.refused).toBeUndefined();
        expect(said.stdout).toStartWith(`gh version ${GH_PROGRAM.version} `);
        expect(await machine.program()).toEqual({ state: 'here' });
        const again = Date.now();
        expect((await machine.gh('--version')).exitCode).toBe(0);
        console.log(`own gh: every later one, the check of the whole file included: ${Date.now() - again} ms`);
      } finally {
        await machine.daemon.stop();
      }
    },
    240_000,
  );

  test('the pin is at most 60 days old: a newer gh with its security fixes reaches people only with a change of gh-release.ts', () => {
    expect((Date.now() - Date.parse(GH_RELEASED_AT)) / 86_400_000).toBeLessThanOrEqual(60);
  });
});
