/**
 * Ferretry's own process-ending pair for what a ferret OPENS (docs/ferret-limits.md, "pkill and killall"): Ferrets owns the
 * files and names the folder; Terminals puts it first on the `PATH` of a terminal or job an AGENT opened, never of the
 * person's own, and an open never fails because of it.
 */
import { describe, expect, it } from 'bun:test';
import { TmuxJobRuntime } from '../../../daemon/adapters/jobs/tmux-job-runtime.ts';
import { TmuxTerminalRuntime } from '../../../daemon/adapters/terminal/tmux-terminal-runtime.ts';
import { ownKillFunctionVariables } from '@ferretry/core-ferrets/contract';
import { composePath, ownKillPath } from '../../../daemon/lib/terminal/own-kill-path.ts';
import { ScriptedTmux } from '../../support/daemon/half.ts';

const FOLDER = '/state/ferrets/downloads';
/** What a launch puts in the surroundings, without the name every terminal gets (`terminal-environment.test.ts`). */
const entries = (argv: readonly string[]): string[] =>
  argv.flatMap((word, at) => (argv[at - 1] === '-e' && !word.startsWith('FY_TERMINAL=') ? [word] : []));
const lastOpen = (tmux: ScriptedTmux): string[] =>
  entries(tmux.calls.findLast(call => call[0] === 'new-session') ?? []);
const shell = { shell: async () => '/bin/sh' };
const FUNCTIONS = Object.entries(ownKillFunctionVariables(FOLDER)).map(([name, value]) => `${name}=${value}`);
const argvOf = (tmux: ScriptedTmux): readonly string[] => tmux.calls.findLast(call => call[0] === 'new-session') ?? [];
const create = {
  ownerId: 'session-a',
  id: '0123456789ab',
  title: 'Terminal 1',
  cwd: '/tmp/w',
  size: { cols: 100, rows: 30 },
};
const job = { owner: 'f1', id: 'abcdef012345', dir: '/state/j', cwd: '/work', command: 'x' };

function ownKill(folder: () => Promise<string | undefined>, daemonPath = '/usr/bin:/bin') {
  const warnings: string[] = [];
  return {
    warnings,
    own: ownKillPath(
      folder,
      () => daemonPath,
      message => warnings.push(message),
    ),
  };
}
const terminal = (tmux: ScriptedTmux, own: ReturnType<typeof ownKillPath>, environment: Record<string, string> = {}) =>
  new TmuxTerminalRuntime(
    tmux,
    () => 1_000,
    shell,
    undefined,
    () => environment,
    undefined,
    undefined,
    own,
  );
const jobs = (tmux: ScriptedTmux, own: ReturnType<typeof ownKillPath>, environment: Record<string, string> = {}) =>
  new TmuxJobRuntime(tmux, shell, undefined, () => environment, undefined, undefined, own);

describe('the PATH of what an agent opens', () => {
  it('puts our folder first, then the daemon’s PATH, or terminals.yaml’s when it sets one', () => {
    expect(composePath(FOLDER, {}, '/usr/bin:/bin')).toBe(`${FOLDER}:/usr/bin:/bin`);
    expect(composePath(FOLDER, { PATH: '/opt/x:/bin' }, '/usr/bin')).toBe(`${FOLDER}:/opt/x:/bin`);
    expect(composePath(FOLDER, {}, undefined)).toBeUndefined();
    expect(composePath(FOLDER, { PATH: '' }, '  ')).toBeUndefined();
    expect(composePath(FOLDER, { PATH: ' ' }, '/usr/bin')).toBe(`${FOLDER}:/usr/bin`);
    expect(composePath(FOLDER, { PATH: `${FOLDER}:/bin` }, undefined)).toBe(`${FOLDER}:/bin`);
  });

  it('an agent terminal gets the folder first; the person’s own terminal never does', async () => {
    const tmux = new ScriptedTmux();
    const { own } = ownKill(async () => FOLDER);
    const runtime = terminal(tmux, own, { OWNER: '1' });
    await runtime.create({ ...create, openedBy: { by: 'agent', sessionId: 'session-a' } });
    expect(lastOpen(tmux)).toEqual(['OWNER=1', `PATH=${FOLDER}:/usr/bin:/bin`, ...FUNCTIONS]);
    await runtime.create({ ...create, openedBy: { by: 'local' } });
    expect(lastOpen(tmux)).toEqual(['OWNER=1']);
    await runtime.create({ ...create });
    expect(lastOpen(tmux)).toEqual(['OWNER=1']);
  });

  it('a limited job (an agent’s) gets it, a job a person started does not', async () => {
    const tmux = new ScriptedTmux();
    const { own } = ownKill(async () => FOLDER);
    const runtime = jobs(tmux, own);
    await runtime.start({ ...job, limited: true });
    // The two functions are NOT in the pane's environment: the wrapper's /bin/sh (dash) would drop them; they are words of its argv.
    expect(lastOpen(tmux)).toEqual([`PATH=${FOLDER}:/usr/bin:/bin`]);
    const at = argvOf(tmux).indexOf('fy-job');
    expect(argvOf(tmux).slice(at + 6, at + 8)).toEqual(FUNCTIONS);
    await runtime.start({ ...job, limited: false });
    expect(lastOpen(tmux)).toEqual([]);
    expect(argvOf(tmux).join('\n')).not.toContain('BASH_FUNC');
  });

  it('no folder, or a port that throws, opens the terminal and the job as before, with one log line each', async () => {
    const tmux = new ScriptedTmux();
    const none = ownKill(async () => undefined);
    await terminal(tmux, none.own).create({ ...create, openedBy: { by: 'agent', sessionId: 'session-a' } });
    expect(lastOpen(tmux)).toEqual([]);
    expect(none.warnings).toHaveLength(1);
    const broken = ownKill(async () => Promise.reject(new Error('disk full')));
    await jobs(tmux, broken.own).start({ ...job, limited: true });
    expect(lastOpen(tmux)).toEqual([]);
    expect(broken.warnings).toHaveLength(1);
    expect(broken.warnings[0]).not.toContain('disk full');
  });

  it('with no PATH from the open or the daemon, leaves PATH as it is, says so once, and still opens with the two functions', async () => {
    for (const daemon of [undefined, '', '   ']) {
      const tmux = new ScriptedTmux();
      const warnings: string[] = [];
      const own = ownKillPath(
        async () => FOLDER,
        () => daemon,
        message => warnings.push(message),
      );
      await terminal(tmux, own, { OWNER: '1' }).create({
        ...create,
        openedBy: { by: 'agent', sessionId: 'session-a' },
      });
      expect(lastOpen(tmux)).toEqual(['OWNER=1', ...FUNCTIONS]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("the daemon's own PATH cannot be read");
    }
  });

  it('a daemon that cannot say its PATH never fails an open: terminal and job open with PATH as it was', async () => {
    const tmux = new ScriptedTmux();
    const warnings: string[] = [];
    const own = ownKillPath(
      async () => FOLDER,
      () => {
        throw new Error('no host facts');
      },
      message => warnings.push(message),
    );
    await terminal(tmux, own).create({ ...create, openedBy: { by: 'agent', sessionId: 'session-a' } });
    expect(lastOpen(tmux)).toEqual(FUNCTIONS);
    await jobs(tmux, own).start({ ...job, limited: true });
    expect(lastOpen(tmux)).toEqual([]);
    expect(warnings).toHaveLength(2);
  });

  it('is asked before the environment (the marked secrets stay the last thing waited on) and only for what an agent opens', async () => {
    const order: string[] = [];
    const tmux = new ScriptedTmux();
    const { own } = ownKill(async () => {
      order.push('folder');
      return FOLDER;
    });
    const runtime = new TmuxTerminalRuntime(
      tmux,
      () => 1_000,
      shell,
      undefined,
      async () => {
        order.push('environment');
        return {};
      },
      undefined,
      undefined,
      own,
    );
    await runtime.create({ ...create, openedBy: { by: 'agent', sessionId: 'session-a' } });
    await runtime.create({ ...create, openedBy: { by: 'local' } });
    expect(order).toEqual(['folder', 'environment', 'environment']);
  });
});
