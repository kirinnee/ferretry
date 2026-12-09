// The throwaway repo of the benchmark: a 40-line CLI, the task, and the HIDDEN test that decides pass/fail.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { maskValues } from './mask.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TASK_PROMPT = 'Add a --json flag to this CLI and a test for it; run the tests.';

/** 40 lines: `wordstat <file>` prints line/word/char counts as text. The agent adds `--json`. */
const CLI_SOURCE = `#!/usr/bin/env bun
// wordstat: count lines, words and characters of a file.
import { readFileSync } from 'node:fs';

export interface Stats {
  readonly lines: number;
  readonly words: number;
  readonly chars: number;
}

export function count(text: string): Stats {
  const lines = text === '' ? 0 : text.split('\\n').length - (text.endsWith('\\n') ? 1 : 0);
  const words = text.split(/\\s+/).filter(word => word !== '').length;
  return { lines, words, chars: text.length };
}

export function render(stats: Stats): string {
  return \`lines: \${stats.lines}\\nwords: \${stats.words}\\nchars: \${stats.chars}\`;
}

export function main(argv: readonly string[]): string {
  const args = argv.filter(arg => !arg.startsWith('--'));
  const file = args[0];
  if (file === undefined) throw new Error('usage: wordstat <file>');
  return render(count(readFileSync(file, 'utf8')));
}

if (import.meta.main) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
`;

const VISIBLE_TEST = `import { expect, test } from 'bun:test';
import { count } from './cli.ts';

test('count', () => {
  expect(count('a b\\nc\\n')).toEqual({ lines: 2, words: 3, chars: 6 });
});
`;

/** Written AFTER the agent finishes, so the agent never sees it. It drives the CLI as a process. */
const HIDDEN_TEST = `import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The input lives in the repo itself, so removing the repo removes it too.
const file = join(import.meta.dir, 'hidden-input.txt');
writeFileSync(file, 'one two\\nthree\\n');
const run = (...args: string[]) => Bun.spawnSync(['bun', join(import.meta.dir, 'cli.ts'), ...args]);

test('--json prints one JSON object with the three counts', () => {
  for (const args of [[file, '--json'], ['--json', file]]) {
    const out = run(...args);
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout.toString())).toEqual({ lines: 2, words: 3, chars: 14 });
  }
});

test('without the flag the text output is unchanged', () => {
  expect(run(file).stdout.toString().trim()).toBe('lines: 2\\nwords: 3\\nchars: 14');
});
`;

const HIDDEN_TEST_NAME = 'hidden.test.ts';

export async function createThrowawayRepo(parent: string = tmpdir()): Promise<string> {
  const dir = await mkdtemp(join(parent, 'fyh-bench-'));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'cli.ts'), CLI_SOURCE);
  await writeFile(join(dir, 'cli.test.ts'), VISIBLE_TEST);
  await writeFile(join(dir, 'package.json'), '{"name":"wordstat","private":true,"type":"module"}\n');
  return dir;
}

/** The only variables the judge's `bun test` starts with: the agent's repo may run code, and none of it needs a key. */
const JUDGE_ENV = ['PATH', 'LANG'] as const;

/**
 * Writes the hidden test and runs it, plus the repo's own tests. Pass = both green. The tests run with a minimal
 * environment (no forwarded variable), and `secrets` (values the agent was given) are hidden in the output tail.
 */
export async function judge(
  repo: string,
  secrets: readonly string[] = [],
): Promise<{ readonly pass: boolean; readonly detail: string }> {
  await writeFile(join(repo, HIDDEN_TEST_NAME), HIDDEN_TEST);
  const env: Record<string, string> = { HOME: repo, TMPDIR: tmpdir() };
  for (const name of JUDGE_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  const child = Bun.spawn(['bun', 'test'], { cwd: repo, env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { pass: code === 0, detail: maskValues(`${out}${err}`, secrets).slice(-1500) };
}
