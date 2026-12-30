import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * WHEN THE CHECK BUILDS AGAIN (tinyasr-again.sh): never where the files are the base's, always where they are not or it cannot tell. The
 * build itself needs compilers and the network and runs at GitHub; here `rustup`, its first step, is a stand-in that says it was reached.
 */
const root = mkdtempSync(join(tmpdir(), 'fy-tinyasr-again-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const FILES = 'packages/plugins/voice/native/tinyasr';
const origin = join(root, 'origin');
const run = (cwd: string, command: readonly string[], env: Record<string, string> = {}) => {
  const done = Bun.spawnSync([...command], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env },
  });
  return { code: done.exitCode, out: `${done.stdout.toString()}${done.stderr.toString()}` };
};
const git = (cwd: string, ...args: readonly string[]): string => {
  const done = run(cwd, [
    'git',
    '-c',
    'user.name=T',
    '-c',
    'user.email=t@example.invalid',
    '-c',
    'commit.gpgsign=false',
    ...args,
  ]);
  if (done.code !== 0) throw new Error(done.out);
  return done.out.trim();
};
mkdirSync(join(origin, FILES), { recursive: true });
mkdirSync(join(origin, 'scripts/ci'), { recursive: true });
mkdirSync(join(origin, '.github/workflows'), { recursive: true });
cpSync(join(import.meta.dir, 'tinyasr-again.sh'), join(origin, 'scripts/ci/tinyasr-again.sh'));
writeFileSync(join(origin, '.github/workflows/ci.yaml'), 'name: CI\n');
writeFileSync(join(origin, FILES, 'lib.so'), 'as built');
const BUILT = [
  'linux-x64/libtinyasr.so',
  'linux-arm64/libtinyasr.so',
  'darwin-arm64/libtinyasr.dylib',
  'web/tinyasr.wasm',
  'web/tinyasr-relaxed.wasm',
  'LICENSE',
];
const put = (path: string, text: string, mode = 0o644): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
};
for (const built of BUILT) put(join(origin, FILES, built), `source gives ${built}\n`);
/** The build's stand-in: it writes what "the source gives", so only the comparing is real here. */
put(
  join(origin, FILES, 'build.sh'),
  `#!/bin/sh\nfor f in ${BUILT.join(' ')}; do mkdir -p "$1/$(dirname "$f")"; echo "source gives $f" > "$1/$f"; done\n`,
  0o755,
);
writeFileSync(join(origin, 'other.txt'), 'one');
git(origin, 'init', '-q', '-b', 'main');
git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
git(origin, 'config', 'core.fileMode', 'true');
git(origin, 'add', '-A');
git(origin, 'commit', '-q', '-m', 'base');
const base = git(origin, 'rev-parse', 'HEAD');
const bin = join(root, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'rustup'), '#!/bin/sh\necho IT BUILDS\nexit 9\n');
chmodSync(join(bin, 'rustup'), 0o755);
/** Compilers that are there: `rustup` says yes, and `python3 -m venv` makes a folder with a `pip` that says yes. */
const compilers = join(root, 'compilers');
put(join(compilers, 'rustup'), '#!/bin/sh\nexit 0\n', 0o755);
put(
  join(compilers, 'python3'),
  '#!/bin/sh\nmkdir -p "$3/bin"\nprintf \'#!/bin/sh\\nexit 0\\n\' > "$3/bin/pip"\nchmod +x "$3/bin/pip"\n',
  0o755,
);

/** A one-commit checkout of a head that changes one file, as GitHub makes it. */
const check = (changed: string, baseSha: string, ...args: readonly string[]) =>
  checkWith(bin, changed, baseSha, ...args);
const checkWith = (tools: string, changed: string, baseSha: string, ...args: readonly string[]) => {
  const head = mkdtempSync(join(root, 'head-'));
  git(head, 'clone', '-q', '--depth', '1', `file://${origin}`, '.');
  writeFileSync(join(head, changed), 'two');
  git(head, 'add', '-A');
  git(head, 'commit', '-q', '-m', 'head');
  return run(head, ['bash', 'scripts/ci/tinyasr-again.sh', ...args], {
    PATH: `${tools}:${process.env.PATH ?? ''}`,
    TINYASR_BASE_SHA: baseSha,
  });
};

describe('the check that builds TinyASR again', () => {
  test('a change of anything else does not build, and is green', () => {
    const { code, out } = check('other.txt', base);
    expect([code, out]).toEqual([0, expect.stringContaining('not built again') as unknown as string]);
  });

  test.each([
    ['a built file', `${FILES}/lib.so`],
    ['a new file beside them', `${FILES}/more.so`],
    ['its caller', '.github/workflows/ci.yaml'],
  ])('a change of %s builds, and is red unless the build gives the same', (_what, file) => {
    const { code, out } = check(file, base);
    expect([code, out]).toEqual([9, expect.stringContaining('IT BUILDS') as unknown as string]);
  });

  test.each([
    ['no base is named', ''],
    ['the base cannot be read', '0'.repeat(40)],
    ['the base is no commit', '--upload-pack=x'],
  ])('it builds when %s', (_what, sha) => {
    expect(check('other.txt', sha).out).toContain('IT BUILDS');
  });

  test('is green when every file is what the source gives, and names each', () => {
    const { code, out } = checkWith(compilers, 'other.txt', base, '--always');
    expect(code).toBe(0);
    for (const built of BUILT) expect(out).toContain(`✅ ${built}`);
  });

  test.each(BUILT)('is red when %s is not what the source gives', built => {
    const { code, out } = checkWith(compilers, `${FILES}/${built}`, base);
    expect(code).toBe(1);
    expect(out).toContain(`❌ ${FILES}/${built} is not what the source gives`);
    expect(out.split('❌')).toHaveLength(2);
  });

  test('Full Gates always runs it, may not go past its red, and the verdict wants Full Gates', async () => {
    const workflow = Bun.YAML.parse(
      await Bun.file(join(import.meta.dir, '../../.github/workflows/ci.yaml')).text(),
    ) as {
      jobs: Record<string, { needs?: string[]; 'continue-on-error'?: unknown; steps?: Record<string, unknown>[] }>;
    };
    const job = workflow.jobs['full-gates'];
    const steps = (job?.steps ?? []).filter(step => String(step.run ?? '').includes('tinyasr-again.sh'));
    // No `if`, no `continue-on-error`: a step without them runs or the job is red.
    expect(steps.map(step => Object.keys(step).sort())).toEqual([['env', 'name', 'run']]);
    expect(steps[0]?.run).toBe('./scripts/ci/tinyasr-again.sh');
    expect(job?.['continue-on-error']).toBeUndefined();
    const verdicts = Object.values(workflow.jobs).filter(each =>
      (each.steps ?? []).some(step => String(step.run ?? '').includes('full-status.sh verdict')),
    );
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]?.needs).toContain('full-gates');
  });

  test('--always builds whatever the base says', () => {
    expect(check('other.txt', base, '--always').out).toContain('IT BUILDS');
  });
});
