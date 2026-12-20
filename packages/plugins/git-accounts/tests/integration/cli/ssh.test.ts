import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGitSsh } from '../../../cli/adapters/ssh.ts';
import type { RefChange } from '../../../cli/push-commands.ts';

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-git-ssh-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A stand-in for `ssh`: a tiny script that records its arguments and exits with a chosen code. No network. */
async function standIn(code: number): Promise<{ program: string; record: string }> {
  const program = join(root, 'fake-ssh');
  const record = join(root, 'argv.txt');
  await writeFile(program, `#!/bin/sh\nprintf '%s\\n' "$@" > '${record}'\nexit ${code}\n`);
  await chmod(program, 0o755);
  return { program, record };
}

test('the real adapter runs the program with the exact arguments and returns its exit code', async () => {
  const { program, record } = await standIn(0);
  const code = await runGitSsh(program, ['-p', '22', 'git@example.invalid', 'git-receive-pack']);
  expect(code).toBe(0);
  expect((await readFile(record, 'utf8')).split('\n').filter(Boolean)).toEqual([
    '-p',
    '22',
    'git@example.invalid',
    'git-receive-pack',
  ]);
});

test('a failing program has its own non-zero exit code passed through unchanged', async () => {
  const { program } = await standIn(7);
  expect(await runGitSsh(program, [])).toBe(7);
});

// ─── a push to a protected ref is stopped before ssh is given a byte ───────────────────────────────────────────────

const OLD = '0'.repeat(40);
const NEW = 'a'.repeat(40);
const enc = new TextEncoder();
const pkt = (payload: string): string => (payload.length + 4).toString(16).padStart(4, '0') + payload;
const command = (ref: string): string => pkt(`${OLD} ${NEW} ${ref}\0report-status`);
const PACK = 'PACK-bytes-that-are-never-looked-at';

/** What git writes to the helper, in the pieces given (a real pipe delivers a push in arbitrary cuts). */
const streamOf = (...pieces: (string | Uint8Array)[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const piece of pieces) controller.enqueue(typeof piece === 'string' ? enc.encode(piece) : piece);
      controller.close();
    },
  });

/** A stand-in `ssh` that writes everything it is given to a file, so a test can see what reached it. */
async function recording(
  body = 'cat > "$1"; exit 0',
): Promise<{ program: string; got: string; read: () => Promise<string> }> {
  const program = join(root, 'recording-ssh');
  const got = join(root, 'stdin.bin');
  await writeFile(program, `#!/bin/sh\n${body}\n`);
  await chmod(program, 0o755);
  return { program, got, read: async () => await readFile(got, 'utf8').catch(() => '') };
}

describe('the helper reads the pushed refs before ssh sends them', () => {
  test('a push that names no protected ref reaches ssh whole, from its first byte, whatever the cuts', async () => {
    const list = `${command('refs/heads/feature')}${command('refs/heads/other')}0000`;
    const whole = `${list}${PACK}`;
    for (const pieces of [
      [whole],
      [...whole].map(char => char),
      [list, PACK],
      [list.slice(0, 9), list.slice(9) + PACK],
    ]) {
      const ssh = await recording();
      const said: string[] = [];
      const code = await runGitSsh(ssh.program, [ssh.got], {
        protect: ['refs/heads/main'],
        input: streamOf(...pieces),
        err: text => said.push(text),
      });
      expect(code).toBe(0);
      expect(await ssh.read()).toBe(whole);
      expect(said).toEqual([]);
    }
  });

  test('a push that names a protected ref is ended with nothing sent, a sentence, and exit 1', async () => {
    const ssh = await recording();
    const said: string[] = [];
    const code = await runGitSsh(ssh.program, [ssh.got], {
      protect: ['refs/heads/main'],
      input: streamOf(command('refs/heads/feature'), command('refs/heads/main'), '0000', PACK),
      err: text => said.push(text),
    });
    expect(code).toBe(1);
    expect(await ssh.read()).toBe('');
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('main is the default branch');
    expect(said[0]).toContain('pull request');
  });

  test('a list that ends or breaks before its terminator asks nothing and sends nothing', async () => {
    for (const pieces of [[command('refs/heads/main')], [command('refs/heads/main'), 'not a pkt-line', PACK]]) {
      const ssh = await recording();
      const asked: RefChange[] = [];
      await runGitSsh(ssh.program, [ssh.got], {
        protect: ['refs/heads/main'],
        input: streamOf(...pieces),
        ask: async change => void asked.push(change),
        err: () => undefined,
      });
      // A yes is spent by being asked about, so a push that is never sent must not ask.
      expect(asked).toEqual([]);
      expect(await ssh.read()).toBe('');
    }
  });

  test('a command list it cannot read is refused with its own sentence, and nothing is sent', async () => {
    const ssh = await recording();
    const said: string[] = [];
    const code = await runGitSsh(ssh.program, [ssh.got], {
      protect: ['refs/heads/main'],
      input: streamOf('not a pkt-line at all', PACK),
      err: text => said.push(text),
    });
    expect(code).toBe(1);
    expect(await ssh.read()).toBe('');
    expect(said[0]).toContain('could not read which branches');
  });

  test('while the default is unknown (createOnly) a push that only creates branches reaches ssh whole', async () => {
    const list = `${command('refs/heads/new-one')}${command('refs/tags/v1')}0000`;
    const ssh = await recording();
    const said: string[] = [];
    const code = await runGitSsh(ssh.program, [ssh.got], {
      createOnly: 'Refused: only new branches.',
      input: streamOf(list, PACK),
      err: text => said.push(text),
    });
    expect(code).toBe(0);
    expect(await ssh.read()).toBe(`${list}${PACK}`);
    expect(said).toEqual([]);
  });

  test('while the default is unknown (createOnly) a push that updates or deletes a ref is ended with the daemon’s sentence', async () => {
    const update = pkt(`${NEW} ${'b'.repeat(40)} refs/heads/existing\0report-status`);
    const remove = pkt(`${NEW} ${OLD} refs/heads/existing\0report-status`);
    // Git takes a command whose ids are BOTH zero as a delete, so it must not pass as a create.
    const removeUnseen = pkt(`${OLD} ${OLD} refs/heads/existing\0report-status`);
    for (const line of [update, remove, removeUnseen]) {
      const ssh = await recording();
      const said: string[] = [];
      const code = await runGitSsh(ssh.program, [ssh.got], {
        createOnly: 'Refused: only new branches. Reconnect the Git account.',
        input: streamOf(command('refs/heads/new-one'), line, '0000', PACK),
        err: text => said.push(text),
      });
      expect(code).toBe(1);
      expect(await ssh.read()).toBe('');
      expect(said).toEqual(['Refused: only new branches. Reconnect the Git account.\n']);
    }
  });

  test('git ending before it named any ref sends ssh nothing', async () => {
    const ssh = await recording();
    const code = await runGitSsh(ssh.program, [ssh.got], {
      protect: ['refs/heads/main'],
      input: streamOf(command('refs/heads/main').slice(0, 20)),
    });
    expect(code).toBe(0);
    expect(await ssh.read()).toBe('');
  });

  test('ssh ending first (a refused login) ends the wait on git and passes its exit code on', async () => {
    const ssh = await recording('exit 255');
    // Git's stream never ends and never sends a ref: only ssh's exit can finish the call.
    const never = new ReadableStream<Uint8Array>({ start() {} });
    expect(await runGitSsh(ssh.program, [], { protect: ['refs/heads/main'], input: never })).toBe(255);
  });

  test('ssh closing its input mid-push never turns into an error: its own exit code is the answer', async () => {
    const ssh = await recording('head -c 4 > /dev/null; sleep 0.2; exit 5');
    const big = new Uint8Array(1024 * 1024).fill(65);
    const code = await runGitSsh(ssh.program, [], {
      protect: ['refs/heads/main'],
      input: streamOf(command('refs/heads/feature') + '0000', big, big, big),
    });
    expect(code).toBe(5);
  });

  test('a failure reading git’s side ends ssh’s input and returns its exit code', async () => {
    const ssh = await recording();
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(command('refs/heads/feature') + '0000'));
        controller.error(new Error('git went away'));
      },
    });
    expect(await runGitSsh(ssh.program, [ssh.got], { protect: ['refs/heads/main'], input: broken })).toBe(0);
  });

  test('with no protected ref the streams are still inherited, as before', async () => {
    const { program, record } = await standIn(0);
    expect(await runGitSsh(program, ['a'], {})).toBe(0);
    expect(await readFile(record, 'utf8')).toBe('a\n');
  });
});

// ─── the same guard in front of a real `git push` (real git, a local bare repository, no network) ──────────────────────

describe('a real git push through the helper', () => {
  const git = (cwd: string, ...args: string[]) =>
    Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });

  /** A bare "remote" and a clone with `main` and a `feature` branch; `git push` reaches the remote only through the helper. */
  async function fixture(protect: readonly string[], createOnly?: string) {
    const remote = join(root, 'remote.git');
    const work = join(root, 'work');
    expect(git(root, 'init', '--bare', '-b', 'main', remote).exitCode).toBe(0);
    expect(git(root, 'init', '-b', 'main', work).exitCode).toBe(0);
    await writeFile(join(work, 'a.txt'), 'one\n');
    git(work, 'add', '.');
    expect(git(work, 'commit', '-m', 'one').exitCode).toBe(0);
    expect(git(work, 'branch', 'feature').exitCode).toBe(0);
    // "ssh": runs the remote command locally, as ssh would on the other end.
    const fake = join(root, 'ssh-here.sh');
    await writeFile(fake, `#!/bin/sh\nPATH="$(git --exec-path):$PATH"\nexport PATH\nshift\nexec sh -c "$1"\n`);
    await chmod(fake, 0o755);
    const helper = join(root, 'helper.ts');
    await writeFile(
      helper,
      `import { runGitSsh } from ${JSON.stringify(join(import.meta.dir, '../../../cli/adapters/ssh.ts'))};\n` +
        `process.exit(await runGitSsh(${JSON.stringify(fake)}, process.argv.slice(2), { protect: ${JSON.stringify(protect)}, createOnly: ${JSON.stringify(createOnly)} }));\n`,
    );
    const ssh = `${process.execPath} ${helper}`;
    const push = (...refspecs: string[]) =>
      Bun.spawnSync(['git', 'push', `ssh://example.invalid${remote}`, ...refspecs], {
        cwd: work,
        env: { ...process.env, GIT_SSH_COMMAND: ssh, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
      });
    const heads = () => git(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads').stdout.toString().trim();
    return { push, heads, work };
  }

  test('a branch goes through; the default branch is refused and the remote never sees it', async () => {
    const { push, heads } = await fixture(['refs/heads/main']);
    const ok = push('feature:refs/heads/feature');
    expect(ok.exitCode).toBe(0);
    expect(heads()).toBe('refs/heads/feature');
    const denied = push('main:refs/heads/main');
    expect(denied.exitCode).not.toBe(0);
    expect(denied.stderr.toString()).toContain('main is the default branch');
    expect(heads()).toBe('refs/heads/feature');
  });

  test('naming the default branch among others, or by deleting it, is refused too, and nothing of the push lands', async () => {
    const { push, heads } = await fixture(['refs/heads/main']);
    expect(push('feature:refs/heads/feature', 'main:refs/heads/main').exitCode).not.toBe(0);
    expect(heads()).toBe('');
    expect(push('feature:refs/heads/feature').exitCode).toBe(0);
    expect(push(':refs/heads/main').exitCode).not.toBe(0);
    expect(heads()).toBe('refs/heads/feature');
  });

  test('with the default unknown, a new branch lands and an update of an existing one is refused before the remote sees it', async () => {
    const { push, heads, work } = await fixture([], 'Refused: only new branches.');
    expect(push('feature:refs/heads/brand-new').exitCode).toBe(0);
    expect(heads()).toBe('refs/heads/brand-new');
    await writeFile(join(work, 'a.txt'), 'two\n');
    git(work, 'commit', '-am', 'two');
    const refused = push('main:refs/heads/brand-new');
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr.toString()).toContain('Refused: only new branches.');
    expect(push(':refs/heads/brand-new').exitCode).not.toBe(0); // a delete is refused too
    expect(heads()).toBe('refs/heads/brand-new');
  });

  test('with nothing protected (a lead holding the grant) the default branch is pushed', async () => {
    const { push, heads } = await fixture([]);
    expect(push('main:refs/heads/main').exitCode).toBe(0);
    expect(heads()).toBe('refs/heads/main');
  });
});

describe('the helper asks about a protected ref before ssh sends a byte', () => {
  const list = `${command('refs/heads/main')}${command('refs/heads/master')}0000`;
  const whole = `${list}${PACK}`;
  const run = async (ask: ((change: RefChange) => Promise<string | undefined>) | undefined) => {
    const ssh = await recording();
    const said: string[] = [];
    const code = await runGitSsh(ssh.program, [ssh.got], {
      protect: ['refs/heads/main', 'refs/heads/master'],
      input: streamOf(whole),
      err: text => said.push(text),
      ...(ask === undefined ? {} : { ask }),
    });
    return { code, sent: await ssh.read(), said: said.join('') };
  };

  test('a yes for every protected ref in the list sends the whole push, each asked once', async () => {
    const asked: string[] = [];
    const answer = await run(async change => {
      asked.push(change.ref);
      return undefined;
    });
    expect(asked).toEqual(['refs/heads/main', 'refs/heads/master']);
    expect(answer).toEqual({ code: 0, sent: whole, said: '' });
  });

  test('one refusal sends nothing and says the daemon’s sentence', async () => {
    const answer = await run(async change => (change.ref === 'refs/heads/master' ? 'Refused: not yet.' : undefined));
    expect(answer).toEqual({ code: 1, sent: '', said: 'Refused: not yet.\n' });
  });

  test('an ask that fails, or a helper with nobody to ask, refuses', async () => {
    const failed = await run(async () => {
      throw new Error('daemon down');
    });
    expect(failed).toMatchObject({ code: 1, sent: '', said: expect.stringContaining('default branch') });
    expect(await run(undefined)).toMatchObject({ code: 1, sent: '' });
  });
});
