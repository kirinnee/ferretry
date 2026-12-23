import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The gate evaluates real Nix shells, which is seconds each: it lives in its own file so neither file passes the 30 s a test file may take.
const repository = join(import.meta.dir, '../..');
const owner = 'scripts/local/devshell-source.sh';
const gate = join(repository, 'scripts/validate/devshell-inputs.sh');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

// A case that evaluates a flake is a few seconds of Nix, not a unit of work for bun's default 5 s.
const EVALUATION_MS = 120_000;

const sh = (cwd: string, script: string) => {
  const result = Bun.spawnSync(['bash', '-c', script], { cwd });
  return { status: result.exitCode, out: result.stdout.toString().trim(), err: result.stderr.toString() };
};

describe('scripts/validate/devshell-inputs.sh', () => {
  /** A copy of the real flake, nix/ and scripts, as a git checkout. */
  function flakeCheckout(): string {
    const directory = mkdtempSync(join(tmpdir(), 'devshell-gate-'));
    scratch.push(directory);
    cpSync(join(repository, 'flake.nix'), join(directory, 'flake.nix'));
    cpSync(join(repository, 'flake.lock'), join(directory, 'flake.lock'));
    cpSync(join(repository, 'nix'), join(directory, 'nix'), { recursive: true });
    mkdirSync(join(directory, 'scripts/local'), { recursive: true });
    mkdirSync(join(directory, 'scripts/validate'), { recursive: true });
    cpSync(join(repository, owner), join(directory, owner));
    cpSync(gate, join(directory, 'scripts/validate/devshell-inputs.sh'));
    return directory;
  }
  const readsOutside = (directory: string, expression: string) => {
    const shells = join(directory, 'nix/shells.nix');
    writeFileSync(
      shells,
      readFileSync(shells, 'utf8').replace('inherit shellHook;', `shellHook = shellHook + ${expression};`),
    );
    expect(sh(directory, 'git init -q . && git add --all').status).toBe(0);
    return Bun.spawnSync(['bash', join(directory, 'scripts/validate/devshell-inputs.sh')], { cwd: directory });
  };

  test(
    'this checkout passes: its input list is complete for every system',
    () => {
      const result = Bun.spawnSync(['bash', gate]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toContain('x86_64-linux');
    },
    EVALUATION_MS,
  );

  test(
    'a nix file that reads a file outside the list is red, naming the list and the file',
    () => {
      const directory = flakeCheckout();
      writeFileSync(join(directory, 'outside.txt'), 'not on the list\n');
      const result = readsOutside(directory, 'builtins.readFile ../outside.txt');
      expect(result.exitCode).toBe(1);
      const err = result.stderr.toString();
      expect(err).toContain('does not evaluate from the small folder');
      expect(err).toContain('outside.txt');
      expect(err).toContain('scripts/local/devshell-source.sh');
    },
    EVALUATION_MS,
  );

  test(
    'a nix file that reads an outside file only if it exists is red as a different derivation',
    () => {
      const directory = flakeCheckout();
      writeFileSync(join(directory, 'optional.txt'), 'present\n');
      const result = readsOutside(directory, '(if builtins.pathExists ../optional.txt then "# present" else "")');
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain('different derivation');
    },
    EVALUATION_MS,
  );
});
