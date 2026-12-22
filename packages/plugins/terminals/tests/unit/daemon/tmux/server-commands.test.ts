import { describe, it } from 'bun:test';
import should from 'should';
import { serverPidArguments, startEmptyServerArguments } from '../../../../daemon/lib/tmux/commands.ts';

describe('the commands that find and keep the terminal server', () => {
  it('should ask for the server pid with display-message, which answers for a server that holds no session yet', () => {
    // list-sessions answers nothing for an empty server, which is exactly the one that is moved before the first pane.
    should(serverPidArguments()).deepEqual(['display-message', '-p', '#{pid}']);
  });

  it('should start the server with no session and keep it alive past the client that made it', () => {
    should(startEmptyServerArguments()).deepEqual(['start-server', ';', 'set-option', '-s', 'exit-empty', 'off']);
  });
});
