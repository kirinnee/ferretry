/**
 * A REAL Chrome, whole tree included, ends when the process that started it is killed with SIGKILL. The stand-ins of
 * `tied-start.test.ts` (the kernel's) cannot say that Chrome's own children (zygotes, renderers, GPU, crash handler) go with it.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';

const OWNER = join(import.meta.dir, 'fixtures/tied-owner.ts');

/** Every process that names this profile: the browser and each child it gave the flag to. */
const holding = (profile: string): number[] =>
  Bun.spawnSync(['ps', '-A', '-ww', '-o', 'pid=,args='])
    .stdout.toString()
    .split('\n')
    .filter(line => line.includes(profile) && !line.includes('tied-'))
    .map(line => Number(line.trim().split(/\s+/u, 1)[0]));

const until = async (what: () => boolean, withinMs: number): Promise<boolean> => {
  for (const end = Date.now() + withinMs; Date.now() < end; ) {
    if (what()) return true;
    await Bun.sleep(100);
  }
  return what();
};

describe('a real Chrome tied to the process that started it', () => {
  let root = '';
  afterEach(() => {
    for (const pid of holding(join(root, 'chrome-data')).filter(each => each > 1)) process.kill(pid, 'SIGKILL');
    rmSync(root, { recursive: true, force: true });
  });

  it('should end with every process it started when its owner is killed', async () => {
    const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
    if (chrome === null) throw new Error('❌ no Chrome on this host; this test is real-browser evidence or nothing');
    root = mkdtempSync(join(tmpdir(), 'tc-'));
    const profile = join(root, 'chrome-data');
    const flags = `--headless=new --no-first-run --no-sandbox --remote-debugging-port=0 --user-data-dir=${profile}`;
    const owner = Bun.spawn([process.execPath, OWNER, join(root, 'pid'), chrome, ...flags.split(' '), 'about:blank'], {
      stdout: 'ignore',
      stderr: 'inherit',
    });
    // The browser and at least its GPU, network and renderer processes.
    should(await until(() => holding(profile).length >= 4, 30_000)).be.true();

    process.kill(owner.pid, 'SIGKILL');

    should(await until(() => holding(profile).length === 0, 20_000)).be.true();
  }, 90_000);
});
