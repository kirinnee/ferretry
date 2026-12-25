import { describe, it } from 'bun:test';
import should from 'should';
import { ComposerUnconfirmedError } from '../../../../daemon/adapters/tmux/composer-fill.ts';
import { TmuxPaneDelivery } from '../../../../daemon/adapters/tmux/pane-delivery.ts';
import { TmuxController } from '../../../../daemon/lib/tmux/controller.ts';
import { FakeTmuxServer } from '../support/fake-tmux-server.ts';

const SESSION = 'fy-session-1';

/** No real waiting: every sleep moves the fake's virtual clock instead. */
function delivery(server: FakeTmuxServer) {
  return new TmuxPaneDelivery(new TmuxController(server), async milliseconds => server.advance(milliseconds), {});
}
const enters = (server: FakeTmuxServer): number => server.calls.filter(call => call.at(-1) === 'Enter').length;

/** A made-up message of eight rows (each line fits one row at 80 columns), taller than a box of six. */
const TALL = Array.from(
  { length: 8 },
  (_, row) => `part${row + 1} status of the round is moved to built and the task has no live pull`,
).join('\n');

/**
 * A message taller than Claude's box, through `deliver` itself: the box folds its first rows, the visible end proves the
 * text landed, one Enter sends it — and a swallowed Enter followed by a person's word is never pressed again.
 */
describe('a message taller than the box, through deliver()', () => {
  const tallServer = (): FakeTmuxServer => {
    const server = new FakeTmuxServer();
    server.foldRows = 6;
    server.pasteAsCharacters = true;
    return server;
  };

  it('should type the text, prove it by its visible end, press Enter once and deliver it whole', async () => {
    const server = tallServer();

    await delivery(server).deliver(SESSION, TALL);

    should(enters(server)).equal(1);
    should(server.submitted).eql([TALL]);
  });

  it('should press Enter again when the first was swallowed and the box still shows exactly our text', async () => {
    const server = tallServer();
    server.swallowEnters = 1;
    server.afterSwallow = composer => composer;

    await delivery(server).deliver(SESSION, TALL);

    should(enters(server)).equal(2);
    should(server.submitted).eql([TALL]);
  });

  it('should press Enter ONCE when it was swallowed and a person added a word, and end not confirmed', async () => {
    const server = tallServer();
    server.swallowEnters = 1;
    server.afterSwallow = composer => `${composer} wait`;

    await should(delivery(server).deliver(SESSION, TALL)).be.rejectedWith(ComposerUnconfirmedError);

    should(enters(server)).equal(1);
    should(server.submitted).be.empty();
  });

  it('should press nothing when a person already typed words in front of ours', async () => {
    const server = tallServer();
    server.composer = 'wait, ';

    await should(delivery(server).deliver(SESSION, TALL)).be.rejected();

    should(enters(server)).equal(0);
    should(server.submitted).be.empty();
  });
});
