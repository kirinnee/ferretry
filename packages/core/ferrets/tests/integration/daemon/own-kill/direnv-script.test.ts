import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownDirenvScript } from '../../../../daemon/lib/own-kill/direnv-script.ts';

/** Ferretry's own `direnv` for a ferret, run as a file on a made-up PATH; the real one is a stand-in that prints what it was given. */
let root: string;
let ours: string;
let theirs: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "fy-direnv it's-"));
  ours = join(root, 'ours');
  theirs = join(root, 'their own');
  for (const folder of [ours, theirs]) mkdirSync(folder);
  writeFileSync(join(ours, 'direnv'), ownDirenvScript());
  writeFileSync(join(theirs, 'direnv'), '#!/bin/sh\necho "real: $# $* IFS=${#IFS}"\nexit 7\n');
  for (const folder of [ours, theirs]) chmodSync(join(folder, 'direnv'), 0o755);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (line: string, path = `${ours}::/nowhere:${theirs}:/usr/bin:/bin`) => {
  const done = Bun.spawnSync(['/bin/sh', '-c', line], {
    cwd: root,
    env: { PATH: path },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    out: new TextDecoder().decode(done.stdout),
    err: new TextDecoder().decode(done.stderr),
    code: done.exitCode,
  };
};

describe("Ferretry's own direnv", () => {
  for (const line of [
    'direnv allow',
    'direnv permit .',
    'direnv grant',
    'direnv edit',
    'cd / && direnv allow',
    "sh -c 'direnv allow'",
  ])
    test(`${line}: refused, one sentence, the real one is not started`, () => {
      const done = run(line);
      expect({ out: done.out, code: done.code }).toEqual({ out: '', code: 1 });
      expect(done.err).toStartWith('ferretry: direnv ');
      expect(done.err).toEndWith('Ask them to run it in a terminal of their own.\n');
      expect(done.err.split('\n')).toHaveLength(2);
    });

  test('everything else goes to the real one unchanged, with its exit code', () => {
    expect(run('direnv exec . "a  b"')).toEqual({ out: 'real: 3 exec . a  b IFS=3\n', err: '', code: 7 });
    expect(run('direnv')).toEqual({ out: 'real: 0  IFS=3\n', err: '', code: 7 });
    expect(run('direnv deny').out).toBe('real: 1 deny IFS=3\n');
  });

  test('no real one: as a missing program ends', () => {
    expect(run('direnv status', `${ours}:/nowhere`)).toEqual({
      out: '',
      err: 'direnv: command not found\n',
      code: 127,
    });
  });
});
