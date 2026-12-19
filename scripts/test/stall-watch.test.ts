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

describe('stall-watch: one file may not run forever', () => {
  it('kills a run whose one file keeps printing past FY_TEST_FILE_SECONDS, and names the file', async () => {
    const result = await run({ FY_TEST_FILE_SECONDS: '2' }, busyFile('::group::packages/x/slow.visual.test.ts:', 15));
    expect(result.code).toBe(124);
    expect(result.stderr).toContain('❌ FILE TIMEOUT: packages/x/slow.visual.test.ts ran for 2 s');
  }, 20_000);

  it('lets the same run finish when the cap is off (0) or above its length', async () => {
    const off = await run({ FY_TEST_FILE_SECONDS: '0' }, busyFile('packages/x/slow.test.ts:', 3));
    expect(off.code).toBe(0);
    expect(off.stderr).not.toContain('FILE TIMEOUT');
    const roomy = await run({ FY_TEST_FILE_SECONDS: '30' }, busyFile('packages/x/slow.test.ts:', 3));
    expect(roomy.code).toBe(0);
  }, 20_000);

  it('restarts the clock at every new file header', async () => {
    const command = [
      'bash',
      '-c',
      'for f in a b c d e; do echo "packages/$f.test.ts:"; echo \'(pass) one\'; sleep 1.2; done',
    ];
    const result = await run({ FY_TEST_FILE_SECONDS: '2' }, command);
    expect(result.code).toBe(0);
  }, 20_000);

  it('refuses a cap that is not a number of seconds', async () => {
    const result = await run({ FY_TEST_FILE_SECONDS: 'soon' }, ['true']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('FY_TEST_FILE_SECONDS');
  });
});
