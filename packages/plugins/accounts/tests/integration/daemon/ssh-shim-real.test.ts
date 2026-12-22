import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { BoundProgram } from '@ferretry/kernel/contract';
import { shellWord } from '../../../cli/ssh-plan.ts';
import { sshShimScript } from '../../../daemon/lib/ssh-keys/shim.ts';

/** The shim as a real shell runs it: a real script, a real `exec`, a real link. What it asks of the plan is the unit tier's. */
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const tmp = (): string => {
  const folder = mkdtempSync(`${tmpdir()}/ssh-shim-`);
  folders.push(folder);
  return folder;
};

/** A client as the kernel binds it: the program and the identity check that must print `expected`. */
const bound = (program: string, expected = 'ferretry-client'): BoundProgram => ({
  program,
  check: { argv: ['/bin/echo', 'ferretry-client'], expected },
  verify: async () => true,
});

/** A fake `fy` whose `ssh-plan` prints `plan` (a line of single-quoted words) or refuses with `refusal`. */
function fakeClient(dir: string, plan: string, refusal?: string): string {
  const path = `${dir}/fy`;
  writeFileSync(
    path,
    `#!/bin/sh\n${refusal === undefined ? `printf '%s\\n' ${shellWord(plan)}` : `printf '%s\\n' ${shellWord(refusal)} >&2; exit 1`}\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

function runShim(dir: string, client: BoundProgram, args: string[]) {
  const shim = `${dir}/ssh`;
  writeFileSync(shim, sshShimScript(client));
  chmodSync(shim, 0o755);
  return spawnSync(shim, args, { encoding: 'utf8' });
}

describe('the ssh shim, run for real', () => {
  test('execs exactly the program the plan names, with the plan’s words (spaces, quotes and all) as separate arguments', () => {
    const dir = tmp();
    const client = bound(fakeClient(dir, `'/bin/echo' 'a b' 'it'\\''s' '$(touch ${dir}/pwned)'`));
    const ran = runShim(dir, client, ['deploy@box']);
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe(`a b it's $(touch ${dir}/pwned)\n`);
    expect(Bun.file(`${dir}/pwned`).size).toBe(0);
  });

  test('a refusal is the plan’s sentence on stderr and exit 1, and nothing runs', () => {
    const dir = tmp();
    const client = bound(fakeClient(dir, '', 'Using an SSH key for deploy@box is set to Never for ferrets.'));
    const ran = runShim(dir, client, ['deploy@box']);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('set to Never');
    expect(ran.stdout).toBe('');
  });

  test('a client that is not the one that was bound is never asked', () => {
    const dir = tmp();
    const ran = runShim(dir, bound(fakeClient(dir, `'/bin/echo' hi`), 'something-else'), ['x']);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('Ferretry client unavailable');
  });

  test('a client that is a link is never asked', () => {
    const dir = tmp();
    const real = fakeClient(dir, `'/bin/echo' hi`);
    spawnSync('ln', ['-s', real, `${dir}/fy-link`]);
    const ran = runShim(dir, bound(`${dir}/fy-link`), ['x']);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('Ferretry client unavailable');
  });
});
