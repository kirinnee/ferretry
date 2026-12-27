import { describe, it } from 'bun:test';
import should from 'should';
import type { ChildEnvironment, FencedPath, FerretId, SpawnPort } from '@ferretry/kernel/contract';
import { PANE_MANAGER_NAMES, TmuxServerLauncher } from '../../../../daemon/adapters/tmux/server-launch.ts';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';

const handle = (names: string[]): ChildEnvironment => ({ names }) as unknown as ChildEnvironment;
const request = (name: string, over: Record<string, unknown> = {}) => ({
  ferret: name as FerretId,
  session: `fy-${name}`,
  cwd: '/work' as FencedPath,
  startDirectory: '/start/#(x)',
  command: ['sh', '-c', 'true'] as [string, ...string[]],
  env: handle([`NAME_${name}`]),
  names: [`NAME_${name}`],
  scrub: [`NAME_${name}`],
  ...over,
});

/** A tmux whose reads are slow and a spawn port that remembers every script, in the order things happened. */
function fakes(options: { exit?: number; before?: number } = {}) {
  const events: string[] = [];
  const scripts: string[] = [];
  const spawned: { program: string; args: readonly string[]; env: unknown; forFerret: unknown }[] = [];
  const tmux: TmuxCommandPort = {
    execute: async args => {
      events.push(`tmux:${args[0]}:${args.includes('exit-empty') && args.length > 8 ? 'put-back' : ''}`);
      await Bun.sleep(5);
      if (args[0] === 'start-server')
        return { code: options.before ?? 0, stdout: 'on\nDISPLAY SSH_AUTH_SOCK\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  const spawn = {
    run: async (
      program: string,
      args: readonly string[],
      runOptions?: { stdin?: string; env?: unknown; forFerret?: unknown },
    ) => {
      events.push(`spawn:${String(runOptions?.stdin).split('\n')[1]?.slice(0, 40)}`);
      scripts.push(String(runOptions?.stdin));
      spawned.push({ program, args, env: runOptions?.env, forFerret: runOptions?.forFerret });
      await Bun.sleep(10);
      return { exitCode: options.exit ?? 0, signal: null, stdout: '%7|4242\n', stderr: '' };
    },
  } as unknown as SpawnPort;
  return { tmux, spawn, events, scripts, spawned };
}

describe('the ONE launcher', () => {
  it('should keep two launches apart: the second reads the server option only after the first put it back', async () => {
    const f = fakes();
    const launcher = new TmuxServerLauncher({ tmux: f.tmux, spawn: f.spawn, socketPath: '/s.sock' });

    const [a, b] = await Promise.all([launcher.launch(request('a')), launcher.launch(request('b'))]);

    should(a.ok && b.ok).equal(true);
    const reads = f.events
      .map((event, index) => (event.startsWith('tmux:start-server') ? index : -1))
      .filter(i => i >= 0);
    const scripts = f.events.map((event, index) => (event.startsWith('spawn:') ? index : -1)).filter(i => i >= 0);
    // read-1, script-1, read-2, script-2: never read-1, read-2, script-1 ...
    should(reads[0]! < scripts[0]!).equal(true);
    should(scripts[0]! < reads[1]!).equal(true);
    should(reads[1]! < scripts[1]!).equal(true);
  });

  it("should give each script only its own names, and the client the ferret's handle", async () => {
    const f = fakes();
    const launcher = new TmuxServerLauncher({
      tmux: f.tmux,
      spawn: f.spawn,
      socketPath: '/s.sock',
      locate: async () => '/usr/bin/tmux',
    });
    const first = request('a');

    const result = await launcher.launch(first);

    should(result).deepEqual({ ok: true, value: { paneId: '%7', pid: '4242' } });
    const script = f.scripts[0] as string;
    should(script).containEql(
      `'set-option' '-g' 'update-environment' 'DISPLAY SSH_AUTH_SOCK ${PANE_MANAGER_NAMES.join(' ')} NAME_a'`,
    );
    should(script).containEql("'set-environment' '-t' '=fy-a' '-u' 'NAME_a'");
    should(script).containEql("'-c' '/start/##(x)'");
    should(script).containEql(
      `'set-option' '-g' 'update-environment' 'DISPLAY SSH_AUTH_SOCK ${PANE_MANAGER_NAMES.join(' ')}'`,
    );
    should(script).not.containEql('NAME_b');
    should(f.spawned[0]?.program).equal('/usr/bin/tmux');
    should(f.spawned[0]?.args).deepEqual(['-u', '-S', '/s.sock', 'source-file', '-']);
    should(f.spawned[0]?.env).equal(first.env);
    should(f.spawned[0]?.forFerret).equal('a');
  });

  it('should run the prepare hook after the server answered and before the script', async () => {
    const f = fakes();
    const launcher = new TmuxServerLauncher({ tmux: f.tmux, spawn: f.spawn, socketPath: '/s.sock' });

    await launcher.launch(request('a', { prepare: async () => void f.events.push('prepare') }));

    should(f.events.indexOf('prepare') > f.events.findIndex(event => event.startsWith('tmux:start-server'))).equal(
      true,
    );
    should(f.events.indexOf('prepare') < f.events.findIndex(event => event.startsWith('spawn:'))).equal(true);
  });

  it('should answer unavailable when the server cannot be asked, and put the option back when the script fails', async () => {
    const down = fakes({ before: 1 });
    should(
      await new TmuxServerLauncher({ tmux: down.tmux, spawn: down.spawn, socketPath: '/s.sock' }).launch(request('a')),
    ).deepEqual({
      ok: false,
      error: 'unavailable',
    });
    should(down.scripts).deepEqual([]);

    const broken = fakes({ exit: 1 });
    should(
      await new TmuxServerLauncher({ tmux: broken.tmux, spawn: broken.spawn, socketPath: '/s.sock' }).launch(
        request('a'),
      ),
    ).deepEqual({
      ok: false,
      error: 'failed',
    });
    should(broken.events.at(-1)).equal('tmux:set-option:put-back');
  });

  it('should go on after a launch that threw', async () => {
    const f = fakes();
    let first = true;
    const spawn = {
      run: async (...args: Parameters<SpawnPort['run']>) => {
        if (first) {
          first = false;
          throw new Error('invented spawn failure');
        }
        return await f.spawn.run(...args);
      },
    } as unknown as SpawnPort;
    const launcher = new TmuxServerLauncher({ tmux: f.tmux, spawn, socketPath: '/s.sock' });

    let message = '';
    await launcher.launch(request('a')).catch(error => {
      message = (error as Error).message;
    });
    const second = await launcher.launch(request('b'));

    should(message).equal('invented spawn failure');
    should(second.ok).equal(true);
  });
});
