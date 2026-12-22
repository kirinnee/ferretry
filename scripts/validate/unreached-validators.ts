/**
 * Usage: `bun scripts/validate/unreached-validators.ts` (run by `contract-registry.sh`, the a-contract-registry hook).
 *
 * Fails when a non-test `scripts/validate/*.ts` is reached from nothing that runs. A `.sh` gate with no hook is already red
 * (`contract-registry.sh`); a `.ts` one was not, so a gate nobody ran could sit green for ever. A `.ts` file is REACHED when
 * a root names it, or a reached `.ts` file does. The roots are the things that run:
 *   - `scripts/gen/check.ts` (the 5.0 checks, hook a-rebuild-checks);
 *   - every `scripts/validate/*.sh` (each is wired to a hook or to CI by `contract-registry.sh`);
 *   - every `nix/**` file and `knip*.ts` (the devshell, the hooks, the dead-code config).
 * A mention is a path or an import (`validate/name.ts`, `./name'`, `"$(dirname …)/name.ts"`); a comment is not one. Tests are not roots: a file only a test
 * imports is test support, and the few such files are in LEFT_OUT below with the reason. A LEFT_OUT line for a file that is
 * gone, or that is reached, is red too, so the list can only shrink.
 */
import { existsSync, readFileSync } from 'node:fs';

/** The `.ts` gates nothing that runs reaches, on purpose. */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  'release-guards-kit.ts':
    'test support: only the release-guards tests import it (it builds their throwaway repositories)',
};

const NAME = /^scripts\/validate\/([^/]+)\.ts$/u;

/** A validator `.ts` file (not a test). */
export const isValidatorTs = (file: string): boolean => NAME.test(file) && !/\.test\.ts$/u.test(file);

/** The text of a file without its comments (whole lines, and what follows ` // ` or ` # `): a sentence that names a script is not a call to it. */
export const withoutComments = (text: string): string =>
  text
    .split('\n')
    .filter(line => !/^\s*(?:#|\/\/|\/\*|\*)/u.test(line))
    .map(line => line.replace(/\s(?:\/\/|#)\s.*$/u, ''))
    .join('\n');

/** Whether `text` names the validator `name` (without `.ts`) as a path or an import. */
export const mentions = (text: string, name: string): boolean =>
  new RegExp(
    `(?:validate|(?<![\\w.])\\.|[)}"])/${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:\\.ts(?![\\w-])|['"\`])`,
    'u',
  ).test(text);

export interface Verdict {
  readonly reached: ReadonlySet<string>;
  /** Validator `.ts` files nothing reaches and LEFT_OUT does not excuse. */
  readonly unreached: readonly string[];
  /** LEFT_OUT lines that no longer hold: the file is gone, or something reaches it. */
  readonly stale: readonly string[];
}

/**
 * `validators`: every non-test `scripts/validate/*.ts`; `rootTexts`: the texts of the roots; `read`: a validator's own text.
 * Pure, so the rule is tested without a repository.
 */
export const judge = (
  validators: readonly string[],
  rootTexts: readonly string[],
  read: (file: string) => string,
  leftOut: Readonly<Record<string, string>> = LEFT_OUT,
): Verdict => {
  const names = new Map(validators.map(file => [file, NAME.exec(file)?.[1] ?? ''] as const));
  const reached = new Set<string>();
  const queue: string[] = [];
  const scan = (text: string): void => {
    const clean = withoutComments(text);
    for (const [file, name] of names)
      if (!reached.has(file) && mentions(clean, name)) {
        reached.add(file);
        queue.push(file);
      }
  };
  for (const text of rootTexts) scan(text);
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) scan(read(file));
  const base = (file: string): string => file.replace(/^scripts\/validate\//u, '');
  const excused = new Set(Object.keys(leftOut));
  const unreached = validators.filter(file => !reached.has(file) && !excused.has(base(file))).sort();
  const stale = Object.keys(leftOut)
    .filter(name => !validators.includes(`scripts/validate/${name}`) || reached.has(`scripts/validate/${name}`))
    .sort();
  return { reached, unreached, stale };
};

const main = (): number => {
  const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard', '-z'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (listed.exitCode !== 0) {
    console.error(`❌ git ls-files failed: ${listed.stderr.toString().trim()}`);
    return 2;
  }
  const files = listed.stdout
    .toString()
    .split('\0')
    .filter(f => f !== '' && existsSync(f));
  const validators = files.filter(isValidatorTs).sort();
  const roots = files.filter(
    f =>
      f === 'scripts/gen/check.ts' ||
      /^scripts\/validate\/[^/]+\.sh$/u.test(f) ||
      f.startsWith('nix/') ||
      /^knip[^/]*\.ts$/u.test(f),
  );
  if (validators.length === 0 || !roots.includes('scripts/gen/check.ts') || roots.length < 5) {
    console.error('❌ unreached-validators: found no validator or no root to read (run it from the repository)');
    return 2;
  }
  const verdict = judge(
    validators,
    roots.map(f => readFileSync(f, 'utf8')),
    f => readFileSync(f, 'utf8'),
  );
  let status = 0;
  if (verdict.unreached.length > 0) {
    status = 1;
    console.error(
      '❌ a validator .ts file that nothing runs (wire it from a .sh gate, scripts/gen/check.ts or a nix file, or delete it):',
    );
    for (const file of verdict.unreached) console.error(`     ${file}`);
  }
  if (verdict.stale.length > 0) {
    status = 1;
    console.error(
      '❌ LEFT_OUT in scripts/validate/unreached-validators.ts names a file that is gone or is reached now: drop the line:',
    );
    for (const name of verdict.stale) console.error(`     ${name}`);
  }
  if (status === 0)
    console.log(
      `✅ every validator .ts is reached by something that runs (${String(validators.length)} files, ${String(Object.keys(LEFT_OUT).length)} left out on purpose)`,
    );
  return status;
};

if (import.meta.main) process.exit(main());
