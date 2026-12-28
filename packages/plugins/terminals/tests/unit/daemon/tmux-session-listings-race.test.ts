/**
 * The other places that ask tmux for its sessions meet the same race as the terminal and job listings: the server exits by itself
 * when the last session ends, and a `list-sessions` that reaches it as it goes is answered `server exited unexpectedly`. They ask
 * again through the one helper (`lib/tmux/server-race.ts`): the boot prune, the controller's listing and the control client's attach target.
 */
import { describe, expect, it } from 'bun:test';
import { pruneEndedPanes } from '../../../daemon/adapters/terminal/prune-ended-panes.ts';
import { ControlModeTmuxProcess } from '../../../daemon/adapters/tmux/control-tmux-process.ts';
import type { TmuxCommandResult } from '../../../daemon/lib/tmux/contracts.ts';
import { TmuxController } from '../../../daemon/lib/tmux/controller.ts';
import { ScriptedTmux } from '../../support/daemon/half.ts';

const EXITED: Partial<TmuxCommandResult> = { code: 1, stdout: '', stderr: 'server exited unexpectedly\n' };
const ABSENT: Partial<TmuxCommandResult> = {
  code: 1,
  stdout: '',
  stderr: 'no server running on /tmp/tmux-1000/default\n',
};

const scripted = (answers: readonly Partial<TmuxCommandResult>[]): ScriptedTmux => {
  let at = 0;
  return new ScriptedTmux(() => answers[Math.min(at++, answers.length - 1)] ?? {});
};

/** What the boot prune is told is live: the set the listing gave, or `undefined` for "prove nothing, remove nothing". */
const livenessOf = async (tmux: ScriptedTmux): Promise<ReadonlySet<string> | undefined | 'never asked'> => {
  let seen: ReadonlySet<string> | undefined | 'never asked' = 'never asked';
  await pruneEndedPanes({
    panes: {
      pruneUnlisted: async live => {
        seen = await live();
        return 0;
      },
    },
    tmux,
    pause: async () => undefined,
  });
  return seen;
};

describe('the boot prune meets the server exiting', () => {
  it('asks again once and finds the server gone: nothing is live, so every stale pane goes', async () => {
    const tmux = scripted([EXITED, ABSENT]);
    expect(await livenessOf(tmux)).toEqual(new Set());
    expect(tmux.calls).toHaveLength(2);
  });

  it('keeps what a second answer lists', async () => {
    expect(await livenessOf(scripted([EXITED, { code: 0, stdout: 'fy-f1\n', stderr: '' }]))).toEqual(
      new Set(['fy-f1']),
    );
  });

  it('proves nothing when the server keeps saying it: nothing is removed', async () => {
    const tmux = scripted([EXITED]);
    expect(await livenessOf(tmux)).toBeUndefined();
    expect(tmux.calls).toHaveLength(5);
  });
});

describe('the controller listing meets the server exiting', () => {
  it('lists what the second ask gives', async () => {
    const controller = new TmuxController(
      scripted([EXITED, { code: 0, stdout: 'a\nb\n', stderr: '' }]),
      undefined,
      undefined,
      async () => undefined,
    );
    expect(await controller.listSessions()).toEqual(['a', 'b']);
  });

  it('asks again at once when no pause is given', async () => {
    const tmux = scripted([EXITED, { code: 0, stdout: 'a\n', stderr: '' }]);
    expect(await new TmuxController(tmux).listSessions()).toEqual(['a']);
    expect(tmux.calls).toHaveLength(2);
  });

  it('is empty, as for any refusal, when the server never settles', async () => {
    const tmux = scripted([EXITED]);
    expect(await new TmuxController(tmux, undefined, undefined, async () => undefined).listSessions()).toEqual([]);
    expect(tmux.calls).toHaveLength(5);
  });
});

describe('the control client looks for its attach target', () => {
  it('finds the session the second ask lists', async () => {
    const tmux = scripted([EXITED, { code: 0, stdout: 'agent\t\n', stderr: '' }]);
    const spawned: string[][] = [];
    const process = new ControlModeTmuxProcess('tmux', '/tmp/fy-test/tmux.sock', tmux, {
      nowMs: () => 0,
      after: (_ms, fn) => {
        fn();
        return () => undefined;
      },
      spawn: argv => {
        spawned.push([...argv]);
        throw new Error('no client in this test');
      },
    });
    await process.execute(['list-sessions', '-F', '#{session_name}']).catch(() => undefined);
    expect(spawned.some(argv => argv.includes('=agent'))).toBe(true);
  });
});
