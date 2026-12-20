import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { proveTwoListeners } from './fixtures/two-listeners.ts';

test('pinned Bun never re-resolves the checked address or contacts the DNS answer listener', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fy-pin-source-'));
  try {
    expect(await proveTwoListeners(directory)).toContain('B received no connection');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the real compiled fyd --check runs the same two-listener proof through its plugin selftest harness', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fy-pin-compiled-'));
  try {
    const binary = join(directory, 'fyd');
    const fixture = join(import.meta.dir, 'fixtures/registry.ts');
    const build = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../../../host/fyd.ts')],
      target: 'bun',
      compile: { outfile: binary, autoloadBunfig: false, autoloadDotenv: false },
      // Substitute only the registry data, exactly the seam the real fyd --check already loads.
      // The entry, TLS module, HTTPS module, adapter and check harness are production source.
      plugins: [
        {
          name: 'public-web-test-registry',
          setup(builder) {
            builder.onLoad({ filter: /kernel[\\/]src[\\/]generated[\\/]plugins\.ts$/u }, () => ({
              contents: `export { daemonImplementations } from ${JSON.stringify(fixture)};`,
              loader: 'ts',
            }));
          },
        },
      ],
    });
    expect(build.success, build.logs.map(String).join('\n')).toBe(true);
    const child = Bun.spawn([binary, '--check'], {
      cwd: directory,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 30_000,
      killSignal: 'SIGKILL',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: join(directory, 'u'),
        FY_HOME: join(directory, 'h'),
        FY_PORT: '0',
        FY_RELAY_DIRECTORY_ORIGIN: 'off',
        FY_MODEL_CATALOG: 'off',
        FY_LOCAL_MODELS: 'off',
        FY_UPDATE_CHECK: 'off',
      },
    });
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ code, err, out }).toMatchObject({ code: 0 });
    expect(out).toContain('pubweb');
    expect(out).toContain('verified checked listener A; DNS listener B received no connection');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
