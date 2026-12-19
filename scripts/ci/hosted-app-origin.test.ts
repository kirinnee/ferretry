import { afterAll, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** The script resolves its repository from its own location, so each test runs a COPY inside a throwaway tree. */
const here = import.meta.dir;
const root = join(here, '../..');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

function tree(options: { readonly previewKey?: string; readonly tryKey?: string } = {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-app-origin-'));
  scratch.push(directory);
  for (const file of ['scripts/ci/hosted-app-origin.sh', 'packages/core/kernel/contract/hosted-app.ts']) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    copyFileSync(join(root, file), join(directory, file));
  }
  chmodSync(join(directory, 'scripts/ci/hosted-app-origin.sh'), 0o755);
  mkdirSync(join(directory, 'packages/app'), { recursive: true });
  copyFileSync(
    join(root, 'packages/app/release-signing-key.pub'),
    join(directory, 'packages/app/release-signing-key.pub'),
  );
  if (options.previewKey !== undefined)
    writeFileSync(join(directory, 'packages/app/release-signing-key.preview.pub'), options.previewKey);
  if (options.tryKey !== undefined)
    writeFileSync(join(directory, 'packages/app/release-signing-key.try.pub'), options.tryKey);
  return directory;
}

function run(directory: string, args: readonly string[], origin?: string, extra: Record<string, string> = {}) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', ...extra };
  if (origin !== undefined) env.FY_HOSTED_APP_ORIGIN = origin;
  const result = Bun.spawnSync(['bash', join(directory, 'scripts/ci/hosted-app-origin.sh'), ...args], { env });
  return { status: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

describe('scripts/ci/hosted-app-origin.sh', () => {
  test('callers run it by path: it is executable and answers when executed directly, not through bash', () => {
    for (const script of [
      'scripts/ci/hosted-app-origin.sh',
      'scripts/validate/hosted-app-origin.sh',
      'scripts/validate/release-guards.sh',
      'scripts/local/setup-pwa-release-v5.sh',
      'scripts/local/setup-pwa-release-try.sh',
      'scripts/release/compile.sh',
    ])
      expect(statSync(join(root, script)).mode & 0o111).not.toBe(0);
    const direct = Bun.spawnSync([join(tree(), 'scripts/ci/hosted-app-origin.sh')], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    });
    expect(direct.exitCode).toBe(0);
    expect(direct.stdout.toString()).toBe('https://ferretry.pages.dev\n');
  });

  test('unset or blank is the production app, its own key and no define', () => {
    const directory = tree();
    for (const origin of [undefined, '', '  ']) {
      expect(run(directory, [], origin).out).toBe('https://ferretry.pages.dev\n');
      expect(run(directory, ['--defines'], origin).out).toBe('');
      expect(run(directory, ['--key-file'], origin).out).toBe(`${directory}/packages/app/release-signing-key.pub\n`);
      expect(run(directory, ['--next-key-file'], origin).out).toBe(
        `${directory}/packages/app/release-signing-key.next.pub\n`,
      );
    }
  });

  test('a named app has its own origin, key file and daemon defines', () => {
    const pem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const directory = tree({ previewKey: pem });
    const named = 'https://ferretry-v5.pages.dev';
    expect(run(directory, [], named).out).toBe(`${named}\n`);
    expect(run(directory, ['--key-file'], named).out).toBe(
      `${directory}/packages/app/release-signing-key.preview.pub\n`,
    );
    expect(run(directory, ['--next-key-file'], named).out).toBe(
      `${directory}/packages/app/release-signing-key.preview.next.pub\n`,
    );
    const defines = run(directory, ['--defines'], named).out.trimEnd().split('\n');
    expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${named}"`);
    expect(JSON.parse(defines[1]!.slice('__FY_HOSTED_APP_RELEASE_KEY__='.length))).toBe(pem);
  });

  test('define generation refuses malformed or wrong-algorithm selected keys before emitting defines', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey;
    const privatePem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    for (const pem of ['dummy malformed PEM', '', rsa.export({ type: 'spki', format: 'pem' }).toString(), privatePem]) {
      const directory = tree({ previewKey: pem });
      writeFileSync(join(directory, 'packages/app/release-signing-key.pub'), pem);
      for (const origin of [undefined, 'https://ferretry-v5.pages.dev']) {
        const result = run(directory, ['--defines'], origin);
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).toContain('must be a valid Ed25519 public key');
        expect(result.err).not.toContain('dummy malformed PEM');
      }
    }
  });

  test('a try app (one per pull request) has the try key file, its own next-key file and daemon defines', () => {
    const pem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const directory = tree({ tryKey: pem });
    for (const named of [
      'https://try-pr-1.ferretry-try.pages.dev',
      'https://try-pr-3106.ferretry-try.pages.dev',
      'https://try-pr-9999999.ferretry-try.pages.dev',
    ]) {
      expect(run(directory, [], named).out).toBe(`${named}\n`);
      expect(run(directory, ['--key-file'], named).out).toBe(`${directory}/packages/app/release-signing-key.try.pub\n`);
      expect(run(directory, ['--next-key-file'], named).out).toBe(
        `${directory}/packages/app/release-signing-key.try.next.pub\n`,
      );
      const defines = run(directory, ['--defines'], named).out.trimEnd().split('\n');
      expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${named}"`);
      expect(JSON.parse(defines[1]!.slice('__FY_HOSTED_APP_RELEASE_KEY__='.length))).toBe(pem);
    }
  });

  test('the production, preview and try origins map to three different keys (the allowlist is explicit)', () => {
    const directory = tree({ previewKey: 'p', tryKey: 't' });
    const keys = ['', 'https://ferretry-v5.pages.dev', 'https://try-pr-7.ferretry-try.pages.dev'].map(
      origin => run(directory, ['--key-file'], origin).out,
    );
    expect(new Set(keys).size).toBe(3);
  });

  test('any origin that is on no allowlist is refused by every mode (it never falls back to the preview key)', () => {
    const directory = tree({ previewKey: 'p', tryKey: 't' });
    for (const bad of [
      'https://preview.example',
      'https://ferretry-try.pages.dev',
      'https://try-pr-0.ferretry-try.pages.dev',
      'https://try-pr-01.ferretry-try.pages.dev',
      'https://try-pr-12345678.ferretry-try.pages.dev',
      'https://try-pr-1.ferretry-try.pages.dev.example.com',
      'https://xtry-pr-1.ferretry-try.pages.dev',
      'https://try-pr-1.other.pages.dev',
      'https://try-pr-a.ferretry-try.pages.dev',
      'https://try-pr-1.ferretry-try.pages.dev:8443',
      'https://FERRETRY-V5.pages.dev',
    ])
      for (const mode of [[], ['--key-file'], ['--next-key-file'], ['--defines']]) {
        const result = run(directory, mode, bad);
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).toContain('no release signing key is known for the hosted app origin');
      }
  });

  test('a named app with no committed key still sets the origin and says the key is missing', () => {
    const result = run(tree(), ['--defines'], 'https://ferretry-v5.pages.dev');
    expect(result.status).toBe(0);
    expect(result.out).toBe('__FY_HOSTED_APP_ORIGIN__="https://ferretry-v5.pages.dev"\n');
    expect(result.err).toContain('is not committed yet');
  });

  test('anything but a plain https origin is refused before it can become a link', () => {
    const directory = tree();
    for (const bad of [
      'http://ferretry-v5.pages.dev',
      'https://ferretry-v5.pages.dev/pair',
      'https://ferretry-v5.pages.dev?x=1',
      'https://u:p@ferretry-v5.pages.dev',
      'ferretry-v5.pages.dev',
      "https://x.dev';rm -rf /",
    ]) {
      const result = run(directory, [], bad);
      expect(result.status).toBe(1);
      expect(result.out).toBe('');
      expect(result.err).toContain('FY_HOSTED_APP_ORIGIN must be a plain https origin');
    }
  });

  test('--default ignores the switch', () => {
    expect(run(tree(), ['--default'], 'https://ferretry-v5.pages.dev').out).toBe('https://ferretry.pages.dev\n');
  });

  test('an unknown mode is a usage error', () => {
    expect(run(tree(), ['--nope']).status).toBe(1);
  });

  describe('the try switch (FY_TRY_INSTANCE)', () => {
    const pem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const tryOrigin = 'https://try-pr-3100.ferretry-try.pages.dev';
    const on = { FY_TRY_INSTANCE: '1' };

    test('a try origin WITH the opt-in is a try build: the define is emitted and --try-instance says true', () => {
      const directory = tree({ tryKey: pem });
      expect(run(directory, ['--try-instance'], tryOrigin, on).out).toBe('true\n');
      const defines = run(directory, ['--defines'], tryOrigin, on).out.trimEnd().split('\n');
      expect(defines).toContain('__FY_TRY_INSTANCE__=true');
      expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${tryOrigin}"`);
    });

    test('a try origin WITHOUT the opt-in is an ordinary build: no try define', () => {
      const directory = tree({ tryKey: pem });
      expect(run(directory, ['--try-instance'], tryOrigin).out).toBe('false\n');
      expect(run(directory, ['--defines'], tryOrigin).out).not.toContain('FY_TRY_INSTANCE');
      for (const other of ['0', 'true', '', 'yes']) {
        expect(run(directory, ['--try-instance'], tryOrigin, { FY_TRY_INSTANCE: other }).out).toBe('false\n');
      }
    });

    test('the opt-in on the PREVIEW origin is a test build too: the define is emitted and --try-instance says true', () => {
      const directory = tree({ previewKey: pem });
      const preview = 'https://ferretry-v5.pages.dev';
      expect(run(directory, ['--try-instance'], preview, on).out).toBe('true\n');
      const defines = run(directory, ['--defines'], preview, on).out.trimEnd().split('\n');
      expect(defines).toContain('__FY_TRY_INSTANCE__=true');
      expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${preview}"`);
    });

    test('the opt-in on any other origin is refused, never ignored: nothing is built as a test build by accident', () => {
      const directory = tree({ previewKey: pem });
      for (const origin of [undefined, 'https://ferretry.pages.dev']) {
        for (const mode of [[], ['--defines'], ['--try-instance'], ['--key-file']]) {
          const result = run(directory, mode, origin, on);
          expect(result.status).toBe(1);
          expect(result.out).toBe('');
          expect(result.err).toContain('FY_TRY_INSTANCE=1 needs a test origin');
        }
      }
    });

    test('the production and preview builds WITHOUT the opt-in never define it, and --default ignores the opt-in', () => {
      const directory = tree({ previewKey: pem });
      expect(run(directory, ['--try-instance'], undefined).out).toBe('false\n');
      expect(run(directory, ['--defines'], 'https://ferretry-v5.pages.dev').out).not.toContain('FY_TRY_INSTANCE');
      expect(run(directory, ['--default'], undefined, on).out).toBe('https://ferretry.pages.dev\n');
    });
  });

  describe('the release-candidate switch (FY_RELEASE_TAG)', () => {
    const pem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const preview = 'https://ferretry-v5.pages.dev';
    const rc = { FY_RELEASE_TAG: 'v5.0.0-rc.1' };

    test('a vX.Y.Z-rc.N tag is a REAL build for the preview app: origin and key, and never the test switch', () => {
      const directory = tree({ previewKey: pem });
      expect(run(directory, [], undefined, rc).out).toBe(`${preview}\n`);
      expect(run(directory, ['--try-instance'], undefined, rc).out).toBe('false\n');
      expect(run(directory, ['--key-file'], undefined, rc).out).toBe(
        `${directory}/packages/app/release-signing-key.preview.pub\n`,
      );
      const defines = run(directory, ['--defines'], undefined, rc).out.trimEnd().split('\n');
      expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${preview}"`);
      expect(defines).toHaveLength(2);
      expect(defines.join('\n')).not.toContain('FY_TRY_INSTANCE');
    });

    test('the rolling preview tag v5-preview is the same REAL build, and only that exact spelling', () => {
      const directory = tree({ previewKey: pem });
      const rolling = { FY_RELEASE_TAG: 'v5-preview' };
      expect(run(directory, [], undefined, rolling).out).toBe(`${preview}\n`);
      expect(run(directory, ['--try-instance'], undefined, rolling).out).toBe('false\n');
      expect(run(directory, ['--defines'], undefined, rolling).out).not.toContain('FY_TRY_INSTANCE');
      expect(run(directory, [], undefined, { ...rolling, FY_TRY_INSTANCE: '1' }).status).toBe(1);
      for (const tag of ['v5-preview2', 'v5-previews', 'xv5-preview', 'v5-preview\n', 'V5-preview', 'v4-preview']) {
        expect(run(directory, [], undefined, { FY_RELEASE_TAG: tag }).out).toBe('https://ferretry.pages.dev\n');
      }
    });

    test('naming the preview origin as well is the same real build', () => {
      const directory = tree({ previewKey: pem });
      expect(run(directory, ['--try-instance'], preview, rc).out).toBe('false\n');
      expect(run(directory, ['--defines'], preview, rc).out).not.toContain('FY_TRY_INSTANCE');
    });

    test('an rc tag with the test opt-in is refused, never built as a test build', () => {
      const directory = tree({ previewKey: pem });
      for (const mode of [[], ['--defines'], ['--try-instance'], ['--key-file']]) {
        const result = run(directory, mode, undefined, { ...rc, FY_TRY_INSTANCE: '1' });
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).toContain('never a test build');
      }
    });

    test('a v4 tag never gets the v5 origin, even beside a production origin or the test opt-in', () => {
      const directory = tree({ previewKey: pem });
      for (const tag of ['v4.296.2', 'v4.297.0', 'v5.0.0']) {
        const extra = { FY_RELEASE_TAG: tag };
        expect(run(directory, [], 'https://ferretry.pages.dev', extra).out).toBe('https://ferretry.pages.dev\n');
        expect(run(directory, ['--defines'], undefined, extra).out).toBe('');
        expect(run(directory, ['--key-file'], undefined, extra).out).toBe(
          `${directory}/packages/app/release-signing-key.pub\n`,
        );
        // The opt-in still needs a test origin, so a production tag cannot become a test build either.
        expect(run(directory, [], undefined, { ...extra, FY_TRY_INSTANCE: '1' }).status).toBe(1);
      }
    });

    test('an rc tag with any other explicit origin is refused, never built for the wrong app', () => {
      const directory = tree({ previewKey: pem, tryKey: pem });
      for (const origin of ['https://ferretry.pages.dev', 'https://try-pr-3100.ferretry-try.pages.dev']) {
        const result = run(directory, ['--defines'], origin, rc);
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).toContain('is a release candidate');
      }
    });

    test('a production tag, a missing tag and every other spelling change nothing: the production app and no define', () => {
      const directory = tree({ previewKey: pem });
      for (const tag of [
        undefined,
        '',
        'v4.296.2',
        'v5.0.0',
        'v5.0.0-rc',
        'v5.0.0-rc.',
        'v5.0.0-beta.1',
        'v5.0.0-rc.1x',
        'x5.0.0-rc.1',
        'v5.0.0-rc.1\n',
      ]) {
        const extra: Record<string, string> = tag === undefined ? {} : { FY_RELEASE_TAG: tag };
        expect(run(directory, [], undefined, extra).out).toBe('https://ferretry.pages.dev\n');
        expect(run(directory, ['--defines'], undefined, extra).out).toBe('');
        expect(run(directory, ['--try-instance'], undefined, extra).out).toBe('false\n');
      }
    });

    test('--default ignores the tag like every other switch', () => {
      const directory = tree({ previewKey: pem });
      expect(run(directory, ['--default'], undefined, rc).out).toBe('https://ferretry.pages.dev\n');
    });
  });
});
