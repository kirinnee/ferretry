import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  STRAY_RETRY_MESSAGE,
  type StrayLoginPorts,
  type StraySignal,
  strayPhaseOf,
  strayStep,
  strayWhy,
  WardenStrayLogins,
} from '../../daemon/lib/stray-logins.ts';

/**
 * The stray-login catcher (Warden › Limits, case 16): a ferret on a failed login gets ONE renewal asked for, and ONE word
 * to retry only when the login was renewed. Every refuse path is here: the owner is never told anything by it.
 */

interface World {
  signals: StraySignal[];
  enabled: boolean;
  mayNudge: boolean;
  paused: boolean;
  outcome: string | Error;
  canRenew: boolean;
  held: string | undefined;
  live: boolean;
  known: ReadonlySet<string> | undefined;
  tellFails: boolean;
}

const signal = (over: Partial<StraySignal> = {}): StraySignal => ({ ferret: 'f1', login: 'work', signIn: 3, ...over });

function world(over: Partial<World> = {}) {
  const state: World = {
    signals: [signal()],
    enabled: true,
    mayNudge: true,
    paused: false,
    outcome: 'renewed',
    canRenew: true,
    held: undefined,
    live: true,
    known: new Set(['f1', 'f2']),
    tellFails: false,
    ...over,
  };
  const renewals: string[] = [];
  const told: { ferret: string; message: string; sendId: string }[] = [];
  const noted: string[] = [];
  let reads = 0;
  let memory: Readonly<Record<string, readonly string[]>> = {};
  const clock = fixedClock();
  const ports: StrayLoginPorts = {
    allowed: async () => ({ enabled: state.enabled, mayNudge: state.mayNudge }),
    paused: () => state.paused,
    renewer: () =>
      state.canRenew
        ? async (login, reporter) => {
            renewals.push(`${login}:${reporter}`);
            if (state.outcome instanceof Error) throw state.outcome;
            return state.outcome;
          }
        : undefined,
    failing: async () => {
      reads += 1;
      return state.signals;
    },
    known: async () => state.known,
    knownLogins: async () => new Set(['work']),
    current: async ferret =>
      state.live ? (state.signals.find(signal => signal.ferret === ferret) ?? signal()) : undefined,
    after: (ms, fn) => clock.after(ms as never, fn),
    held: async () => state.held,
    tell: async (ferret, message, sendId) => {
      if (state.tellFails) throw new Error('refused');
      told.push({ ferret, message, sendId });
    },
    noted: async (ferret, outcome) => {
      noted.push(`${ferret}:${outcome}`);
    },
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    record: () => undefined,
  };
  return {
    state,
    renewals,
    told,
    noted,
    reads: () => reads,
    memory: () => memory,
    catcher: new WardenStrayLogins(ports),
  };
}

describe('what the catcher does for one failed login', () => {
  it('should renew a failure it has not tried, tell one that is owed, and rest on everything else', () => {
    should(strayStep(undefined)).equal('renew');
    should(strayStep('owed')).equal('tell');
    for (const phase of ['renewing', 'done', 'waiting', 'ended', 'lapsed']) should(strayStep(phase)).equal('rest');
  });

  it('should owe a retry only for a renewal that happened', () => {
    should(strayPhaseOf('renewed')).equal('owed');
    should(strayPhaseOf('needs_you')).equal('waiting');
    should(strayPhaseOf('ended')).equal('ended');
    for (const outcome of ['no_change', 'refused', 'failed', 'something-new'])
      should(strayPhaseOf(outcome)).equal('lapsed');
  });

  it('should say on the Why line only what is true of the phase', () => {
    should(strayWhy('waiting')).equal('login_waiting');
    should(strayWhy('ended')).equal('login_ended');
    should(strayWhy('lapsed')).equal('login_lapsed');
    should(strayWhy('renewing')).equal('login_lapsed');
    should(strayWhy('owed')).equal('login_renewed');
    should(strayWhy('done')).equal(undefined);
  });
});

describe('the stray-login catcher', () => {
  it('should renew once and tell the ferret once to retry, however many looks see the failure', async () => {
    // Arrange
    const w = world();

    // Act
    await w.catcher.look();
    await w.catcher.look();
    await w.catcher.look();

    // Assert
    should(w.renewals).eql(['work:f1']);
    should(w.told).eql([{ ferret: 'f1', message: STRAY_RETRY_MESSAGE('work'), sendId: 'warden-stray:f1|work|3' }]);
    should(STRAY_RETRY_MESSAGE('work')).equal('Your login work was renewed. Retry your last step once.');
    should(w.noted).eql(['f1:done']);
    should(w.catcher.why('f1')).equal(undefined);
  });

  it('should not renew or tell again when the same sign-in fails a second time', async () => {
    // Arrange: told once, the screen clears, then the same sign-in fails again
    const w = world();
    await w.catcher.look();
    w.state.signals = [];
    await w.catcher.look();
    w.state.signals = [signal()];

    // Act
    await w.catcher.look();

    // Assert
    should(w.renewals).have.length(1);
    should(w.told).have.length(1);
  });

  it('should try again after a new sign-in, and forget the older one', async () => {
    // Arrange
    const w = world();
    await w.catcher.look();
    w.state.signals = [signal({ signIn: 4 })];

    // Act
    await w.catcher.look();

    // Assert
    should(w.renewals).have.length(2);
    should(Object.keys(w.memory())).eql(['f1|work|4']);
  });

  it('should ask once for each ferret on the same login, and tell both', async () => {
    // Arrange
    const w = world({ signals: [signal(), signal({ ferret: 'f2' })] });

    // Act
    await w.catcher.look();

    // Assert
    should(w.renewals).eql(['work:f1', 'work:f2']);
    should(w.told.map(word => word.ferret)).eql(['f1', 'f2']);
  });

  for (const [outcome, why] of [
    ['needs_you', 'login_waiting'],
    ['ended', 'login_ended'],
    ['no_change', 'login_lapsed'],
    ['refused', 'login_lapsed'],
  ] as const)
    it(`should send nothing and say why when the answer is ${outcome}`, async () => {
      // Arrange
      const w = world({ outcome });

      // Act
      await w.catcher.look();
      await w.catcher.look();

      // Assert
      should(w.told).eql([]);
      should(w.renewals).have.length(1);
      should(w.catcher.why('f1')).equal(why);
    });

  it('should read a renewal that threw as not renewed, and never ask again', async () => {
    // Arrange
    const w = world({ outcome: new Error('boom') });

    // Act
    await w.catcher.look();
    await w.catcher.look();

    // Assert
    should(w.renewals).have.length(1);
    should(w.told).eql([]);
    should(w.catcher.why('f1')).equal('login_lapsed');
  });

  it('should drop the Why line once the failure is gone', async () => {
    // Arrange
    const w = world({ outcome: 'needs_you' });
    await w.catcher.look();
    w.state.signals = [];

    // Act
    await w.catcher.look();

    // Assert
    should(w.catcher.why('f1')).equal(undefined);
  });

  it('should do nothing at all when Logins offers no renewal', async () => {
    // Arrange
    const w = world({ canRenew: false });

    // Act
    await w.catcher.look();

    // Assert
    should(w.reads()).equal(0);
    should(w.told).eql([]);
    should(w.memory()).eql({});
  });

  it('should do nothing while the Warden is off, and clear what it said', async () => {
    // Arrange
    const w = world({ outcome: 'needs_you' });
    await w.catcher.look();
    w.state.enabled = false;
    w.state.signals = [signal({ signIn: 4 })];

    // Act
    await w.catcher.look();

    // Assert
    should(w.renewals).have.length(1);
    should(w.catcher.why('f1')).equal(undefined);
  });

  it('should defer everything while the machine is under load', async () => {
    // Arrange
    const w = world({ paused: true });

    // Act
    await w.catcher.look();
    const during = { renewals: w.renewals.length, told: w.told.length };
    w.state.paused = false;
    await w.catcher.look();

    // Assert
    should(during).eql({ renewals: 0, told: 0 });
    should(w.told).have.length(1);
  });

  it('should hold the word while a person has the screen, and send it once when they let go', async () => {
    // Arrange
    const w = world({ held: 'someone has its own screen open' });

    // Act
    await w.catcher.look();
    await w.catcher.look();
    const during = w.told.length;
    w.state.held = undefined;
    w.state.signals = [];
    await w.catcher.look();
    await w.catcher.look();

    // Assert
    should(during).equal(0);
    should(w.renewals).have.length(1);
    should(w.told).have.length(1);
  });

  it('should never send the word to a ferret that stopped before it could be told', async () => {
    // Arrange
    const w = world({ held: 'held' });
    await w.catcher.look();
    w.state.held = undefined;
    w.state.live = false;

    // Act
    await w.catcher.look();
    w.state.live = true;
    await w.catcher.look();

    // Assert
    should(w.told).eql([]);
  });

  it('should send no word when the Warden may not nudge alone, not even later', async () => {
    // Arrange
    const w = world({ mayNudge: false });

    // Act
    await w.catcher.look();
    w.state.mayNudge = true;
    await w.catcher.look();

    // Assert
    should(w.renewals).have.length(1);
    should(w.told).eql([]);
  });

  it('should never retype a word whose delivery failed', async () => {
    // Arrange
    const w = world({ tellFails: true });
    await w.catcher.look();
    w.state.tellFails = false;

    // Act
    await w.catcher.look();

    // Assert
    should(w.told).eql([]);
    should(w.noted).eql(['f1:failed']);
  });

  it('should forget a ferret that left the roster, and keep everything while the roster is not whole', async () => {
    // Arrange
    const w = world();
    await w.catcher.look();
    w.state.signals = [];
    w.state.known = undefined;
    await w.catcher.look();
    const kept = Object.keys(w.memory());
    w.state.known = new Set();

    // Act
    await w.catcher.look();

    // Assert
    should(kept).eql(['f1|work|3']);
    should(w.memory()).eql({});
  });
});
