import { describe, it } from 'bun:test';
import should from 'should';
import {
  adoptIntoScopeCommand,
  type CgroupCommandResult,
  sliceOfCgroup,
  type TmuxCommandResult,
  TmuxController,
  TmuxServerPlacement,
  type TmuxServerPlacementPorts,
  tmuxServerScopeName,
} from '../../../src/lib/index.ts';

/**
 * The daemon's terminal server leaves the daemon's own unit (2026-12-16: one `systemctl --user stop fyd`
 * stopped every pane scope tmux had made `PartOf=fyd.service`, and 29 ferrets exited 143/129).
 */

const DAEMON = '/user.slice/user-1000.slice/user@1000.service/app.slice/fyd.service';

function world(
  overrides: Partial<TmuxServerPlacementPorts> & { readonly at?: string; readonly answer?: CgroupCommandResult } = {},
) {
  const ran: (readonly string[])[] = [];
  const ports: TmuxServerPlacementPorts = {
    ownCgroup: DAEMON,
    serverPid: async () => 8737,
    placement: { placement: async () => `0::${overrides.at ?? DAEMON}\n` },
    commands: {
      execute: async argv => {
        ran.push(argv);
        return overrides.answer ?? { code: 0, stdout: 'o "/org/freedesktop/systemd1/job/1"\n', stderr: '' };
      },
    },
    nonce: () => 'abc123',
    ...overrides,
  };
  return { ran, placement: new TmuxServerPlacement(ports) };
}

describe('moving the terminal server out of the daemon unit', () => {
  it('asks the user manager to put the running server pid in a scope of its own, in the daemon slice', async () => {
    // Arrange
    const { ran, placement } = world();

    // Act
    const outcome = await placement.ensure();

    // Assert
    should(outcome).deepEqual({ kind: 'placed', scope: tmuxServerScopeName('abc123') });
    should(ran).deepEqual([
      adoptIntoScopeCommand({ scope: tmuxServerScopeName('abc123'), slice: 'app.slice', pid: 8737 }),
    ]);
    should(ran[0]).containDeep(['StartTransientUnit', 'PIDs', 'au', '1', '8737', 'Slice', 's', 'app.slice']);
    should(tmuxServerScopeName('abc123')).match(/^[a-z-]+-tmux-abc123\.scope$/u);
  });

  it('leaves a server that is already elsewhere alone, and does nothing while no server runs', async () => {
    // Arrange
    const moved = world({ at: '/user.slice/user-1000.slice/user@1000.service/app.slice/x-tmux-1.scope' });
    const none = world({ serverPid: async () => undefined });

    // Act / Assert
    should(await moved.placement.ensure()).deepEqual({ kind: 'elsewhere' });
    should(await none.placement.ensure()).deepEqual({ kind: 'no-server' });
    should([...moved.ran, ...none.ran]).be.empty();
  });

  it('says why when the manager refuses, cannot be reached, or the server is gone before it is read', async () => {
    // Arrange
    const refused = world({ answer: { code: 1, stdout: '', stderr: 'Call failed: Connection timed out\n' } });
    const silent = world({ answer: { code: 4, stdout: '', stderr: '' } });
    const thrown = world({
      commands: {
        execute: async () => {
          throw new Error('busctl did not answer');
        },
      },
    });
    const gone = world({
      placement: {
        placement: async () => {
          throw new Error('ENOENT');
        },
      },
    });

    // Act / Assert
    should(await refused.placement.ensure()).deepEqual({ kind: 'failed', reason: 'Call failed: Connection timed out' });
    should(await silent.placement.ensure()).deepEqual({ kind: 'failed', reason: 'busctl exited with status 4' });
    should(await thrown.placement.ensure()).deepEqual({ kind: 'failed', reason: 'busctl did not answer' });
    should(await gone.placement.ensure()).containDeep({ kind: 'failed' });
  });

  it('names the slice a cgroup sits in, and falls back to app.slice for a daemon outside any', async () => {
    // Arrange
    const { ran, placement } = world({ ownCgroup: '/fyd.service', at: '/fyd.service' });

    // Act
    await placement.ensure();

    // Assert
    should(sliceOfCgroup(DAEMON)).equal('app.slice');
    should(sliceOfCgroup('/fyd.service')).be.undefined();
    should(ran[0]).containDeep(['Slice', 's', 'app.slice']);
  });
});

describe('reading the terminal server pid', () => {
  const tmux = (result: TmuxCommandResult) => {
    const received: (readonly string[])[] = [];
    const controller = new TmuxController({
      execute: async argv => {
        received.push(argv);
        return result;
      },
    });
    return { controller, received };
  };

  it('reads the server pid from the session list, and nothing when there is no server', async () => {
    // Arrange
    const running = tmux({ code: 0, stdout: '8737\n8737\n', stderr: '' });
    const absent = tmux({ code: 1, stdout: '', stderr: 'no server running on /tmp/sock' });
    const garbled = tmux({ code: 0, stdout: 'not a pid\n', stderr: '' });

    // Act / Assert
    should(await running.controller.serverPid()).equal(8737);
    should(running.received).deepEqual([['list-sessions', '-F', '#{pid}']]);
    should(await absent.controller.serverPid()).be.undefined();
    should(await garbled.controller.serverPid()).be.undefined();
  });
});

describe('a move the manager accepted but has not run yet', () => {
  it('is not asked for twice for the same server, and a new server is looked at afresh', async () => {
    // Arrange: the job is queued, so the pid still reads as the daemon's (measured on systemd 255).
    let pid = 8737;
    const { ran, placement } = world({ serverPid: async () => pid });

    // Act
    const first = await placement.ensure();
    const again = await placement.ensure();
    pid = 9001;
    const reborn = await placement.ensure();

    // Assert
    should(first.kind).equal('placed');
    should(again).deepEqual({ kind: 'elsewhere' });
    should(reborn.kind).equal('placed');
    should(ran).have.length(2);
  });
});
