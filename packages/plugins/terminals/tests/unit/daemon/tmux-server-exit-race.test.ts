/**
 * The tmux server exits by itself when the last session ends, so a listing that reaches it as it goes is answered `server exited
 * unexpectedly`. That is a race: asked again, the server is gone and holds nothing. The terminal listing and the job listing share
 * ONE helper for it (`lib/tmux/server-race.ts`); a server that keeps saying it is an error, never an empty list.
 */
import { describe, expect, it } from 'bun:test';
import { TmuxJobRuntime } from '../../../daemon/adapters/jobs/tmux-job-runtime.ts';
import { TmuxTerminalRuntime } from '../../../daemon/adapters/terminal/tmux-terminal-runtime.ts';
import type { TmuxCommandResult } from '../../../daemon/lib/tmux/contracts.ts';
import { ScriptedTmux } from '../../support/daemon/half.ts';

const EXITED = { code: 1, stdout: '', stderr: 'server exited unexpectedly\n' };
const ABSENT = { code: 1, stdout: '', stderr: 'no server running on /tmp/tmux-1000/default\n' };
const loginShell = { shell: async () => '/bin/sh' };

const terminals = (
  answers: readonly Partial<TmuxCommandResult>[],
): { runtime: TmuxTerminalRuntime; tmux: ScriptedTmux; pauses: number[] } => {
  let at = 0;
  const tmux = new ScriptedTmux(() => answers[Math.min(at++, answers.length - 1)] ?? {});
  const pauses: number[] = [];
  const runtime = new TmuxTerminalRuntime(
    tmux,
    () => 0,
    loginShell,
    undefined,
    undefined,
    undefined,
    async ms => {
      pauses.push(ms);
    },
  );
  return { runtime, tmux, pauses };
};

const jobs = (
  answers: readonly Partial<TmuxCommandResult>[],
): { runtime: TmuxJobRuntime; tmux: ScriptedTmux; pauses: number[] } => {
  let at = 0;
  const tmux = new ScriptedTmux(() => answers[Math.min(at++, answers.length - 1)] ?? {});
  const pauses: number[] = [];
  const runtime = new TmuxJobRuntime(tmux, loginShell, undefined, undefined, async ms => {
    pauses.push(ms);
  });
  return { runtime, tmux, pauses };
};

describe('a listing that meets the tmux server exiting', () => {
  it('lists the terminals again once, a moment later, and finds none', async () => {
    const { runtime, tmux, pauses } = terminals([EXITED, ABSENT]);
    expect(await runtime.list()).toEqual([]);
    expect(tmux.calls).toHaveLength(2);
    expect(pauses).toEqual([40]);
  });

  it('is still an error, never an empty list, when the server keeps saying it (one ask and four more)', async () => {
    const { runtime, tmux, pauses } = terminals([EXITED]);
    await expect(runtime.list()).rejects.toThrow(/could not list terminal sessions/u);
    expect(tmux.calls).toHaveLength(5);
    expect(pauses).toEqual([40, 40, 40, 40]);
  });

  it('does not ask again for any other refusal', async () => {
    const { runtime, tmux, pauses } = terminals([
      { code: 1, stdout: '', stderr: 'error connecting to /x (Permission denied)\n' },
    ]);
    await expect(runtime.list()).rejects.toThrow(/could not list terminal sessions/u);
    expect(tmux.calls).toHaveLength(1);
    expect(pauses).toEqual([]);
  });

  it('keeps the job listing as it was: asked again once, an error when it never settles', async () => {
    const settled = jobs([EXITED, ABSENT]);
    expect(await settled.runtime.list()).toEqual([]);
    expect(settled.tmux.calls).toHaveLength(2);
    const never = jobs([EXITED]);
    await expect(never.runtime.list()).rejects.toThrow(/could not list jobs/u);
    expect(never.tmux.calls).toHaveLength(5);
  });
});
