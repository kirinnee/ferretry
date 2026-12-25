import { afterAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { createStatuslinePorts, passiveUsagePath } from '../../src/adapters/statusline/index.ts';

const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

describe('the statusline ports over the real disk', () => {
  it('should write the passive usage file atomically, 0600, where the logins daemon reads it', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fy-statusline-'));
    made.push(home);
    const ports = createStatuslinePorts(home);
    const record = { version: 1, source: 'claude-statusline', at: 5, weekly: { usedPercent: 3 } } as const;

    await ports.writeUsage('claude-main', record);

    const path = passiveUsagePath(home, 'claude-main');
    should(path).equal(join(home, 'state', 'logins', 'credentials', 'claude-main', 'usage.json'));
    should(JSON.parse(await readFile(path, 'utf8'))).eql(record);
    should((await stat(path)).mode & 0o777).equal(0o600);
    const directory = join(home, 'state', 'logins', 'credentials', 'claude-main');
    should((await stat(directory)).mode & 0o777).equal(0o700);
    should(await readdir(directory)).eql(['usage.json']);
    should(await readdir(home)).eql(['state']);
  });

  it('should never turn an id that is not one plain name into a path', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fy-statusline-'));
    made.push(home);

    await createStatuslinePorts(home).writeUsage('../../escape', { version: 1, source: 'claude-statusline', at: 1 });

    should(await readdir(home)).eql([]);
  });

  it('should run the own command with the same stdin and answer its exit code', async () => {
    const code = await createStatuslinePorts('/unused').chain('cat >/dev/null; exit 7', '{"a":1}');

    should(code).equal(7);
  });

  it('should keep a stored reading over an older or equal one, take a newer one that grew, and replace a file that is not ours', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fy-statusline-'));
    made.push(home);
    const ports = createStatuslinePorts(home);
    const path = passiveUsagePath(home, 'claude-main');
    const read = async () => JSON.parse(await readFile(path, 'utf8'));
    const first = { version: 1, source: 'claude-statusline', at: 5, weekly: { usedPercent: 3 } } as const;

    await ports.writeUsage('claude-main', first);
    // Older and equal readings take nothing of theirs: the file stays as it is (its bytes, and its time, are not renewed).
    const stored = await readFile(path, 'utf8');
    await ports.writeUsage('claude-main', {
      version: 1,
      source: 'claude-statusline',
      at: 4,
      weekly: { usedPercent: 99 },
    });
    await ports.writeUsage('claude-main', {
      version: 1,
      source: 'claude-statusline',
      at: 5,
      weekly: { usedPercent: 99 },
    });
    should(await readFile(path, 'utf8')).equal(stored);
    // A newer reading that grew replaces it.
    await ports.writeUsage('claude-main', {
      version: 1,
      source: 'claude-statusline',
      at: 9,
      weekly: { usedPercent: 7 },
    });
    should(await read()).eql({ version: 1, source: 'claude-statusline', at: 9, weekly: { usedPercent: 7 } });
    // A file another program left (wrong source, wrong version, or not JSON at all) is not a stored reading: the new one replaces it.
    for (const foreign of [
      '{"version":2,"source":"claude-statusline","at":50}',
      '{"version":1,"source":"other","at":50}',
      'not json',
    ]) {
      await writeFile(path, foreign);
      await ports.writeUsage('claude-main', first);
      should(await read()).eql(first);
    }
    should(await readdir(join(home, 'state', 'logins', 'credentials', 'claude-main'))).eql(['usage.json']);
  });

  it('should fail loudly and leave no half-written file when the usage file cannot be replaced', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fy-statusline-'));
    made.push(home);
    const path = passiveUsagePath(home, 'claude-main');
    // A folder with something in it stands where the file belongs: a rename onto it is refused.
    await mkdir(join(path, 'occupied'), { recursive: true });
    await writeFile(join(path, 'occupied', 'x'), 'x');

    const failed = await createStatuslinePorts(home)
      .writeUsage('claude-main', { version: 1, source: 'claude-statusline', at: 1 })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    should(failed).be.instanceOf(Error);
    should(await readdir(join(home, 'state', 'logins', 'credentials', 'claude-main'))).eql(['usage.json']);
  });
});
