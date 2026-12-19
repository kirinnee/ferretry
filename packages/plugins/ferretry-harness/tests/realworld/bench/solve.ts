// What a good model does to the wordstat repo, as a program: `bun solve.ts <repo> [wrong]`. The fake provider's one tool
// call runs it through the agent's real bash tool, so the file edit happens through the real agent, in either mode.
// `wrong` leaves the repo untouched, so the pass/fail judge is proven able to say no.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Adds `--json` to cli.ts and a test for it; a `wrong` answer changes nothing. */
export function solve(dir: string, wrong: boolean): void {
  if (wrong) return;
  const file = join(dir, 'cli.ts');
  const source = readFileSync(file, 'utf8').replace(
    "  return render(count(readFileSync(file, 'utf8')));",
    "  const stats = count(readFileSync(file, 'utf8'));\n  return argv.includes('--json') ? JSON.stringify(stats) : render(stats);",
  );
  writeFileSync(file, source);
  writeFileSync(
    join(dir, 'json.test.ts'),
    "import { expect, test } from 'bun:test';\nimport { main } from './cli.ts';\n\ntest('--json', () => {\n  expect(JSON.parse(main(['cli.test.ts', '--json']))).toHaveProperty('words');\n});\n",
  );
}

if (import.meta.main) solve(process.argv[2] ?? process.cwd(), process.argv[3] === 'wrong');
