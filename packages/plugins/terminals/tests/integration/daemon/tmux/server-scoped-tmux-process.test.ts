import { describe, it } from 'bun:test';
import should from 'should';
import { ServerScopedTmuxProcess } from '../../../../daemon/adapters/tmux/server-scoped-tmux-process.ts';
import { TmuxServerScopeSlot } from '../../../../daemon/lib/cgroups/tmux-server.ts';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';

/**
 * FT-15a: a pane born while the terminal server is still in the daemon's unit is stopped by a daemon stop, and that cannot be
 * changed afterwards. So every command that can START the server waits for the scope guard first, and the order is the point.
 */
function world() {
  const events: string[] = [];
  const inner: TmuxCommandPort = {
    execute: async (argv, stdin) => {
      events.push(`tmux ${argv.join(' ')}${stdin === undefined ? '' : ' <stdin>'}`);
      return { code: 0, stdout: 'ok', stderr: '' };
    },
  };
  const slot = new TmuxServerScopeSlot();
  slot.bind({ secure: async () => void events.push('secure') });
  return { events, port: new ServerScopedTmuxProcess(inner, slot) };
}

describe('the terminal port that secures the server before a pane exists', () => {
  it('should secure the server BEFORE any command that can start it, and pass the answer through unchanged', async () => {
    // Arrange
    const { events, port } = world();

    // Act
    const created = await port.execute(['new-session', '-d', '-s', 'fy-a', '--', 'claude']);
    const started = await port.execute(['start-server', ';', 'set-option', '-s', 'exit-empty', 'off']);
    const aliased = await port.execute(['set-option', '-g', 'x', 'y', ';', 'new', '-e', 'K=V']);

    // Assert
    should(created).deepEqual({ code: 0, stdout: 'ok', stderr: '' });
    should(started.code).equal(0);
    should(aliased.code).equal(0);
    should(events).deepEqual([
      'secure',
      'tmux new-session -d -s fy-a -- claude',
      'secure',
      'tmux start-server ; set-option -s exit-empty off',
      'secure',
      'tmux set-option -g x y ; new -e K=V',
    ]);
  });

  it('should not ask for a command that cannot start a server, and should hand stdin on', async () => {
    // Arrange
    const { events, port } = world();

    // Act
    await port.execute(['list-sessions', '-F', '#{session_name}']);
    await port.execute(['load-buffer', '-'], 'brief');

    // Assert
    should(events).deepEqual(['tmux list-sessions -F #{session_name}', 'tmux load-buffer - <stdin>']);
  });
});
