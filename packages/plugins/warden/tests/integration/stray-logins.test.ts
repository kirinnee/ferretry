import { describe, it } from 'bun:test';
import should from 'should';
import { strayWorld, type StrayWorld } from '../support/stray.ts';

/** The real Warden's tick and state: no Conversation send may be attempted by the no-send fallback. */
async function looked(options: StrayWorld, looks = 3) {
  const w = strayWorld(options);
  await w.look(looks);
  const seen = { renewals: [...w.renewals], told: await w.told(), why: await w.why() };
  w.stop();
  return seen;
}

describe('the stray-login catcher, through the real Warden', () => {
  it('should use the no-send fallback and record renewal only on Why when no suitable inbox-only path exists', async () => {
    const w = strayWorld({ outcome: 'renewed', mode: 'interactive' });
    await w.look(3);
    const status = await w.subsystem.status();
    w.stop();
    should(w.renewals).eql(['work:f1']);
    should(w.sendCalls).eql([]);
    should(await w.told()).eql([]);
    should(await w.why()).equal('login_renewed');
    should(status.actions?.filter(action => action.action === 'nudge') ?? []).eql([]);
  });
  it('should renew once and keep the unsent retry on Why without an Activity claim', async () => {
    // Arrange
    const w = strayWorld({ outcome: 'renewed' });

    // Act
    await w.look(4);
    const status = await w.subsystem.status();
    w.stop();

    // Assert
    should(w.renewals).eql(['work:f1']);
    should(await w.told()).eql([]);
    should(status.actions?.filter(action => action.action === 'nudge') ?? []).eql([]);
    should(status.ladder?.map(row => row.step)).eql(['login_renewed']);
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

  it('should never send a retry even after an owner releases the screen', async () => {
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
    should(await w.told()).eql([]);
    should(w.renewals).have.length(1);
  });
});
