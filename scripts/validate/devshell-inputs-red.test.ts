import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The cases where the gate must be RED. They evaluate real Nix shells (seconds each): see devshell-inputs-gate.test.ts.
const repository = join(import.meta.dir, '../..');
const owner = 'scripts/local/devshell-source.sh';
const gate = join(repository, 'scripts/validate/devshell-inputs.sh');
const EVALUATION_MS = 120_000;
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A copy of the real flake, nix/ and scripts as a git checkout whose shells.nix also reads `expression`; returns the gate's result. */
function gateWhenShellReads(expression: string, files: Readonly<Record<string, string>>) {
  const directory = mkdtempSync(join(tmpdir(), 'devshell-gate-'));
  scratch.push(directory);
  cpSync(join(repository, 'flake.nix'), join(directory, 'flake.nix'));
  cpSync(join(repository, 'flake.lock'), join(directory, 'flake.lock'));
  cpSync(join(repository, 'nix'), join(directory, 'nix'), { recursive: true });
  mkdirSync(join(directory, 'scripts/local'), { recursive: true });
  mkdirSync(join(directory, 'scripts/validate'), { recursive: true });
  cpSync(join(repository, owner), join(directory, owner));
  cpSync(gate, join(directory, 'scripts/validate/devshell-inputs.sh'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(directory, name), content);
  const shells = join(directory, 'nix/shells.nix');
  writeFileSync(
    shells,
    readFileSync(shells, 'utf8').replace('inherit shellHook;', `shellHook = shellHook + ${expression};`),
  );
  const git = Bun.spawnSync(['bash', '-c', 'git init -q . && git add --all'], { cwd: directory });
  expect(git.exitCode).toBe(0);
  return Bun.spawnSync(['bash', join(directory, 'scripts/validate/devshell-inputs.sh')], { cwd: directory });
}

describe('scripts/validate/devshell-inputs.sh is red when', () => {
  test(
    'a nix file reads a file outside the list: it names the list and the file',
    () => {
      const result = gateWhenShellReads('builtins.readFile ../outside.txt', { 'outside.txt': 'not on the list\n' });
      expect(result.exitCode).toBe(1);
      const err = result.stderr.toString();
      expect(err).toContain('does not evaluate from the small folder');
      expect(err).toContain('outside.txt');
      expect(err).toContain('scripts/local/devshell-source.sh');
    },
    EVALUATION_MS,
  );

  test(
    'a nix file reads an outside file only if it exists: a different derivation',
    () => {
      const result = gateWhenShellReads('(if builtins.pathExists ../optional.txt then "# present" else "")', {
        'optional.txt': 'present\n',
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain('different derivation');
    },
    EVALUATION_MS,
  );
});
