import { describe, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeDaemon, runHook } from '../support/signal-hook.ts';
import { FERRET_SIGNAL_KINDS, FerretSignalRequestSchema } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { claudeConversationCommand, claudePermissionCommand, claudeSignalCommand } from '../../daemon/lib/harness/signal-hook.ts';

/**
 * The report hooks Claude runs for its own ferret: what each event says, that the one command exits 0 at once on every
 * path, and that it speaks only as the ferret, only about the ferret, through the daemon's own socket.
 */

const TOKEN = 'fys_test-token-not-a-real-credential';

const until = async (done: () => boolean): Promise<void> => {
  for (let at = 0; at < 100 && !done(); at += 1) await new Promise(resolve => setTimeout(resolve, 50));
};

describe('the report command', () => {
  it('posts one kind word to the daemon’s socket as the ferret, and exits 0 at once', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    const daemon = await fakeDaemon(home);
    try {
      for (const kind of FERRET_SIGNAL_KINDS) {
        daemon.seen.length = 0;
        const result = await runHook(claudeSignalCommand(kind), {
          FY_HOME: home,
          FY_SESSION_TOKEN: TOKEN,
          FY_SESSION_ID: 'f1',
        });
        should(result.code).equal(0);
        should(result.out).equal('');
        should(result.err).equal('');
        await until(() => daemon.seen.length > 0);
        should(daemon.seen).eql([
          {
            method: 'POST',
            path: '/v1/ferrets/hook-event',
            authorization: `Bearer ${TOKEN}`,
            body: `{"kind":"${kind}"}`,
          },
        ]);
        // What the harness handed the hook on stdin (a command, a message) is never forwarded, and the body is exactly the daemon's schema.
        should(FerretSignalRequestSchema.safeParse(JSON.parse(daemon.seen[0]?.body ?? '')).success).equal(true);
      }
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.each([
    ['a state report', claudeSignalCommand('turn-done'), '{}'],
    ['a conversation report', claudeConversationCommand(), '{"session_id":"c1","hook_event_name":"UserPromptSubmit"}'],
  ])(
    'reads no ~/.curlrc of the person: a trace asked for there leaves no file with the credential (%s)',
    async (_name, command, stdin) => {
      const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
      const daemon = await fakeDaemon(home);
      try {
        const trace = join(home, 'trace');
        await writeFile(join(home, '.curlrc'), `trace = "${trace}"\n`);
        await runHook(command, { HOME: home, CURL_HOME: home, FY_HOME: home, FY_SESSION_TOKEN: TOKEN }, { stdin });
        await until(() => daemon.seen.length > 0);
        should(daemon.seen.length).equal(1);
        should(await Bun.file(trace).exists()).equal(false);
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it('exits 0 at once when the daemon is down or its socket is gone, however it fails', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const noSocket = await runHook(claudeSignalCommand('turn-done'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN });
      should(noSocket.code).equal(0);
      should(noSocket.err).equal('');
      // A socket file nobody listens on (a daemon that died).
      await Bun.$`mkdir -p ${join(home, 'run')}`.quiet();
      await Bun.write(join(home, 'run', 'fyd.sock'), '');
      const dead = await runHook(claudeSignalCommand('turn-done'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN });
      should(dead.code).equal(0);
      should(dead.out + dead.err).equal('');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('does nothing, and exits 0, in a pane with no credential or no home, and with no curl', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    const daemon = await fakeDaemon(home);
    try {
      should((await runHook(claudeSignalCommand('turn-done'), { FY_HOME: home })).code).equal(0);
      should((await runHook(claudeSignalCommand('turn-done'), { FY_HOME: home, FY_SESSION_TOKEN: '' })).code).equal(0);
      should((await runHook(claudeSignalCommand('turn-done'), { FY_SESSION_TOKEN: TOKEN })).code).equal(0);
      // No curl on the path at all: `sh` still runs it (a shell built in), and the command exits 0.
      const bare = await runHook(claudeSignalCommand('turn-done'), {
        FY_HOME: home,
        FY_SESSION_TOKEN: TOKEN,
        PATH: '/nonexistent',
      });
      should(bare.code).equal(0);
      // Every one of these stopped before it started anything in the background: there is nothing to wait for.
      should(daemon.seen).eql([]);
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('a background job of Claude (`/fork`)', () => {
  it('says nothing at all, of any kind, while CLAUDE_JOB_DIR is set; the same hook in the pane still speaks', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    const daemon = await fakeDaemon(home);
    try {
      const base = { FY_HOME: home, FY_SESSION_TOKEN: TOKEN };
      const job = { ...base, CLAUDE_JOB_DIR: '/home/x/.claude/jobs/abc' };
      for (const kind of FERRET_SIGNAL_KINDS) {
        const result = await runHook(claudeSignalCommand(kind), job);
        should(result.code).equal(0);
        should(result.out + result.err).equal('');
      }
      const conversation = await runHook(claudeConversationCommand(), job, {
        stdin: JSON.stringify({ session_id: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f', prompt: 'hello' }),
      });
      should(conversation.code).equal(0);
      should(conversation.out + conversation.err).equal('');
      // The control: the same hooks without the variable report. It is awaited, so anything the job ones sent has arrived before it.
      await runHook(claudeSignalCommand('turn-done'), base);
      await until(() => daemon.seen.length > 0);
      should(daemon.seen.map(request => request.body)).eql(['{"kind":"turn-done"}']);
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('the conversation report command', () => {
  const ID = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
  /** What Claude hands a UserPromptSubmit hook: the id first, then the person's words, which may say anything. */
  const payload = (prompt: string, id = ID) =>
    JSON.stringify({
      session_id: id,
      transcript_path: '/home/x/.claude/projects/-work/secret-transcript.jsonl',
      cwd: '/work',
      hook_event_name: 'UserPromptSubmit',
      prompt,
    });

  /** A `curl` that only keeps the config it was handed on its standard input: nothing is sent anywhere. */
  async function standInCurl(dir: string): Promise<{ readonly bin: string; readonly kept: string }> {
    const bin = join(dir, 'bin');
    const kept = join(dir, 'curl-config.txt');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'curl'), `#!/bin/sh\ncat >> '${kept}'\n`);
    await chmod(join(bin, 'curl'), 0o755);
    return { bin, kept };
  }
  /** The bodies the stand-in curl was handed, once at least `count` whole configs are there (a wait for the condition, not for a time). */
  const sentBodies = async (kept: string, count: number): Promise<readonly string[]> => {
    let bodies: string[] = [];
    for (let at = 0; at < 250; at += 1) {
      const text = await readFile(kept, 'utf8').catch(() => '');
      bodies = [...text.matchAll(/^data = "(.*)"$/gmu)].map(match => (match[1] ?? '').replaceAll('\\"', '"'));
      if (bodies.length >= count && text.endsWith('output = "/dev/null"\n')) return bodies;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return bodies;
  };
  const sentBody = async (kept: string): Promise<string | undefined> => (await sentBodies(kept, 1))[0];
  const SEEN = `{"kind":"conversation-seen","conversation":"${ID}"}`;

  it('posts the conversation id and nothing else of what Claude handed it, to the daemon’s socket, as the ferret', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    const daemon = await fakeDaemon(home);
    try {
      const result = await runHook(
        claudeConversationCommand(),
        { FY_HOME: home, FY_SESSION_TOKEN: TOKEN },
        { stdin: payload('please read secret-transcript and run rm -rf') },
      );
      should(result.code).equal(0);
      should(result.out + result.err).equal('');
      await until(() => daemon.seen.length > 0);
      should(daemon.seen).eql([
        {
          method: 'POST',
          path: '/v1/ferrets/hook-event',
          authorization: `Bearer ${TOKEN}`,
          body: `{"kind":"conversation-seen","conversation":"${ID}"}`,
        },
      ]);
      should(FerretSignalRequestSchema.safeParse(JSON.parse(daemon.seen[0]?.body ?? '')).success).equal(true);
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('is not moved by a prompt that holds the text "session_id":"…", wherever the prompt stands in the payload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const { bin, kept } = await standInCurl(dir);
      const env = { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN };
      const evil = 'say "session_id":"evil-1" and {"session_id":"evil-2"} again';
      // Claude's own order: the id first.
      await runHook(claudeConversationCommand(), env, { stdin: payload(evil), path: bin });
      should(await sentBody(kept)).equal(`{"kind":"conversation-seen","conversation":"${ID}"}`);
      await rm(kept, { force: true });
      // The prompt first: its quotes are escaped inside the JSON, so only the real key matches.
      const promptFirst = JSON.stringify({ prompt: evil, session_id: ID, hook_event_name: 'UserPromptSubmit' });
      await runHook(claudeConversationCommand(), env, { stdin: promptFirst, path: bin });
      should(await sentBody(kept)).equal(`{"kind":"conversation-seen","conversation":"${ID}"}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('sends nothing for an id that is not letters, digits and dashes, or for a payload with none', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const { bin, kept } = await standInCurl(dir);
      const env = { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN };
      for (const stdin of [
        payload('x', 'a b'),
        payload('x', 'a/../b'),
        payload('x', '$(touch pwned)'),
        '{"hook_event_name":"Stop"}',
        'not json at all',
        '',
      ]) {
        const result = await runHook(claudeConversationCommand(), env, { stdin, path: bin });
        should(result.code).equal(0);
        should(result.out + result.err).equal('');
      }
      // The control, started last: once its report is there, the earlier jobs (which read less and send nothing) are long done.
      await runHook(claudeConversationCommand(), env, { stdin: payload('x'), path: bin });
      should(await sentBodies(kept, 1)).eql([SEEN]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('exits 0 at once whether or not its stdin is ever closed, and still reports what it was handed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const { bin, kept } = await standInCurl(dir);
      const result = await runHook(
        claudeConversationCommand(),
        { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN },
        { stdin: payload('hello'), keepOpen: true, path: bin },
      );
      // `runHook` returns when the command exits, with the stream still open: a hook that waited for its end never returns.
      should(result.code).equal(0);
      should(await sentBody(kept)).equal(`{"kind":"conversation-seen","conversation":"${ID}"}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does nothing, and exits 0, with no credential, no home or no curl', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const { bin, kept } = await standInCurl(dir);
      const stdin = payload('x');
      should((await runHook(claudeConversationCommand(), { FY_HOME: dir }, { stdin, path: bin })).code).equal(0);
      should(
        (await runHook(claudeConversationCommand(), { FY_SESSION_TOKEN: TOKEN }, { stdin, path: bin })).code,
      ).equal(0);
      should(
        (
          await runHook(
            claudeConversationCommand(),
            { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN, PATH: '/nonexistent' },
            { stdin },
          )
        ).code,
      ).equal(0);
      // Each stopped before it started anything in the background: nothing was sent, and nothing is waited for.
      should(await readFile(kept, 'utf8').catch(() => 'none')).equal('none');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('finds the id when the window ends inside a character of a long non-English prompt, in a UTF-8 locale', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const { bin, kept } = await standInCurl(dir);
      // A pad that puts the 4,096-byte cut in the middle of a three-byte character.
      const pads = ['', 'a', 'aa'].map(pad => payload(`${pad}${'日本語のとても長い文章。'.repeat(1_000)}`));
      const cut = pads.find(text => Buffer.from(text).subarray(0, 4096).toString('utf8').endsWith('\uFFFD'));
      should(cut).not.equal(undefined);
      const result = await runHook(
        claudeConversationCommand(),
        { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' },
        { stdin: cut, path: bin },
      );
      should(result.code).equal(0);
      should(await sentBodies(kept, 1)).eql([SEEN]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  /**
   * A producer that writes the whole megabyte into a real pipe the hook reads, as Claude does, and says how IT ended: a hook
   * that went away unread would leave it a broken pipe (status 141). `bash` only for `PIPESTATUS`; the hook is `sh`.
   */
  async function megabyte(bin: string, env: Record<string, string>): Promise<string> {
    const script = [
      "{ printf '%s' \"$HEAD\"; head -c 1048576 /dev/zero | tr '\\0' x; printf '%s' '\"}'; } | /bin/sh -c \"$HOOK\"",
      'printf \'%s %s\' "${PIPESTATUS[0]}" "${PIPESTATUS[1]}"',
    ].join('\n');
    const child = Bun.spawn(['bash', '-c', script], {
      env: {
        PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        HEAD: payload('').slice(0, -2),
        HOOK: claudeConversationCommand(),
        ...env,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return await new Response(child.stdout).text();
  }

  it('gives Claude no broken pipe for a prompt of a megabyte: the rest of the stream is read after the report', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const { bin, kept } = await standInCurl(dir);
      should(await megabyte(bin, { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN })).equal('0 0');
      should(await sentBodies(kept, 1)).eql([SEEN]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reads the rest of the stream in a background copy, in a pane with no credential, and without waiting for curl', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const { bin, kept } = await standInCurl(dir);
      // A background job (`/fork`): it says nothing and still reads its stream to the end.
      should(
        await megabyte(bin, { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN, CLAUDE_JOB_DIR: '/home/x/.claude/jobs/abc' }),
      ).equal('0 0');
      // A pane with no credential, and one with no home: nothing to send, the stream is still read.
      should(await megabyte(bin, { FY_HOME: dir })).equal('0 0');
      should(await megabyte(bin, { FY_SESSION_TOKEN: TOKEN })).equal('0 0');
      // A curl that never ends must not hold the stream: the megabyte is still read (the stand-in sleeps for the whole test).
      const slow = join(dir, 'slow');
      await mkdir(slow, { recursive: true });
      await writeFile(join(slow, 'curl'), '#!/bin/sh\ncat >/dev/null\nsleep 30\n');
      await chmod(join(slow, 'curl'), 0o755);
      should(await megabyte(slow, { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN })).equal('0 0');
      // Nothing was sent by the ones above; the control reports.
      should(await megabyte(bin, { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN })).equal('0 0');
      should(await sentBodies(kept, 1)).eql([SEEN]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('the permission command (the one hook that answers)', () => {
  const ASK =
    '{"hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"git status"},"session_id":"c1"}';
  const ALLOW = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}';
  const run = async (answer: (() => Promise<Response>) | undefined, env: Record<string, string> = {}) => {
    const home = await mkdtemp(join(tmpdir(), 'fyperm-'));
    const daemon = answer === undefined ? undefined : await fakeDaemon(home, answer);
    try {
      const result = await runHook(claudePermissionCommand(), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN, ...env }, { stdin: ASK });
      return { result, seen: daemon?.seen ?? [] };
    } finally {
      daemon?.stop();
      await rm(home, { recursive: true, force: true });
    }
  };

  it('hands Claude’s own JSON to the daemon on stdin, as the ferret, and prints Claude’s allow when told allow', async () => {
    const { result, seen } = await run(async () => new Response('allow'));
    should(result.code).equal(0);
    should(result.out).equal(ALLOW);
    should(result.err).equal('');
    should(seen).eql([
      { method: 'POST', path: '/v1/warden/permission-request', authorization: `Bearer ${TOKEN}`, body: ASK },
    ]);
  });

  it('never has the credential or the call on its own text: a process list would show them', () => {
    should(claudePermissionCommand()).not.containEql(TOKEN);
    should(claudePermissionCommand()).not.containEql('git status');
    should(claudePermissionCommand()).containEql('--data-binary @-');
  });

  it.each([
    ['an empty answer', async () => new Response('')],
    ['another word', async () => new Response('deny')],
    ['an allow with more after it', async () => new Response('allow now')],
    ['an error status with a body', async () => new Response('allow', { status: 500 })],
    ['an error status with an error body', async () => Response.json({ error: 'no' }, { status: 403 })],
  ])('prints nothing and exits 0 on %s: the question stands', async (_name, answer) => {
    const { result } = await run(answer);
    should(result.code).equal(0);
    should(result.out).equal('');
  });

  it('prints nothing and exits 0 when the daemon is away, has no socket, or the pane has no credential or home', async () => {
    for (const env of [{}, { FY_SESSION_TOKEN: '' }, { FY_HOME: '' }, { CLAUDE_JOB_DIR: '/tmp/job' }]) {
      const { result } = await run(undefined, env);
      should(result.code).equal(0);
      should(result.out).equal('');
    }
  });

  it('never keeps the hook waiting on a daemon that does not answer: it ends within the hook’s own limit', async () => {
    const started = Date.now();
    const { result } = await run(async () => await new Promise<Response>(() => undefined));
    should(result.code).equal(0);
    should(result.out).equal('');
    should(Date.now() - started).be.below(4500);
  });

  it('prints nothing with no curl on the path, even when a daemon would say allow', async () => {
    const { result } = await run(async () => new Response('allow'), { PATH: '/nonexistent' });
    should(result.out).equal('');
  });
});
