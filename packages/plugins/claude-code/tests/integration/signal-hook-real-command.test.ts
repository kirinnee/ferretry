import { describe, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeDaemon, runHook } from '../support/signal-hook.ts';
import { FERRET_SIGNAL_KINDS, FerretSignalRequestSchema } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { claudeSignalCommand } from '../../daemon/lib/harness/signal-hook.ts';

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
