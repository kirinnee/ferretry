import { describe, expect, test } from 'bun:test';
import type { RunSpec } from '@ferretry/core-ferrets/contract';
import type { SpawnOptions, SpawnResult } from '@ferretry/kernel/contract';
import { FERRET, ScriptedTmux, terminalsHalf } from '../../../support/daemon/half.ts';

/**
 * `RunSpec.sessionScrub` (security review 1, M1): a secret handed over as environment is copied into the tmux SESSION
 * environment by `update-environment` and stays there. The runner removes the names the spec lists with
 * `set-environment -t =<session> -u NAME` in the SAME `source-file -` script, right after `new-session` (so the removal is
 * on stdin, never in an argv, and there is no gap a second tmux client could fall into).
 */
const SOCKET = '/state/terminals/tmux.sock';
const scriptOf = (options?: SpawnOptions): string => (typeof options?.stdin === 'string' ? options.stdin : '');

function launchScript(spec: Partial<RunSpec> & { names: readonly string[] }) {
  const scripts: string[] = [];
  const spawn = (program: string, _args: readonly string[], options?: SpawnOptions): SpawnResult => {
    const base: SpawnResult = { exitCode: 1, signal: null, stdout: '', stderr: 'not in this test' };
    if (program !== 'tmux') return base;
    const script = scriptOf(options);
    scripts.push(script);
    if (script.includes('new-session')) return { ...base, exitCode: 0, stdout: '%7|4242', stderr: '' };
    return { ...base, exitCode: 0, stderr: '' };
  };
  const run = async () => {
    const half = await terminalsHalf(
      { tmux: new ScriptedTmux(args => (args[0] === 'has-session' ? { code: 1 } : {})), socketPath: SOCKET },
      undefined,
      { spawn },
    );
    const { names, ...rest } = spec;
    const started = await half.runner().start({
      ferret: FERRET,
      command: ['claude-default'],
      cwd: '/work/hadi',
      env: { names },
      ...rest,
    } as unknown as RunSpec);
    expect(started.ok).toBe(true);
    return scripts.find(script => script.includes('new-session')) ?? '';
  };
  return run;
}

const lines = (script: string) => script.split('\n').filter(line => line !== '');

describe('RunSpec.sessionScrub', () => {
  test('the -u line follows new-session directly, in the same script, for the exact session', async () => {
    const script = await launchScript({
      names: ['FY_SESSION_TOKEN', 'CLAUDE_FY_TOKEN_HANDOFF'],
      sessionScrub: ['CLAUDE_FY_TOKEN_HANDOFF'],
    })();
    const all = lines(script);
    const at = all.findIndex(line => line.startsWith("'new-session'"));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(all[at + 1]).toBe("'set-environment' '-t' '=fy-f-hadi' '-u' 'CLAUDE_FY_TOKEN_HANDOFF'");
    // update-environment is put back AFTER the removal, never before the session exists.
    expect(all[at + 2]).toStartWith("'set-option' '-g' 'update-environment'");
  });

  test('a name the launch does not carry, or none at all, removes nothing', async () => {
    expect(
      await launchScript({ names: ['FY_SESSION_TOKEN'], sessionScrub: ['CLAUDE_FY_TOKEN_HANDOFF'] })(),
    ).not.toContain("'set-environment'");
    expect(await launchScript({ names: ['FY_SESSION_TOKEN'] })()).not.toContain("'set-environment'");
  });
});
