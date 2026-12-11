import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = join(import.meta.dir, '../..');
const GATE = 'scripts/validate/integration-fixed-ports.sh';
const ALLOW = 'scripts/validate/integration-fixed-ports.allow';

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { force: true, recursive: true });
});

/** A throwaway git repo holding the gate, an allow list and the planted sources; returns the gate's run. */
const run = (files: Record<string, string>, allow = '') => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-fixed-ports-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'scripts/validate'), { recursive: true });
  copyFileSync(join(root, GATE), join(dir, GATE));
  writeFileSync(join(dir, ALLOW), allow);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  return spawnSync('bash', [join(dir, GATE)], { cwd: dir, encoding: 'utf8' });
};

describe('the integration fixed-port gate', () => {
  test('is clean on this repository', () => {
    const result = spawnSync('bash', [join(root, GATE)], { cwd: root, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  for (const [name, source] of [
    ['a Bun.serve on a literal port', "Bun.serve({ port: 7489, fetch: () => new Response('') });"],
    ['a literal port of the daemon range', "const base = 'http://127.0.0.1:7457';"],
    ['a literal port of the 76xx range', "const seed = { daemonUrl: 'http://127.0.0.1:7617' };"],
    ['a listen on a literal port', "createServer().listen(8123, '127.0.0.1');"],
    ['a Chrome debugging port', "args: ['--remote-debugging-port=9222']"],
    ['a daemon given a port in its environment', "env: { FY_PORT: '7490' }"],
  ] as const)
    for (const tier of ['integration', 'sit'] as const)
      test(`refuses ${name} in the ${tier} tier`, () => {
        const path = `packages/plugins/demo/tests/${tier}/a.test.ts`;
        const result = run({ [path]: `${source}\n` });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(path);
      });

  test('accepts port 0, and a port read back', () => {
    const result = run({
      'packages/plugins/demo/tests/integration/a.test.ts':
        "const server = Bun.serve({ port: 0, fetch: () => new Response('') });\nconst origin = `http://127.0.0.1:${server.port}`;\nargs: ['--remote-debugging-port=0']\n",
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  test('does not read a comment, an id or a unit test', () => {
    const result = run({
      'packages/plugins/demo/tests/integration/a.test.ts':
        "// never 7457\n/** 7431 is a real daemon */\nconst id = '019fab95-c4e0-7682-b561-a028fb700d1f';\n",
      'packages/plugins/demo/tests/unit/b.test.ts': 'const port = 7457;\n',
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  test('lets a file on the allow list hold a string fixture', () => {
    const path = 'packages/plugins/demo/tests/integration/a.test.ts';
    const result = run({ [path]: "const url = 'http://127.0.0.1:7431';\n" }, `${path}\tthe fetcher is a fake\n`);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  test('refuses an allow-list entry whose file holds no fixed port any more', () => {
    const path = 'packages/plugins/demo/tests/integration/a.test.ts';
    const result = run({ [path]: 'const x = 1;\n' }, `${path}\tthe fetcher is a fake\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('delete the line');
  });
});
