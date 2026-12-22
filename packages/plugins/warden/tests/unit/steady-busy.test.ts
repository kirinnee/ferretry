import { describe, it } from 'bun:test';
import should from 'should';
import {
  busyLogins,
  WardenSteadyBusy,
  type BusyRequest,
  type BusyRuntimeRow,
  type SteadyBusyPorts,
} from '../../daemon/lib/index.ts';

const row = (name: string, login = `${name}-login`): BusyRuntimeRow => ({ name, credential: { id: login } });

function world(parts: Partial<SteadyBusyPorts> = {}, working: string[] = []) {
  const sent: BusyRequest[] = [];
  const journal: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  const state = { working, stopped: false };
  const ports: SteadyBusyPorts = {
    catalog: async () => [row('alpha'), row('beta', 'shared'), row('gamma', 'shared')],
    logins: async () => ['alpha-login', 'shared', 'idle-login'],
    working: async () => state.working,
    send: async request => {
      sent.push(request);
      return true;
    },
    stopped: () => state.stopped,
    journal: (type, data) => {
      journal.push({ type, data });
    },
    ...parts,
  };
  return { busy: new WardenSteadyBusy(ports), sent, journal, state };
}

describe('the logins of the working ferrets', () => {
  it('should name each login once, in catalog order, and only for a runtime that is working', () => {
    // Act
    const found = busyLogins(
      [row('alpha'), row('beta', 'shared'), row('gamma', 'shared'), row('delta')],
      new Set(['gamma', 'beta', 'alpha', 'nowhere']),
    );

    // Assert
    should(found).deepEqual(['alpha-login', 'shared']);
  });
});

describe('the busy set Warden tells Usage on its own tick', () => {
  it('should send every login and the busy ones, with no move to prompt it', async () => {
    // Arrange
    const w = world({}, ['alpha', 'nowhere']);

    // Act
    const result = await w.busy.tick();

    // Assert
    should(result).equal('sent');
    should(w.sent).deepEqual([{ logins: ['alpha-login', 'shared', 'idle-login'], busy: ['alpha-login'] }]);
  });

  it('should follow a login from idle to working and back to idle, each on the next tick', async () => {
    // Arrange
    const w = world();

    // Act
    await w.busy.tick();
    w.state.working = ['beta'];
    await w.busy.tick();
    w.state.working = [];
    await w.busy.tick();

    // Assert
    should(w.sent.map(request => request.busy)).deepEqual([[], ['shared'], []]);
  });

  it('should send nothing, and say nothing, while Runtimes, Logins or Usage is not there', async () => {
    // Arrange
    const noRuntimes = world({ catalog: async () => undefined });
    const noLogins = world({ logins: async () => undefined });
    const noUsage = world({ send: async () => false });

    // Act
    const results = [await noRuntimes.busy.tick(), await noLogins.busy.tick(), await noUsage.busy.tick()];

    // Assert
    should(results).deepEqual(['skipped', 'skipped', 'skipped']);
    should([noRuntimes.sent, noLogins.sent, noUsage.sent]).deepEqual([[], [], []]);
    should([...noRuntimes.journal, ...noLogins.journal, ...noUsage.journal]).deepEqual([]);
  });

  for (const [what, fail] of [
    ['Runtimes', { catalog: async (): Promise<never> => Promise.reject(new Error('runtimes is down')) }],
    ['Logins', { logins: async (): Promise<never> => Promise.reject(new Error('logins is down')) }],
    ['Ferrets', { working: async (): Promise<never> => Promise.reject(new Error('ferrets is down')) }],
    ['Usage', { send: async (): Promise<never> => Promise.reject(new Error('usage is down')) }],
  ] as const)
    it(`should never send an empty busy set when ${what} fails: it fails, journals once and tries again next tick`, async () => {
      // Arrange
      const w = world(fail);

      // Act
      const results = [await w.busy.tick(), await w.busy.tick()];

      // Assert
      should(results).deepEqual(['failed', 'failed']);
      should(w.journal.length).equal(1);
      should(w.journal[0]?.type).equal('warden.steady_busy_failed');
      should(w.sent.filter(request => request.busy.length === 0 && what !== 'Usage')).deepEqual([]);
    });

  it('should journal again after a success broke the run of failures', async () => {
    // Arrange
    let down = true;
    const w = world({
      working: async () => (down ? Promise.reject(new Error('ferrets is down')) : []),
    });

    // Act
    await w.busy.tick();
    await w.busy.tick();
    down = false;
    const healed = await w.busy.tick();
    down = true;
    await w.busy.tick();

    // Assert
    should(healed).equal('sent');
    should(w.journal.length).equal(2);
  });

  it('should skip a tick that starts while another is still reading, and run the next one after it', async () => {
    // Arrange
    let release: () => void = () => undefined;
    const slow = new Promise<boolean>(resolve => {
      release = () => resolve(true);
    });
    let calls = 0;
    const w = world({
      send: async () => {
        calls += 1;
        return calls === 1 ? await slow : true;
      },
    });

    // Act
    const first = w.busy.tick();
    const overlapping = await w.busy.tick();
    release();
    const done = await first;
    const after = await w.busy.tick();

    // Assert
    should([overlapping, done, after]).deepEqual(['skipped', 'sent', 'sent']);
    should(calls).equal(2);
  });

  it('should not run once stopped, and not send what it read just as the stop came', async () => {
    // Arrange
    const before = world();
    before.state.stopped = true;
    const w = world({
      working: async () => {
        w.state.stopped = true;
        return ['alpha'];
      },
    });

    // Act
    const results = [await before.busy.tick(), await w.busy.tick()];

    // Assert
    should(results).deepEqual(['skipped', 'skipped']);
    should([before.sent, w.sent]).deepEqual([[], []]);
  });
});
