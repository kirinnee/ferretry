import { describe, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeDaemon, runHook } from '../../support/signal-hook.ts';
import { FERRET_SIGNAL_KINDS, FerretSignalRequestSchema } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { fixedLayer } from '../../../daemon/lib/harness/fixed-layer.ts';
import { homeText } from '../../../daemon/lib/harness/launch.ts';
import {
  CLAUDE_IDLE_MATCHER,
  CLAUDE_PERMISSION_MATCHER,
  CLAUDE_SIGNAL_HOOKS,
  claudeSignalCommand,
  withSignalHooks,
} from '../../../daemon/lib/harness/signal-hook.ts';

/**
 * The report hooks Claude runs for its own ferret: what each event says, that the one command exits 0 at once on every
 * path, and that it speaks only as the ferret, only about the ferret, through the daemon's own socket.
 */

const TOKEN = 'fys_test-token-not-a-real-credential';

const until = async (done: () => boolean): Promise<void> => {
  for (let at = 0; at < 100 && !done(); at += 1) await new Promise(resolve => setTimeout(resolve, 50));
};

describe('the Claude report hooks in the fixed layer', () => {
  it('puts a report hook on Stop, both Notification kinds, PreCompact and SessionStart:compact, beside the print hooks', () => {
    for (const mode of ['auto', 'skip'] as const) {
      const { overlay } = fixedLayer(mode, '/work');
      const commands = (event: string): string[] =>
        (overlay.hooks[event] as ReadonlyArray<{ hooks: ReadonlyArray<{ command: string }> }>).flatMap(group =>
          group.hooks.map(entry => entry.command),
        );
      should(Object.keys(overlay.hooks).toSorted()).eql(['Notification', 'PreCompact', 'SessionStart', 'Stop']);
      should(commands('Stop')).eql([claudeSignalCommand('turn-done')]);
      should(overlay.hooks.Notification).eql([
        {
          matcher: CLAUDE_PERMISSION_MATCHER,
          hooks: [{ type: 'command', command: claudeSignalCommand('waiting-permission') }],
        },
        { matcher: CLAUDE_IDLE_MATCHER, hooks: [{ type: 'command', command: claudeSignalCommand('waiting-idle') }] },
      ]);
      // The print hook comes first, then the report: the text a ferret reads is unchanged.
      should(commands('PreCompact')).have.length(2);
      should(commands('PreCompact')[1]).equal(claudeSignalCommand('compaction-start'));
      should(commands('SessionStart')).have.length(2);
      should(commands('SessionStart')[1]).equal(claudeSignalCommand('compaction-done'));
      // Never in the fingerprinted settings entry, which is what a ferret's own folder reads.
      should('hooks' in fixedLayer(mode, '/work').settings).equal(false);
    }
    should(CLAUDE_PERMISSION_MATCHER).equal('permission_prompt');
    should(CLAUDE_IDLE_MATCHER).equal('idle_prompt');
  });

  it('writes the hooks only into the launch overlay, never into the home’s own settings file', () => {
    const text = homeText({
      folder: '/work',
      permissionMode: 'auto',
      instructions: [],
      parts: [],
      settings: new Map(),
      hooks: new Map(),
    });
    should(text.overlay).containEql('"Stop"');
    should(text.overlay).containEql('/v1/ferrets/hook-event');
    should(text.overlay).containEql('"Notification"');
    for (const [name, content] of Object.entries(text)) {
      if (name === 'overlay') continue;
      should(String(content)).not.containEql('hook-event');
    }
  });

  it('has a report for each kind the daemon takes, and no kind it does not', () => {
    const named = Object.values(CLAUDE_SIGNAL_HOOKS)
      .flat()
      .flatMap(group => group.hooks.map(entry => /'([a-z-]+)' \| curl/u.exec(entry.command)?.[1]));
    should(named.toSorted()).eql([...FERRET_SIGNAL_KINDS].toSorted());
  });

  it('merges a report group after a print group of the same event and keeps the others', () => {
    const merged = withSignalHooks({ PreCompact: [{ print: true }], Other: [{ other: true }] });
    should(merged.PreCompact?.[0]).eql({ print: true });
    should(merged.PreCompact).have.length(2);
    should(merged.Other).eql([{ other: true }]);
    should(merged.Stop).have.length(1);
  });
});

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

  it('keeps the credential off the command line, so no `ps` shows it', () => {
    for (const kind of FERRET_SIGNAL_KINDS) {
      const command = claudeSignalCommand(kind);
      should(command).not.containEql(TOKEN);
      should(command).not.match(/curl[^|]*Authorization/u);
      should(command).containEql('curl -K -');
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
