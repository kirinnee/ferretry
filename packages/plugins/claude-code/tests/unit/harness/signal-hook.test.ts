import { describe, it } from 'bun:test';
import { FERRET_SIGNAL_KINDS } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { fixedLayer } from '../../../daemon/lib/harness/fixed-layer.ts';
import { homeText } from '../../../daemon/lib/harness/launch.ts';
import { taskAskCommand } from '@ferretry/core-ferrets/contract';
import {
  CLAUDE_CALL_RECORD_EVENT,
  CLAUDE_CALL_RECORD_TIMEOUT_SECONDS,
  claudeCallRecordCommand,
  CLAUDE_IDLE_MATCHER,
  CLAUDE_PERMISSION_MATCHER,
  CLAUDE_SIGNAL_HOOKS,
  claudeConversationCommand,
  claudeOwnKillCommand,
  claudeSignalCommand,
  claudeTurnDoneCommand,
  withSignalHooks,
} from '../../../daemon/lib/harness/signal-hook.ts';
import { claudeProjectToolsCommand, claudeToolsModeCommand } from '../../../daemon/lib/harness/project-tools-hook.ts';

/**
 * The report hooks Claude runs for its own ferret: what each event says, that the one command exits 0 at once on every
 * path, and that it speaks only as the ferret, only about the ferret, through the daemon's own socket.
 */

const TOKEN = 'fys_test-token-not-a-real-credential';

describe('the Claude report hooks in the fixed layer', () => {
  it('puts a report hook on Stop, both Notification kinds, PreCompact, SessionStart and UserPromptSubmit, beside the print hooks', () => {
    for (const mode of ['auto', 'skip'] as const) {
      const { overlay } = fixedLayer(mode, '/work');
      const commands = (event: string): string[] =>
        (overlay.hooks[event] as ReadonlyArray<{ hooks: ReadonlyArray<{ command: string }> }>).flatMap(group =>
          group.hooks.map(entry => entry.command),
        );
      should(Object.keys(overlay.hooks).toSorted()).eql([
        'Notification',
        'PreCompact',
        'PreToolUse',
        'SessionStart',
        'Stop',
        'UserPromptSubmit',
      ]);
      should(commands('Stop')).eql([claudeTurnDoneCommand()]);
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
      // SessionStart: the compact print hook, the clear print hook, the compact report, the conversation report of EVERY source (no matcher), and last
      // Ferretry's own pkill and killall; after them, only where nothing asks, a project's own tools.
      should(commands('SessionStart').slice(5)).eql(mode === 'skip' ? [claudeProjectToolsCommand()] : []);
      should(commands('PreToolUse').includes(claudeToolsModeCommand())).equal(mode === 'skip');
      should(commands('SessionStart')[2]).equal(claudeSignalCommand('compaction-done'));
      should(commands('SessionStart')[3]).equal(claudeConversationCommand());
      should(commands('SessionStart')[4]).equal(claudeOwnKillCommand());
      should((overlay.hooks.SessionStart as ReadonlyArray<{ matcher?: string }>).map(group => group.matcher)).eql([
        'compact',
        'clear',
        'compact',
        undefined,
        undefined,
        ...(mode === 'skip' ? [undefined] : []),
      ]);
      should(commands('UserPromptSubmit')).eql([claudeConversationCommand(), taskAskCommand('prompt')]);
      // The one hook that does nothing, on Bash only, with its own short limit: so a real Claude writes the call into its file. Never in bypass mode.
      should(overlay.hooks[CLAUDE_CALL_RECORD_EVENT]).eql(
        mode === 'auto'
          ? [
              {
                matcher: 'Bash',
                hooks: [
                  {
                    type: 'command',
                    command: claudeCallRecordCommand(),
                    timeout: CLAUDE_CALL_RECORD_TIMEOUT_SECONDS,
                  },
                ],
              },
              ...CLAUDE_SIGNAL_HOOKS.PreToolUse,
            ]
          : [
              ...CLAUDE_SIGNAL_HOOKS.PreToolUse,
              { matcher: 'Bash', hooks: [{ type: 'command', command: claudeToolsModeCommand() }] },
            ],
      );
      should(CLAUDE_CALL_RECORD_TIMEOUT_SECONDS).be.belowOrEqual(2);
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
      .flatMap(group => group.hooks.map(entry => /'([a-z-]+)' \| curl/u.exec(entry.command)?.[1]))
      .filter(kind => kind !== undefined);
    should(named.toSorted()).eql([...FERRET_SIGNAL_KINDS].toSorted());
  });

  it('merges a report group after a print group of the same event and keeps the others', () => {
    const merged = withSignalHooks({ PreCompact: [{ print: true }], Other: [{ other: true }] });
    should(merged.PreCompact?.[0]).eql({ print: true });
    should(merged.PreCompact).have.length(2);
    should(merged.Other).eql([{ other: true }]);
    should(merged.Stop).have.length(1);
  });

  it('keeps the person’s shell hook before the call record and task look in an askable launch', () => {
    const own = { matcher: 'Bash', hooks: [{ type: 'command', command: 'printf person' }] };
    should(withSignalHooks({ PreToolUse: [own] }, true).PreToolUse).eql([
      own,
      { matcher: 'Bash', hooks: [{ type: 'command', command: claudeCallRecordCommand(), timeout: 2 }] },
      ...CLAUDE_SIGNAL_HOOKS.PreToolUse,
    ]);
  });
});

describe('the conversation report command', () => {
  it('sends only the id: the credential, the prompt and the transcript path never reach a command line', () => {
    const command = claudeConversationCommand();
    should(command).not.containEql(TOKEN);
    should(command).not.match(/curl[^|]*Authorization/u);
    should(command).containEql('curl --disable -K -');
    should(command).not.match(/\bjq\b|\bfy\b/u);
    // Stdin is read for a bounded window and never from a terminal, so the hook never waits on it.
    should(command).match(/dd bs=\d+ count=1/u);
    should(command).containEql('[ ! -t 0 ]');
    should(command).containEql('A-Za-z0-9-');
    should(command).not.containEql('transcript_path');
  });
});

describe('the report command', () => {
  it('keeps the credential off the command line, so no `ps` shows it', () => {
    for (const kind of FERRET_SIGNAL_KINDS) {
      const command = claudeSignalCommand(kind);
      should(command).not.containEql(TOKEN);
      should(command).not.match(/curl[^|]*Authorization/u);
      should(command).containEql('curl --disable -K -');
    }
  });
});
