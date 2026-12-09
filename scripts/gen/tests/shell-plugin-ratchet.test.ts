/**
 * Planted-violation tests for `shell-plugin-ratchet`: the shells (packages/cli, packages/app) gain no new plugin coupling, and
 * the allowlist that holds today's couplings only shrinks.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { contextFor } from '../lib/check.ts';
import type { Finding } from '../lib/graph.ts';
import {
  check as ratchet,
  growthFindings,
  parseAllowlist,
  ratchetFindings,
  stateLiteralIn,
} from '../../validate/shell-plugin-ratchet.ts';
import { type Fixture, fixture } from './fixture.ts';

const made: Fixture[] = [];
afterAll(() => {
  for (const f of made) f.dispose();
});
const ws = (): Fixture => {
  const f = fixture([
    { id: 'alpha', files: { 'app/vite-alpha.ts': 'export const build = 1;\n' } },
    { id: 'terminals' },
    { id: 'gate', core: true },
  ]);
  made.push(f);
  return f;
};
const LIST = 'scripts/validate/shell-plugin-allowlist.d/cli.txt';
const NO_BASE = { base: 'file:/nonexistent/shell-plugin-ratchet' };
const run = async (f: Fixture): Promise<readonly Finding[]> => ratchet.run(contextFor(f.root, NO_BASE));
const messages = (findings: readonly Finding[]): string => findings.map(x => `${x.where}: ${x.message}`).join('\n');

const IMPORT = `import '../../plugins/alpha/contract/index.ts';\n`;
const LISTED = 'import packages/cli/src/uses-alpha.ts ../../plugins/alpha/contract/index.ts\n';

describe('shell-plugin-ratchet: imports', () => {
  test('a shell file importing a plugin that is not listed is refused, naming file:line, why and the cut', async () => {
    const f = ws();
    f.write('packages/cli/src/uses-alpha.ts', `export {};\n${IMPORT}`);
    f.write(LIST, '# nothing is allowed\n');
    const found = messages(await run(f));
    expect(found).toContain('packages/cli/src/uses-alpha.ts:2');
    expect(found).toContain('gains a new plugin coupling');
    expect(found).toContain('only through a generated registry');
    expect(found).toContain(
      'docs/standards/three-layer-architecture/index.md#shells-reach-plugins-only-through-generated-registries',
    );
  });

  test('a listed import is quiet, wherever its line moves to', async () => {
    const f = ws();
    f.write('packages/cli/src/uses-alpha.ts', `// a\n// b\n// c\n${IMPORT}`);
    f.write(LIST, LISTED);
    expect(await run(f)).toEqual([]);
  });

  test('removing an allowlisted import without deleting its line is refused, naming the allowlist line', async () => {
    const f = ws();
    f.write('packages/cli/src/uses-alpha.ts', 'export {};\n');
    f.write(LIST, `# header\n${LISTED}`);
    const found = messages(await run(f));
    expect(found).toContain(`${LIST}:2`);
    expect(found).toContain('no longer exists: delete this line');
  });

  test('an import from a generated/ area is allowed with no list line', async () => {
    const f = ws();
    f.write('packages/cli/src/generated/agents.ts', IMPORT);
    f.write(LIST, '');
    expect(await run(f)).toEqual([]);
  });

  test("a shell's own tests are not read (they follow their code)", async () => {
    const f = ws();
    f.write('packages/cli/tests/unit/uses-alpha.test.ts', IMPORT);
    f.write(LIST, '');
    expect(messages(await run(f))).not.toContain('uses-alpha.test.ts');
  });

  test('counts are exact: a second import of the same specifier needs its own line', async () => {
    const f = ws();
    f.write('packages/cli/src/uses-alpha.ts', `${IMPORT}export {};\n${IMPORT}`);
    f.write(LIST, LISTED);
    const found = messages(await run(f));
    expect(found).toContain('packages/cli/src/uses-alpha.ts:3');
    expect(found).not.toContain('uses-alpha.ts:1');
    f.write(LIST, `${LISTED}${LISTED}`);
    expect(await run(f)).toEqual([]);
  });

  test('a missing allowlist refuses every coupling', async () => {
    const f = ws();
    f.write('packages/cli/src/uses-alpha.ts', IMPORT);
    expect(messages(await run(f))).toContain(`${LIST} does not exist`);
  });
});

describe('shell-plugin-ratchet: state paths, scripts and dependencies', () => {
  test('a literal that spells a subsystem state folder is refused; comments and unknown ids are not', async () => {
    const f = ws();
    f.write(
      'packages/cli/src/paths.ts',
      [
        '// reads state/terminals/tmux.sock',
        "export const sock = 'state/terminals/tmux.sock';",
        "export const token = join(home, 'state', 'gate', 'admin-token');",
        "export const root = internalRootFolder('alpha', 'x');",
        "export const other = 'state/unknown/x';",
      ].join('\n'),
    );
    f.write(LIST, '');
    const found = messages(await run(f));
    expect(found).toContain('packages/cli/src/paths.ts:2');
    expect(found).toContain('packages/cli/src/paths.ts:3');
    expect(found).toContain('packages/cli/src/paths.ts:4');
    expect(found).not.toContain('paths.ts:1');
    expect(found).not.toContain('paths.ts:5');
  });

  test('stateLiteralIn reads the three spellings and skips comment lines', () => {
    const ids = ['logins', 'gate'];
    expect(stateLiteralIn("join(home, 'state', 'gate', 'x')", ids)).toBe('gate');
    expect(stateLiteralIn("internalRootFolder('logins', 'credentials')", ids)).toBe('logins');
    expect(stateLiteralIn('`${home}/state/logins/credentials`', ids)).toBe('logins');
    expect(stateLiteralIn(' * `<home>/state/logins/x`', ids)).toBeUndefined();
    expect(stateLiteralIn("const s = 'state'", ids)).toBeUndefined();
  });

  test('a plugin dependency and a script naming plugins/ are refused until listed, and then must stay', async () => {
    const f = ws();
    f.write(
      'packages/cli/package.json',
      JSON.stringify({
        name: 'fixture-cli',
        bin: { fx: './bin.ts' },
        dependencies: { '@ferretry/plugin-alpha': 'workspace:*', zod: '1' },
        scripts: { build: 'bun run --cwd ../plugins/alpha publish', test: 'bun test' },
      }),
    );
    f.write(LIST, '');
    const found = messages(await run(f));
    expect(found).toContain('dep @ferretry/plugin-alpha');
    expect(found).toContain('script build');
    expect(found).not.toContain('script test');
    expect(found).not.toContain('dep zod');
    f.write(LIST, 'dep packages/cli/package.json @ferretry/plugin-alpha\nscript packages/cli/package.json build\n');
    expect(await run(f)).toEqual([]);
  });
});

describe('shell-plugin-ratchet: the list only shrinks', () => {
  test('a line the base does not list is refused, so a new coupling cannot be fixed by listing it', () => {
    const base = 'import a.ts x\n';
    const now = 'import a.ts x\nimport b.ts y\n';
    const found = growthFindings('cli', now, base, 'origin/base');
    expect(found).toHaveLength(1);
    expect(found[0]?.where).toBe(`${LIST}:2`);
    expect(found[0]?.message).toContain('only shrinks');
    expect(growthFindings('cli', base, now, 'origin/base')).toEqual([]);
  });

  test('a base that does not hold the file proves nothing (the first landing)', () => {
    expect(growthFindings('cli', 'import a.ts x\n', undefined, 'origin/base')).toEqual([]);
  });

  test('against a real git base, listing a new import is refused and removing one is not', async () => {
    const f = ws();
    f.write('packages/cli/src/uses-alpha.ts', IMPORT);
    f.write(LIST, LISTED);
    const git = (...args: string[]): void => {
      const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
        cwd: f.root,
        encoding: 'utf8',
      });
      expect(r.status).toBe(0);
    };
    git('init', '-q', '-b', 'base');
    git('add', LIST);
    git('commit', '-q', '-m', 'base');
    const at = (base: string) => ratchet.run(contextFor(f.root, { base }));
    expect(await at('base')).toEqual([]);
    f.write('packages/cli/src/also.ts', `import '../../plugins/alpha/app/vite-alpha.ts';\n`);
    f.write(LIST, `${LISTED}import packages/cli/src/also.ts ../../plugins/alpha/app/vite-alpha.ts\n`);
    expect(messages(await at('base'))).toContain('only shrinks');
    f.write('packages/cli/src/uses-alpha.ts', 'export {};\n');
    f.write('packages/cli/src/also.ts', 'export {};\n');
    f.write(LIST, '');
    expect(await at('base')).toEqual([]);
  });
});

describe('shell-plugin-ratchet: the allowlist format', () => {
  test('blank and # lines are skipped; a malformed line is refused with its line number', () => {
    expect(parseAllowlist('# c\n\nimport a.ts x\nnope\ndep p.json\n').bad).toEqual([4, 5]);
    expect(ratchetFindings('cli', [], 'nope\n')[0]?.where).toBe(`${LIST}:1`);
  });
});
