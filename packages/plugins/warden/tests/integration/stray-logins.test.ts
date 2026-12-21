import { describe, it } from 'bun:test';
import should from 'should';
import { STRAY_RETRY_MESSAGE } from '../../daemon/lib/stray-logins.ts';
import { strayWorld, type StrayWorld } from '../support/stray.ts';

/** The stray-login catcher through the REAL Warden subsystem: its own tick, the real hold check, the real Mailbox send. */
async function looked(options: StrayWorld, looks = 3) {
  const w = strayWorld(options);
  await w.look(looks);
  const seen = { renewals: [...w.renewals], told: await w.told(), why: await w.why() };
  w.stop();
  return seen;
}

describe('the stray-login catcher, through the real Warden', () => {
  it('should renew once and tell the ferret once to retry, and say so in Activity', async () => {
    // Arrange
    const w = strayWorld({ outcome: 'renewed' });

    // Act
    await w.look(4);
    const status = await w.subsystem.status();
    w.stop();

    // Assert
    should(w.renewals).eql(['work:f1']);
    should(await w.told()).eql([STRAY_RETRY_MESSAGE('work')]);
    should(status.actions?.map(action => [action.action, action.outcome])).containDeep([['nudge', 'done']]);
    should(status.ladder).equal(undefined);
  });

  it('should put what the login waits on on the Why line, and send nothing', async () => {
    should(await looked({ outcome: 'needs_you' })).eql({ renewals: ['work:f1'], told: [], why: 'login_waiting' });
  });

  it('should do nothing for a stopped ferret', async () => {
    should(await looked({ outcome: 'renewed', state: 'stopped' })).eql({ renewals: [], told: [], why: undefined });
  });

  it('should do nothing while Logins offers no renewal', async () => {
    should(await looked({})).eql({ renewals: [], told: [], why: undefined });
  });

  it('should do nothing while the machine is under load', async () => {
    should(await looked({ outcome: 'renewed', overloaded: () => true })).eql({
      renewals: [],
      told: [],
      why: undefined,
    });
  });

  it('should hold the word while someone is at the ferret, and send it when they leave', async () => {
    // Arrange
    let viewers = 1;
    const w = strayWorld({ outcome: 'renewed', mode: 'interactive', viewers: () => viewers });
    await w.look(3);
    const during = await w.told();

    // Act
    viewers = 0;
    await w.look(3);
    w.stop();

    // Assert
    should(during).eql([]);
    should(await w.told()).eql([STRAY_RETRY_MESSAGE('work')]);
    should(w.renewals).have.length(1);
  });
});
