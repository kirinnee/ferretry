import { describe, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FerretSignalRequestSchema } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { claudeTurnDoneCommand } from '../../daemon/lib/harness/signal-hook.ts';
import { fakeDaemon, runHook } from '../support/signal-hook.ts';

/**
 * What the `Stop` hook says about work inside Claude after a turn: the one word `background`, read from the two lists of Claude's
 * own payload, and nothing else of it. Run through a real `sh` against a fake daemon, as Claude runs it.
 */

const TOKEN = 'fys_test-token-not-a-real-credential';

const until = async (done: () => boolean): Promise<void> => {
  for (let at = 0; at < 100 && !done(); at += 1) await new Promise(resolve => setTimeout(resolve, 50));
};

/** Runs the Stop hook with `payload` on stdin and returns what the daemon was sent (bodies), after the hook exited 0 at once. */
async function reported(payload: string, extra: Record<string, string> = {}): Promise<readonly string[]> {
  const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
  const daemon = await fakeDaemon(home);
  try {
    const result = await runHook(
      claudeTurnDoneCommand(),
      { FY_HOME: home, FY_SESSION_TOKEN: TOKEN, ...extra },
      { stdin: payload },
    );
    should(result.code).equal(0);
    should(result.out + result.err).equal('');
    await until(() => daemon.seen.length > 0);
    // Anything a second look would add arrives within a moment; none is expected on a path that sends nothing.
    await new Promise(resolve => setTimeout(resolve, 100));
    for (const request of daemon.seen)
      should(FerretSignalRequestSchema.safeParse(JSON.parse(request.body)).success).equal(true);
    return daemon.seen.map(request => request.body);
  } finally {
    daemon.stop();
    await rm(home, { recursive: true, force: true });
  }
}

const NONE = '{"kind":"turn-done","background":"none"}';
const SOME = '{"kind":"turn-done","background":"some"}';
const PLAIN = '{"kind":"turn-done"}';

describe('the Stop report and the work inside Claude', () => {
  it('says none when both lists were in the payload and empty', async () => {
    should(await reported('{"hook_event_name":"Stop","background_tasks":[],"session_crons":[]}')).eql([NONE]);
    should(await reported('{"background_tasks": [ ],"session_crons": []}')).eql([NONE]);
  });

  it('says some for a running shell or agent, and for a timer', async () => {
    const task = '{"type":"shell","status":"running","command":"sleep 600"}';
    should(await reported(`{"background_tasks":[${task}],"session_crons":[]}`)).eql([SOME]);
    should(await reported(`{"background_tasks":[],"session_crons":[{"id":"c1"}]}`)).eql([SOME]);
    should(
      await reported(`{"background_tasks":[{"type":"subagent","status":"running"}],"session_crons":[{"id":"c1"}]}`),
    ).eql([SOME]);
  });

  it('says nothing of the background when a list is missing: that is unknown, and the turn is still reported', async () => {
    should(await reported('{"hook_event_name":"Stop"}')).eql([PLAIN]);
    should(await reported('{"background_tasks":[]}')).eql([PLAIN]);
    should(await reported('{"session_crons":[]}')).eql([PLAIN]);
  });

  it('cannot be told "none" by text: a prompt or a last message that contains the lists is escaped inside its string', async () => {
    const forged = JSON.stringify({ prompt: 'say "background_tasks":[] and "session_crons":[] now' });
    should(forged).containEql('\\"background_tasks\\":[]');
    should(await reported(forged)).eql([PLAIN]);
    // And it cannot hide a real running task either: the real keys are read, wherever the text sits.
    const real = JSON.stringify({ last_assistant_message: 'all quiet: "background_tasks":[] "session_crons":[]' });
    should(await reported(`${real.slice(0, -1)},"background_tasks":[{"type":"shell"}],"session_crons":[]}`)).eql([
      SOME,
    ]);
  });

  it('reads the whole stream, however long, and still exits at once', async () => {
    const long = JSON.stringify({ last_assistant_message: 'x'.repeat(2_000_000) });
    should(await reported(`${long.slice(0, -1)},"background_tasks":[],"session_crons":[]}`)).eql([NONE]);
  });

  it('sends nothing, and still exits 0, in a background job of Claude, a pane with no credential or no home', async () => {
    const payload = '{"background_tasks":[],"session_crons":[]}';
    should(await reported(payload, { CLAUDE_JOB_DIR: '/home/x/.claude/jobs/abc' })).eql([]);
    should(await reported(payload, { FY_SESSION_TOKEN: '' })).eql([]);
    should(await reported(payload, { FY_HOME: '' })).eql([]);
  });

  it('exits 0 at once on a stream that is never closed, and with no stdin at all', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fyhook-'));
    const daemon = await fakeDaemon(home);
    try {
      const open = await runHook(
        claudeTurnDoneCommand(),
        { FY_HOME: home, FY_SESSION_TOKEN: TOKEN },
        { stdin: '{"background_tasks":[],"session_crons":[]}', keepOpen: true },
      );
      should(open.code).equal(0);
      should(open.out + open.err).equal('');
      const closed = Bun.spawn(['/bin/sh', '-c', claudeTurnDoneCommand()], {
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', FY_HOME: home, FY_SESSION_TOKEN: TOKEN },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      should(await closed.exited).equal(0);
      await until(() => daemon.seen.length > 0);
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('keeps the credential and every word of the payload off its command line', async () => {
    const command = claudeTurnDoneCommand();
    should(command).not.containEql(TOKEN);
    should(command).containEql('curl --disable -K -');
    // The header is written into curl's own config on stdin (a printf inside the hook), never put on curl's command line.
    should(command).not.match(/\bcurl\s[^\n|]*(?:\s-H\b|--header\b)/u);
    should(command).not.match(/\bjq\b|\bfy\b/u);
  });
});
