import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { BoundProgram } from '@ferretry/kernel/contract';
import { shellWord, sshPlanVerb } from '../../../cli/ssh-plan.ts';
import {
  installSshShim,
  SSH_INSTRUCTION,
  sshShimLaunchParts,
  sshShimScript,
} from '../../../daemon/lib/ssh-keys/shim.ts';
import type { RunFolder } from '../../../contract/ssh-agents.ts';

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

describe('installing the shim and handing it to a ferret', () => {
  const folderOf = (isPrivate: boolean, published: Record<string, string>): RunFolder => ({
    path: '/agent-homes/ssh',
    isPrivate: async () => isPrivate,
    remove: async () => undefined,
    publish: async (name, text, mode) => {
      expect(mode).toBe(0o755);
      published[name] = text;
    },
    emptyDirectory: async () => undefined,
  });

  test('writes the one file in a private folder and answers the folder a PATH starts with', async () => {
    const published: Record<string, string> = {};
    expect(await installSshShim(folderOf(true, published), bound('/usr/bin/fy'))).toBe('/agent-homes/ssh/shims');
    expect(Object.keys(published)).toEqual(['shims/ssh']);
    expect(published['shims/ssh']).toContain('ssh-plan');
  });

  test('a folder that is not private is written to by nobody', async () => {
    const published: Record<string, string> = {};
    expect(await installSshShim(folderOf(false, published), bound('/usr/bin/fy'))).toBeUndefined();
    expect(published).toEqual({});
  });

  test('every launch gets the shim first on PATH and one sentence; no shim means no part, and never a refused launch', async () => {
    const spec = {} as never;
    expect(await sshShimLaunchParts(async () => '/agent-homes/ssh/shims').parts(spec)).toEqual([
      { kind: 'pane-env', plugin: 'accounts', env: {}, pathPrepend: ['/agent-homes/ssh/shims'] },
      { kind: 'instruction', id: 'accounts-ssh', text: SSH_INSTRUCTION },
    ]);
    const none = sshShimLaunchParts(async () => undefined);
    expect(none.required).toBe(false);
    expect(await none.parts(spec)).toEqual([]);
  });
});

describe('fy ssh-plan', () => {
  const run = async (
    answer: unknown,
    args: readonly string[],
    options: Readonly<Record<string, string | boolean>> = {},
  ) => {
    const out: string[] = [];
    const err: string[] = [];
    const calls: unknown[] = [];
    const verb = sshPlanVerb({
      io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
      client: {
        call: async (route: string, options: unknown) => {
          calls.push([route, options]);
          return answer;
        },
      },
    } as never);
    const status = await verb({ args, words: args, options } as never);
    return { status, out: out.join(''), err: err.join(''), calls };
  };

  test('prints one line of quoted words for a run, with the daemon’s argv', async () => {
    const ran = await run({ kind: 'run', program: '/usr/bin/ssh', argv: ['-F', 'none', '-o', "a'b", '--', 'box'] }, [
      '--',
      'deploy@box',
    ]);
    expect(ran.status).toBe(0);
    expect(ran.out).toBe(`'/usr/bin/ssh' '-F' 'none' '-o' 'a'\\''b' '--' 'box'\n`);
    expect(ran.calls).toEqual([['POST /v1/ssh-plan', { body: { argv: ['deploy@box'] } }]]);
  });

  test('prints the words as typed for a pass, so plain ssh is exactly what the ferret asked for', async () => {
    const ran = await run({ kind: 'pass', program: '/usr/bin/ssh' }, ['-v', 'host', 'ls -l']);
    expect(ran.out).toBe(`'/usr/bin/ssh' '-v' 'host' 'ls -l'\n`);
  });

  test.each([
    [{ zz: 'x' }, '--zz'],
    [{ v: true }, '-v'],
    [{ color: false }, '--no-color'],
  ])('refuses an option typed before -- itself, naming it, and asks the daemon nothing: %p', async (options, named) => {
    const ran = await run({ kind: 'pass', program: '/usr/bin/ssh' }, ['--', 'box'], options);
    expect(ran.status).toBe(2);
    expect(ran.err).toContain(`unknown option '${named}'`);
    expect(ran.out).toBe('');
    expect(ran.calls).toEqual([]);
  });

  test('prints a refusal as a sentence on stderr and exits 1', async () => {
    const ran = await run({ kind: 'refused', message: 'I asked the owner.' }, ['--', 'deploy@box']);
    expect(ran.status).toBe(1);
    expect(ran.err).toBe('I asked the owner.\n');
    expect(ran.out).toBe('');
  });

  test('more words than ssh could have been given are refused before the daemon is asked', async () => {
    const ran = await run(
      {},
      Array.from({ length: 600 }, () => 'x'),
    );
    expect(ran.status).toBe(1);
    expect(ran.calls).toEqual([]);
  });
});
