import { describe, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeDaemon, runHook } from '../support/signal-hook.ts';
import { FERRET_SIGNAL_KINDS, FerretSignalRequestSchema } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { claudeConversationCommand, claudeSignalCommand } from '../../daemon/lib/harness/signal-hook.ts';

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
      await new Promise(resolve => setTimeout(resolve, 300));
      should(daemon.seen).eql([]);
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
    await writeFile(join(bin, 'curl'), `#!/bin/sh\ncat > '${kept}'\n`);
    await chmod(join(bin, 'curl'), 0o755);
    return { bin, kept };
  }
  const sentBody = async (kept: string): Promise<string | undefined> => {
    for (let at = 0; at < 100; at += 1) {
      const text = await readFile(kept, 'utf8').catch(() => undefined);
      if (text?.endsWith('output = "/dev/null"\n') === true)
        return /^data = "(.*)"$/mu.exec(text)?.[1]?.replaceAll('\\"', '"');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return undefined;
  };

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
      await new Promise(resolve => setTimeout(resolve, 300));
      should(await readFile(kept, 'utf8').catch(() => 'none')).equal('none');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('exits 0 at once whether or not its stdin is ever closed, and still reports what it was handed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyhook-'));
    try {
      const { bin, kept } = await standInCurl(dir);
      const started = Date.now();
      const result = await runHook(
        claudeConversationCommand(),
        { FY_HOME: dir, FY_SESSION_TOKEN: TOKEN },
        { stdin: payload('hello'), keepOpen: true, path: bin },
      );
      should(result.code).equal(0);
      should(Date.now() - started).be.below(2_000);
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
      await new Promise(resolve => setTimeout(resolve, 300));
      should(await readFile(kept, 'utf8').catch(() => 'none')).equal('none');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
