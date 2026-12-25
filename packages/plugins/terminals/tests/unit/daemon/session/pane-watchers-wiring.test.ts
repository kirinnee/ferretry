import { describe, it } from 'bun:test';
import should from 'should';
import { TerminalsPort } from '../../../../contract/index.ts';
import { ferretTmuxSession } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { FERRET, ScriptedTmux, terminalsHalf } from '../../../support/daemon/half.ts';

/**
 * WHO HAS A FERRET'S OWN PANE OPEN, through Terminals' whole daemon half (`buildTerminals`) with a fake tmux: the Console's
 * live snapshot polls are the lease (but not the chat page's, which reads only the visible screen), a person's `tmux attach` is a non-control client of the ferret's session, and a read
 * that fails is unreadable, never nobody.
 */

const PANE = '%3';
const PANE_PID = 4242;
const START = 77;

async function subject(clients: { code: number; stdout: string } | 'none-registered') {
  const tmux = new ScriptedTmux(args => {
    if (args[0] === 'list-clients') return clients === 'none-registered' ? {} : clients;
    if (args[0] === 'capture-pane') return { stdout: 'screen' };
    return {};
  });
  const half = await terminalsHalf({ tmux });
  if (clients !== 'none-registered')
    half.host.state('terminals').files.set(
      'terminals.json',
      JSON.stringify({
        format: 1,
        panes: {
          [FERRET]: { tmuxSession: ferretTmuxSession(FERRET), paneId: PANE, pid: PANE_PID, processStartTicks: START },
        },
        events: {},
      }),
    );
  return { half, terminals: half.host.provided(TerminalsPort), tmux };
}

describe('who has the own pane open, through buildTerminals', () => {
  it('should count a raw tmux client of the ferret’s session, and not the daemon’s own control client', async () => {
    const { half, terminals, tmux } = await subject({ code: 0, stdout: '0 /dev/pts/3\n1 client-12\n' });

    const read = await terminals.paneWatchers(FERRET);
    await half.host.stop();

    should(read).eql({ kind: 'read', watchers: 1 });
    should(tmux.calls.filter(call => call[0] === 'list-clients')).have.length(1);
  });

  it('should say nobody only when tmux listed no person and no Console is open', async () => {
    const { half, terminals } = await subject({ code: 0, stdout: '1 client-12\n' });

    const read = await terminals.paneWatchers(FERRET);
    await half.host.stop();

    should(read).eql({ kind: 'read', watchers: 0 });
  });

  it('should say unreadable when tmux refuses the listing, and when the ferret has no registered pane', async () => {
    const refused = await subject({ code: 1, stdout: '' });
    const none = await subject('none-registered');

    const refusedRead = await refused.terminals.paneWatchers(FERRET);
    const noneRead = await none.terminals.paneWatchers(FERRET);
    await refused.half.host.stop();
    await none.half.host.stop();

    should(refusedRead.kind).equal('unreadable');
    should(noneRead.kind).equal('unreadable');
  });

  it('should count the Console while it polls the live pane, even when tmux cannot be read, and not a stored read', async () => {
    const { half, terminals } = await subject({ code: 1, stdout: '' });

    const stored = await half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, { query: { live: 'false' } });
    const before = await terminals.paneWatchers(FERRET);
    const live = await half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, { query: { live: 'true' } });
    const during = await terminals.paneWatchers(FERRET);
    await half.host.stop();

    should(stored.status).not.equal(200);
    should(before.kind).equal('unreadable');
    should(live.status).equal(200);
    should(during).eql({ kind: 'read', watchers: 1 });
  });

  it('should not count the chat page: its activity line reads only the visible screen, and a page that shows the ferret is no one at its keys', async () => {
    // Arrange: tmux lists no person, only the daemon's own control client
    const { half, terminals } = await subject({ code: 0, stdout: '1 client-12\n' });

    // Act
    const chat = await half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, {
      query: { live: 'true', scope: 'screen' },
    });
    const whileChatIsOpen = await terminals.paneWatchers(FERRET);
    await half.host.stop();

    // Assert
    should(chat.status).equal(200);
    should(whileChatIsOpen).eql({ kind: 'read', watchers: 0 });
  });

  it('should still count the Console, whose reads ask for the history and keep the ink, and nobody who also reads the screen takes the lease away', async () => {
    // Arrange
    const { half, terminals } = await subject({ code: 0, stdout: '1 client-12\n' });

    // Act: the Console polls (history, ink); the chat page polls the screen beside it
    const consoleRead = await half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, {
      query: { live: 'true', ink: 'true' },
    });
    await half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, { query: { live: 'true', scope: 'screen' } });
    const both = await terminals.paneWatchers(FERRET);
    await half.host.stop();

    // Assert
    should(consoleRead.status).equal(200);
    should(both).eql({ kind: 'read', watchers: 1 });
  });
});
