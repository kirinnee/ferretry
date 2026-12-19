import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Each compiler or fixture owns a kill deadline, so a broken child cannot outlive its test. */
async function run(argv: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const child = Bun.spawn([...argv], { stdout: 'pipe', stderr: 'pipe' });
  const timer = setTimeout(() => child.kill('SIGKILL'), 40_000);
  try {
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, out, err };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  }
}

test('a compiled supervisor admits its own executable and refuses another working build before its echoed hello', async () => {
  // Arrange: both executables speak the same protocol and echo the SAME FYD_HOSTED build field.
  const directory = mkdtempSync(join(tmpdir(), 'hosted-build-'));
  const fixture = join(import.meta.dir, 'fixtures/executable.ts');
  const binaries = [join(directory, 'daemon'), join(directory, 'replacement')];
  try {
    for (const [index, binary] of binaries.entries()) {
      const { code, out, err } = await run([
        process.execPath,
        'build',
        '--compile',
        fixture,
        '--outfile',
        binary,
        '--define',
        `FIXTURE_BUILD=${JSON.stringify(`build-${index}`)}`,
      ]);
      expect({ code, detail: code === 0 ? '' : out + err }).toEqual({ code: 0, detail: '' });
    }
    const inspect = async (candidate: string) => {
      const { code, out, err } = await run([binaries[0]!, 'supervise', candidate]);
      expect({ code, err }).toEqual({ code: 0, err: '' });
      return JSON.parse(out);
    };

    // Act
    const same = await inspect(binaries[0]!);
    const different = await inspect(binaries[1]!);

    // Assert
    expect(different).toMatchObject({
      state: 'restarting',
      buildCheck: { kind: 'refused', sentence: 'fyd tails is a different build than this daemon; reinstall' },
      lastExit: { code: 'build-refused', counted: true },
    });
    expect(same).toMatchObject({ state: 'up', buildCheck: { kind: 'verified' } });
    expect(same.buildCheck.sha256).toMatch(/^[0-9a-f]{64}$/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 120_000);
