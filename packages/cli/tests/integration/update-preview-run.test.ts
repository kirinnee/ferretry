/** A preview update's script on a real bash: which file it is, what it is told, and that nothing of it stays. */
import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homeCopies, runPreviewScript } from '../../src/adapters/update/preview.ts';

const directories: string[] = [];
afterAll(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});
async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'fy-preview-run-'));
  directories.push(directory);
  return directory;
}

describe('runPreviewScript', () => {
  test('runs the script of this program with the listed variables only, says each line, and leaves no file behind', async () => {
    const home = await scratch();
    const bin = await scratch();
    // The first program both scripts ask is `uname`: this one notes how it was called, and says another system, so nothing more runs.
    await writeFile(
      join(bin, 'uname'),
      `#!/bin/bash\nenv >'${home}/env'\ntr '\\0' ' ' </proc/$PPID/cmdline >'${home}/called'\nstat -c %a "$(tr '\\0' '\\n' </proc/$PPID/cmdline | sed -n 3p)" >'${home}/mode'\necho Plan9\n`,
    );
    await chmod(join(bin, 'uname'), 0o755);
    const said: string[] = [];
    const code = await runPreviewScript(
      { script: 'update.sh', args: [], bin, variables: { FY_UPDATE_STAMP: '7' } },
      {
        HOME: home,
        PATH: '/usr/bin:/bin',
        BASH_ENV: '/tmp/other',
        FY_INSTALL_RELEASES_URL: 'https://elsewhere.example',
        FY_DAEMON_BIN: '/tmp/other',
      },
      line => said.push(line),
    );
    expect(code).toBe(1);
    expect(said).toContain('❌ this line is for Linux');
    expect(said.at(-1)).toBe('❌ NOT done. Nothing was changed.');
    // `uname` runs in a subshell of the script, whose command line is the script's own.
    const called = (await readFile(join(home, 'called'), 'utf8')).trim().split(' ');
    expect(called.slice(0, 2)).toEqual(['bash', '-p']);
    expect((await readFile(join(home, 'mode'), 'utf8')).trim()).toBe('600');
    const file = called[2] ?? '';
    expect(file).toEndWith('/update.sh');
    expect(await Bun.file(file).exists()).toBe(false);
    const environment = await readFile(join(home, 'env'), 'utf8');
    expect(environment).toContain('FY_UPDATE_STAMP=7');
    expect(environment).toContain(`PATH=${bin}:/usr/bin:/bin`);
    expect(environment).not.toMatch(/elsewhere|FY_DAEMON_BIN|BASH_ENV/u);
  });
});

describe('homeCopies', () => {
  test('counts the copies the scripts made beside this home, and nothing else', async () => {
    const parent = await scratch();
    const home = join(parent, '.ferretry');
    for (const name of [
      '.ferretry',
      '.ferretry-before-20261226-080000',
      '.ferretry-before-20261227-080000',
      '.ferretry-before-20261227-080000.part',
      '.ferretry5-before-20261227-080000',
    ]) {
      await mkdir(join(parent, name));
      await writeFile(join(parent, name, 'data'), 'x'.repeat(300_000));
    }
    const copies = await homeCopies(home);
    expect(copies.count).toBe(2);
    expect(copies.kilobytes).toBeGreaterThanOrEqual(580);
    expect(copies.kilobytes).toBeLessThan(700);
    expect(await homeCopies(join(await scratch(), '.ferretry'))).toEqual({ count: 0, kilobytes: 0 });
    expect((await readdir(parent)).length).toBe(5);
  });
});
