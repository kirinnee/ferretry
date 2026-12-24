import { afterAll, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** The script resolves its repository from its own location, so each test runs a COPY inside a throwaway tree. */
const here = import.meta.dir;
const root = join(here, '../..');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** Ferretry 5's one hosted app, and version 4's address, which no 5.x build may name. */
const DEFAULT = 'https://ferretry-v5.pages.dev';
const VERSION_4 = 'https://ferretry.pages.dev';

const newPem = (): string =>
  generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();

function tree(options: { readonly defaultKey?: string; readonly tryKey?: string } = {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'hosted-app-origin-'));
  scratch.push(directory);
  for (const file of ['scripts/ci/hosted-app-origin.sh', 'packages/core/kernel/contract/hosted-app.ts']) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    copyFileSync(join(root, file), join(directory, file));
  }
  chmodSync(join(directory, 'scripts/ci/hosted-app-origin.sh'), 0o755);
  mkdirSync(join(directory, 'packages/app'), { recursive: true });
  const keyFile = join(directory, 'packages/app/release-signing-key.pub');
  if (options.defaultKey === undefined) copyFileSync(join(root, 'packages/app/release-signing-key.pub'), keyFile);
  else writeFileSync(keyFile, options.defaultKey);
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
    expect(direct.stdout.toString()).toBe(`${DEFAULT}\n`);
  });

  test('unset or blank is the default app: its origin, its key and BOTH defines (never nothing)', () => {
    const pem = newPem();
    const directory = tree({ defaultKey: pem });
    for (const origin of [undefined, '', '  ']) {
      expect(run(directory, [], origin).out).toBe(`${DEFAULT}\n`);
      expect(run(directory, ['--key-file'], origin).out).toBe(`${directory}/packages/app/release-signing-key.pub\n`);
      expect(run(directory, ['--next-key-file'], origin).out).toBe(
        `${directory}/packages/app/release-signing-key.next.pub\n`,
      );
      const defines = run(directory, ['--defines'], origin).out.trimEnd().split('\n');
      expect(defines).toHaveLength(2);
      expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${DEFAULT}"`);
      expect(JSON.parse(defines[1]!.slice('__FY_HOSTED_APP_RELEASE_KEY__='.length))).toBe(pem);
    }
  });

  test('naming the default origin explicitly is the same build', () => {
    const directory = tree();
    expect(run(directory, ['--defines'], DEFAULT).out).toBe(run(directory, ['--defines']).out);
  });

  test("version 4's address is on no list: a 5.x build never names it, in any mode", () => {
    const directory = tree();
    for (const mode of [[], ['--key-file'], ['--next-key-file'], ['--defines'], ['--try-instance']]) {
      const result = run(directory, mode, VERSION_4);
      expect(result.status).toBe(1);
      expect(result.out).toBe('');
      expect(result.err).toContain('no release signing key is known for the hosted app origin');
    }
    for (const mode of [[], ['--defines']]) expect(run(directory, mode).out).not.toContain('//ferretry.pages.dev');
  });

  test("the default app's key file is required: a missing one is an error, not a silent skip", () => {
    const directory = tree();
    rmSync(join(directory, 'packages/app/release-signing-key.pub'));
    const result = run(directory, ['--defines']);
    expect(result.status).toBe(1);
    expect(result.out).toBe('');
    expect(result.err).toContain('is missing');
  });

  test('define generation refuses malformed or wrong-algorithm selected keys before emitting defines', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey;
    const privatePem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    for (const pem of ['dummy malformed PEM', '', rsa.export({ type: 'spki', format: 'pem' }).toString(), privatePem]) {
      const result = run(tree({ defaultKey: pem }), ['--defines']);
      expect(result.status).toBe(1);
      expect(result.out).toBe('');
      expect(result.err).toContain('must be a valid Ed25519 public key');
      expect(result.err).not.toContain('dummy malformed PEM');
    }
  });

  test('a try app (one per pull request) has the try key file, its own next-key file and daemon defines', () => {
    const pem = newPem();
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

  test('a try app with no committed key still sets the origin and says the key is missing', () => {
    const result = run(tree(), ['--defines'], 'https://try-pr-5.ferretry-try.pages.dev');
    expect(result.status).toBe(0);
    expect(result.out).toBe('__FY_HOSTED_APP_ORIGIN__="https://try-pr-5.ferretry-try.pages.dev"\n');
    expect(result.err).toContain('is not committed yet');
  });

  test('the default and try origins map to two different keys (the allowlist is explicit)', () => {
    const directory = tree({ tryKey: 't' });
    const keys = ['', 'https://try-pr-7.ferretry-try.pages.dev'].map(
      origin => run(directory, ['--key-file'], origin).out,
    );
    expect(new Set(keys).size).toBe(2);
  });

  test('any origin that is on no allowlist is refused by every mode (it never falls back to another key)', () => {
    const directory = tree({ tryKey: 't' });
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

  test('anything but a plain https origin is refused before it can become a link', () => {
    const directory = tree();
    for (const bad of [
      `http://${DEFAULT.slice('https://'.length)}`,
      `${DEFAULT}/pair`,
      `${DEFAULT}?x=1`,
      `https://u:p@${DEFAULT.slice('https://'.length)}`,
      DEFAULT.slice('https://'.length),
      "https://x.dev';rm -rf /",
    ]) {
      const result = run(directory, [], bad);
      expect(result.status).toBe(1);
      expect(result.out).toBe('');
      expect(result.err).toContain('FY_HOSTED_APP_ORIGIN must be a plain https origin');
    }
  });

  test('--default ignores the switch', () => {
    expect(run(tree(), ['--default'], 'https://try-pr-3.ferretry-try.pages.dev').out).toBe(`${DEFAULT}\n`);
  });

  test('an unknown mode is a usage error', () => {
    expect(run(tree(), ['--nope']).status).toBe(1);
  });

  describe('the test switch (FY_TRY_INSTANCE): a test build is known by its switch, not by its address', () => {
    const pem = newPem();
    const tryOrigin = 'https://try-pr-3100.ferretry-try.pages.dev';
    const on = { FY_TRY_INSTANCE: '1' };

    test('a try origin WITH the opt-in is a test build: the define is emitted and --try-instance says true', () => {
      const directory = tree({ tryKey: pem });
      expect(run(directory, ['--try-instance'], tryOrigin, on).out).toBe('true\n');
      const defines = run(directory, ['--defines'], tryOrigin, on).out.trimEnd().split('\n');
      expect(defines).toContain('__FY_TRY_INSTANCE__=true');
      expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${tryOrigin}"`);
    });

    test('a try origin WITHOUT the opt-in is an ordinary build: no test define', () => {
      const directory = tree({ tryKey: pem });
      expect(run(directory, ['--try-instance'], tryOrigin).out).toBe('false\n');
      expect(run(directory, ['--defines'], tryOrigin).out).not.toContain('FY_TRY_INSTANCE');
      for (const other of ['0', 'true', '', 'yes']) {
        expect(run(directory, ['--try-instance'], tryOrigin, { FY_TRY_INSTANCE: other }).out).toBe('false\n');
      }
    });

    test('the default address WITH the opt-in AND --preview-test-build is the preview test build: the define is emitted and --try-instance says true', () => {
      const directory = tree();
      expect(run(directory, ['--try-instance', '--preview-test-build'], undefined, on).out).toBe('true\n');
      expect(run(directory, ['--try-instance', '--preview-test-build'], DEFAULT, on).out).toBe('true\n');
      const defines = run(directory, ['--defines', '--preview-test-build'], undefined, on).out.trimEnd().split('\n');
      expect(defines).toHaveLength(3);
      expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${DEFAULT}"`);
      expect(defines).toContain('__FY_TRY_INSTANCE__=true');
    });

    test('the opt-in on the default address WITHOUT --preview-test-build is refused (the environment alone never makes a test build)', () => {
      const directory = tree();
      for (const mode of [[], ['--defines'], ['--try-instance']]) {
        const result = run(directory, mode, undefined, on);
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).toContain('--preview-test-build');
      }
    });

    test('--preview-test-build does not widen anything else: a try origin needs no option, no switch with the option builds nothing', () => {
      const directory = tree({ tryKey: pem });
      expect(run(directory, ['--try-instance'], tryOrigin, on).out).toBe('true\n');
      expect(run(directory, ['--try-instance', '--preview-test-build'], tryOrigin, on).out).toBe('true\n');
      const bare = run(directory, ['--defines', '--preview-test-build']);
      expect(bare.status).toBe(1);
      expect(bare.out).toBe('');
      const wrong = run(directory, ['--defines', '--preview-test-build'], VERSION_4, on);
      expect(wrong.status).toBe(1);
    });

    test('ANY release tag beside the switch is refused, a stable one too, even with --preview-test-build', () => {
      const directory = tree({ tryKey: pem });
      for (const tag of ['v5.1.0', 'v5.0.0', 'v4.1.0', 'v5.0.0-rc.1', 'v5-preview', 'nightly']) {
        for (const mode of [['--defines'], ['--defines', '--preview-test-build'], ['--try-instance']]) {
          const result = run(directory, mode, undefined, { ...on, FY_RELEASE_TAG: tag });
          expect(result.status).toBe(1);
          expect(result.out).toBe('');
        }
        const onTry = run(directory, ['--defines'], tryOrigin, { ...on, FY_RELEASE_TAG: tag });
        expect(onTry.status).toBe(1);
      }
      expect(run(directory, ['--defines'], undefined, { FY_RELEASE_TAG: 'v5.1.0' }).out).not.toContain(
        'FY_TRY_INSTANCE',
      );
    });

    test('the SAME address WITHOUT the opt-in is a real build: never a test define', () => {
      const directory = tree();
      for (const origin of [undefined, DEFAULT]) {
        expect(run(directory, ['--try-instance'], origin).out).toBe('false\n');
        expect(run(directory, ['--defines'], origin).out).not.toContain('FY_TRY_INSTANCE');
      }
      for (const other of ['0', 'true', '', 'yes'])
        expect(run(directory, ['--defines'], undefined, { FY_TRY_INSTANCE: other }).out).not.toContain(
          'FY_TRY_INSTANCE',
        );
    });

    test('the opt-in on any other origin is refused, never ignored: nothing is built as a test build by accident', () => {
      const directory = tree({ tryKey: pem });
      for (const mode of [[], ['--defines'], ['--try-instance'], ['--key-file']]) {
        const result = run(directory, mode, VERSION_4, on);
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
      }
    });

    test('--default ignores the opt-in', () => {
      expect(run(tree(), ['--default'], undefined, on).out).toBe(`${DEFAULT}\n`);
    });
  });

  describe('the release-candidate switch (FY_RELEASE_TAG)', () => {
    const rc = { FY_RELEASE_TAG: 'v5.0.0-rc.1' };

    test('a vX.Y.Z-rc.N tag is a REAL build for the default app: origin and key, and never the test switch', () => {
      const directory = tree();
      expect(run(directory, [], undefined, rc).out).toBe(`${DEFAULT}\n`);
      expect(run(directory, ['--try-instance'], undefined, rc).out).toBe('false\n');
      expect(run(directory, ['--key-file'], undefined, rc).out).toBe(
        `${directory}/packages/app/release-signing-key.pub\n`,
      );
      const defines = run(directory, ['--defines'], undefined, rc).out.trimEnd().split('\n');
      expect(defines[0]).toBe(`__FY_HOSTED_APP_ORIGIN__="${DEFAULT}"`);
      expect(defines).toHaveLength(2);
      expect(defines.join('\n')).not.toContain('FY_TRY_INSTANCE');
    });

    test('the rolling preview tag v5-preview is the same REAL build, and only that exact spelling', () => {
      const directory = tree();
      const rolling = { FY_RELEASE_TAG: 'v5-preview' };
      expect(run(directory, [], undefined, rolling).out).toBe(`${DEFAULT}\n`);
      expect(run(directory, ['--try-instance'], undefined, rolling).out).toBe('false\n');
      expect(run(directory, ['--defines'], undefined, rolling).out).not.toContain('FY_TRY_INSTANCE');
      expect(run(directory, [], undefined, { ...rolling, FY_TRY_INSTANCE: '1' }).status).toBe(1);
      for (const tag of ['v5-preview2', 'v5-previews', 'xv5-preview', 'v5-preview\n', 'V5-preview', 'v4-preview']) {
        expect(run(directory, [], undefined, { FY_RELEASE_TAG: tag }).out).toBe(`${DEFAULT}\n`);
      }
    });

    test('naming the default origin as well is the same real build', () => {
      const directory = tree();
      expect(run(directory, ['--try-instance'], DEFAULT, rc).out).toBe('false\n');
      expect(run(directory, ['--defines'], DEFAULT, rc).out).not.toContain('FY_TRY_INSTANCE');
    });

    test('an rc tag with the test opt-in is refused, never built as a test build', () => {
      const directory = tree();
      for (const mode of [[], ['--defines'], ['--try-instance'], ['--key-file']]) {
        const result = run(directory, mode, undefined, { ...rc, FY_TRY_INSTANCE: '1' });
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).toContain('never a test build');
      }
    });

    test('an rc tag with any other explicit origin is refused, never built for the wrong app', () => {
      const directory = tree({ tryKey: newPem() });
      for (const origin of [VERSION_4, 'https://try-pr-3100.ferretry-try.pages.dev']) {
        const result = run(directory, ['--defines'], origin, rc);
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).toContain('is a release candidate');
      }
    });

    test('every other tag spelling, or none, changes nothing: the default app, its two defines, no test switch', () => {
      const directory = tree();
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
        expect(run(directory, [], undefined, extra).out).toBe(`${DEFAULT}\n`);
        expect(run(directory, ['--defines'], undefined, extra).out.trimEnd().split('\n')).toHaveLength(2);
        expect(run(directory, ['--try-instance'], undefined, extra).out).toBe('false\n');
      }
    });

    test('--default ignores the tag like every other switch', () => {
      expect(run(tree(), ['--default'], undefined, rc).out).toBe(`${DEFAULT}\n`);
    });
  });

  describe('--accepted: every address a build accepts, read from ONE line of the source module', () => {
    const declared = 'export const ALSO_ACCEPTED_HOSTED_APP_ORIGINS: readonly string[] = [];';
    /** A tree whose source module declares the list as given (the real line is replaced by `replacement`). */
    function withList(replacement: string): string {
      const directory = tree();
      const file = join(directory, 'packages/core/kernel/contract/hosted-app.ts');
      const text = readFileSync(file, 'utf8');
      if (!text.includes(declared)) throw new Error('the real list declaration is not the one line this test expects');
      writeFileSync(file, text.replace(declared, replacement));
      return directory;
    }
    const list = (entries: string): string =>
      `export const ALSO_ACCEPTED_HOSTED_APP_ORIGINS: readonly string[] = [${entries}];`;

    test('the real module: the main address alone (the list is empty today)', () => {
      expect(run(tree(), ['--accepted']).out).toBe(`${DEFAULT}\n`);
    });

    test('a list of plain origins: the main address first, then each one, a repeat of the main one once', () => {
      const directory = withList(
        list(`'https://second.example.test', 'https://third.example.test:8443', '${DEFAULT}'`),
      );
      expect(run(directory, ['--accepted']).out).toBe(
        `${DEFAULT}\nhttps://second.example.test\nhttps://third.example.test:8443\n`,
      );
    });

    test('a list the formatter broke over several lines FAILS: the second address must not silently drop out of the check', () => {
      const directory = withList(
        `export const ALSO_ACCEPTED_HOSTED_APP_ORIGINS: readonly string[] = [\n  'https://second.example.test',\n];`,
      );
      const result = run(directory, ['--accepted']);
      expect(result.status).toBe(1);
      expect(result.out).toBe('');
      expect(result.err).toContain('ONE line');
    });

    test('a declaration that is not found FAILS', () => {
      const result = run(withList('export const SOMETHING_ELSE: readonly string[] = [];'), ['--accepted']);
      expect(result.status).toBe(1);
      expect(result.out).toBe('');
    });

    test('an entry that is not a plain https origin, or not single-quoted, FAILS and prints no half list', () => {
      for (const entries of [
        "'https://second.example.test', 'http://insecure.example.test'",
        "'https://second.example.test/path'",
        '\'https://second.example.test\', "https://double.example.test"',
        "'https://second.example.test', someConstant",
      ]) {
        const result = run(withList(list(entries)), ['--accepted']);
        expect(result.status).toBe(1);
        expect(result.out).toBe('');
      }
    });
  });
});
