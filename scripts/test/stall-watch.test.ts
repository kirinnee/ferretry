import { describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';

const watch = resolve(import.meta.dir, 'stall-watch.ts');

/** A fake `bun test` that names a file, then keeps printing a passing test every 200 ms for `seconds`. */
const busyFile = (header: string, seconds: number): string[] => [
  'bash',
  '-c',
  `echo '${header}'; for i in $(seq 1 ${String(seconds * 5)}); do echo "(pass) case $i"; sleep 0.2; done`,
];

const run = async (env: Record<string, string>, command: string[]) => {
  const child = Bun.spawn([process.execPath, watch, '300', '--', ...command], {
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
};

// Each case waits on its own child process and nothing else, so they run side by side: the file costs its longest case.
describe('stall-watch: one file may not run forever', () => {
  it.concurrent('kills a run whose one file keeps printing past FY_TEST_FILE_SECONDS, and names the file', async () => {
    const result = await run({ FY_TEST_FILE_SECONDS: '1' }, busyFile('::group::packages/x/slow.visual.test.ts:', 15));
    expect(result.code).toBe(124);
    expect(result.stderr).toContain('❌ FILE TIMEOUT: packages/x/slow.visual.test.ts ran for 1 s');
  });

  it.concurrent('lets the same run finish when the cap is off (0) or above its length', async () => {
    // Long enough to cross the 1 s tick of the watcher twice, so a cap that was wrongly applied would have fired.
    const [off, roomy] = await Promise.all([
      run({ FY_TEST_FILE_SECONDS: '0' }, busyFile('packages/x/slow.test.ts:', 2.4)),
      run({ FY_TEST_FILE_SECONDS: '30' }, busyFile('packages/x/slow.test.ts:', 2.4)),
    ]);
    expect(off.code).toBe(0);
    expect(off.stderr).not.toContain('FILE TIMEOUT');
    expect(roomy.code).toBe(0);
  });

  it.concurrent('restarts the clock at every new file header', async () => {
    const command = [
      'bash',
      '-c',
      'for f in a b c d e f g; do echo "packages/$f.test.ts:"; echo \'(pass) one\'; sleep 0.5; done',
    ];
    // Seven files of half a second each run 3.5 s in all: past the 2 s cap by more than a 1 s tick, so only a clock restarted per file lets it end 0.
    const result = await run({ FY_TEST_FILE_SECONDS: '2' }, command);
    expect(result.code).toBe(0);
  });

  it.concurrent('refuses a cap that is not a number of seconds', async () => {
    const result = await run({ FY_TEST_FILE_SECONDS: 'soon' }, ['true']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('FY_TEST_FILE_SECONDS');
  });
});

describe('stall-watch: a finished run must exit, and a group has a wall cap', () => {
  it.concurrent('kills a run that printed its closing line and then stays alive, and names the group', async () => {
    const result = await run({ FY_TEST_EXIT_SECONDS: '1', FY_TEST_GROUP: 'shard-1', FY_TEST_GROUP_SECONDS: '0' }, [
      'bash',
      '-c',
      "echo 'Ran 2 tests across 1 files. [1.00s]'; sleep 30",
    ]);
    expect(result.code).toBe(124);
    expect(result.stderr).toContain('❌ DID NOT EXIT: group shard-1');
  });

  it.concurrent('kills a run past the group wall cap, printing or not, and names the group', async () => {
    const result = await run(
      { FY_TEST_GROUP_SECONDS: '1', FY_TEST_GROUP: 'shard-9', FY_TEST_FILE_SECONDS: '0' },
      busyFile('packages/x/a.test.ts:', 15),
    );
    expect(result.code).toBe(124);
    expect(result.stderr).toContain('❌ GROUP TIMEOUT: group shard-9 ran for 1 s');
  });

  it.concurrent('lets a run that exits at once after its closing line finish with its own status', async () => {
    const result = await run({ FY_TEST_EXIT_SECONDS: '1' }, [
      'bash',
      '-c',
      "echo 'Ran 2 tests across 1 files. [1.00s]'",
    ]);
    expect(result.code).toBe(0);
  });
});
