import { describe, it } from 'bun:test';
import should from 'should';
import {
  adoptIntoScopeCommand,
  busAddressOf,
  FAILURE_BACKOFF_MS,
  guardAwaiting,
  type CgroupCommandResult,
  placementSentence,
  sliceOfCgroup,
  type TmuxServerPlacementOutcome,
  TmuxServerPlacement,
  type TmuxServerPlacementPorts,
  tmuxScopeFinding,
  TmuxServerScopeSlot,
  tmuxServerScopeName,
} from '../../../../daemon/lib/cgroups/index.ts';

/**
 * The daemon's terminal server leaves the daemon's own unit (2026-12-16: one `systemctl --user stop fyd`
 * stopped every pane scope tmux had made `PartOf=fyd.service`, and 29 ferrets exited 143/129).
 */

const DAEMON = '/user.slice/user-1000.slice/user@1000.service/app.slice/fyd.service';
const BUS = 'unix:path=/run/user/1000/bus';
const MOVED = '/user.slice/user-1000.slice/user@1000.service/app.slice/x-tmux-1.scope';

function world(
  overrides: Partial<TmuxServerPlacementPorts> & { readonly at?: string; readonly answer?: CgroupCommandResult } = {},
) {
  const clock = { at: 1_000_000 };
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
    busAddress: () => BUS,
    startEmptyServer: async () => true,
    pause: async () => undefined,
    now: () => clock.at,
    ...overrides,
  };
  return { ran, clock, placement: new TmuxServerPlacement(ports) };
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
      adoptIntoScopeCommand({ scope: tmuxServerScopeName('abc123'), slice: 'app.slice', pid: 8737, busAddress: BUS }),
    ]);
    // The kernel gives a child none of the daemon's environment, so the call names the bus itself (FT-15a).
    should(ran[0]?.slice(0, 3)).deepEqual(['busctl', `--address=${BUS}`, 'call']);
    should(ran[0]).not.containEql('--user');
    should(ran[0]).containDeep(['StartTransientUnit', 'PIDs', 'au', '1', '8737', 'Slice', 's', 'app.slice']);
    should(tmuxServerScopeName('abc123')).match(/^[a-z-]+-tmux-abc123\.scope$/u);
  });

  it('asks that one program ended for lack of memory does not stop the scope that holds every ferret', async () => {
    // Arrange
    const { ran, placement } = world();
    const older: (readonly string[])[] = [];
    const before253 = world({
      commands: {
        execute: async argv => {
          older.push(argv);
          return argv.includes('OOMPolicy')
            ? { code: 1, stdout: '', stderr: 'Call failed: Cannot set property OOMPolicy, or unknown property.\n' }
            : { code: 0, stdout: '', stderr: '' };
        },
      },
    });

    // Act
    await placement.ensure();
    const outcome = await before253.placement.ensure();

    // Assert: four properties are counted and four are there, the array of auxiliary units is empty.
    should(ran).have.length(1);
    should(ran[0]?.[10]).equal('4');
    should(ran[0]?.slice(-4)).deepEqual(['OOMPolicy', 's', 'continue', '0']);
    // An older systemd refuses it by name: asked once more without, and the server is moved all the same.
    should(outcome.kind).equal('placed');
    should(older.map(argv => [argv[10], argv.includes('OOMPolicy')])).deepEqual([
      ['4', true],
      ['3', false],
    ]);
  });

  it('leaves a server that is already elsewhere alone, and does nothing while no server runs', async () => {
    // Arrange
    const moved = world({ at: MOVED });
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
    const garbled = world({
      commands: {
        execute: async () => {
          throw 'not an error';
        },
      },
    });

    // Act / Assert
    should(await refused.placement.ensure()).deepEqual({ kind: 'failed', reason: 'Call failed: Connection timed out' });
    should(await silent.placement.ensure()).deepEqual({ kind: 'failed', reason: 'busctl exited with status 4' });
    should(await thrown.placement.ensure()).deepEqual({ kind: 'failed', reason: 'busctl did not answer' });
    should(await gone.placement.ensure()).containDeep({ kind: 'failed' });
    should(await garbled.placement.ensure()).deepEqual({ kind: 'failed', reason: 'not an error' });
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

describe('a move the manager accepted but has not run yet', () => {
  it('is not asked for twice at once, a new server is looked at afresh, and a move that never happened is said and asked for again', async () => {
    // Arrange: the job is queued, so the pid still reads as the daemon's (measured on systemd 255).
    let pid = 8737;
    let at = DAEMON;
    const { ran, placement } = world({
      serverPid: async () => pid,
      placement: { placement: async () => `0::${at}\n` },
    });

    // Act
    const first = await placement.ensure();
    at = MOVED;
    const done = await placement.ensure();
    at = DAEMON;
    pid = 9001;
    const reborn = await placement.ensure();
    const stuck = await placement.ensure();
    const again = await placement.ensure();

    // Assert
    should(first.kind).equal('placed');
    should(done).deepEqual({ kind: 'elsewhere' });
    should(reborn.kind).equal('placed');
    should(stuck).deepEqual({
      kind: 'failed',
      reason: "the user manager accepted moving terminal server 9001 but it is still in the daemon's own unit",
    });
    should(again.kind).equal('placed');
    should(ran).have.length(3);
  });
});

describe('what the daemon log says about a look', () => {
  it('names a move and a failure, and nothing for a look that did nothing', () => {
    // Arrange / Act / Assert
    should(placementSentence({ kind: 'placed', scope: 'x-tmux-1.scope' })).match(/moved into x-tmux-1\.scope/u);
    should(placementSentence({ kind: 'failed', reason: 'refused' })).match(/would stop its panes: refused$/u);
    should(placementSentence({ kind: 'elsewhere' })).be.undefined();
    should(placementSentence({ kind: 'no-server' })).be.undefined();
    should(placementSentence({ kind: 'no-bus' })).be.undefined();
  });
});

describe('the bus of the user manager', () => {
  it('is the session bus address the daemon holds, else XDG_RUNTIME_DIR/bus, else nothing', () => {
    // Arrange / Act / Assert
    should(
      busAddressOf({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/7/bus', XDG_RUNTIME_DIR: '/run/user/9' }),
    ).equal('unix:path=/run/user/7/bus');
    should(busAddressOf({ DBUS_SESSION_BUS_ADDRESS: '', XDG_RUNTIME_DIR: '/run/user/9' })).equal(
      'unix:path=/run/user/9/bus',
    );
    should(busAddressOf({ XDG_RUNTIME_DIR: '/run/user/9' })).equal('unix:path=/run/user/9/bus');
    should(busAddressOf({ XDG_RUNTIME_DIR: 'run/user/9' })).be.undefined();
    should(busAddressOf({})).be.undefined();
  });

  it('says so, and runs nothing, when the daemon has no way to reach it', async () => {
    // Arrange
    const { ran, placement } = world({ busAddress: () => undefined });

    // Act
    const outcome = await placement.ensure();

    // Assert
    should(outcome).deepEqual({ kind: 'no-bus' });
    should(ran).be.empty();
  });

  it('does not start an empty server when there is no bus to move it with, and says so as the latest look', async () => {
    // Arrange: no server runs and the daemon (a container) has no bus.
    let started = 0;
    const { ran, placement } = world({
      busAddress: () => undefined,
      serverPid: async () => undefined,
      startEmptyServer: async () => {
        started += 1;
        return true;
      },
    });

    // Act
    const outcome = await placement.secure();

    // Assert
    should(outcome).deepEqual({ kind: 'no-bus' });
    should(started).equal(0);
    should(ran).be.empty();
    should(placement.latest()).deepEqual({ kind: 'no-bus' });
  });
});

describe('a failure that is believed for a while', () => {
  it('is not retried by the next opens within the backoff, keeps the doctor saying it, and is retried once it has passed', async () => {
    // Arrange: the manager refuses (a wedged user manager answers after its whole timeout).
    let answer: CgroupCommandResult = { code: 1, stdout: '', stderr: 'Call failed: Connection timed out\n' };
    let asked = 0;
    let at = DAEMON;
    const { clock, placement } = world({
      placement: { placement: async () => `0::${at}\n` },
      commands: {
        execute: async () => {
          asked += 1;
          if (answer.code === 0) at = MOVED;
          return answer;
        },
      },
    });

    // Act
    const first = await placement.secure();
    clock.at += FAILURE_BACKOFF_MS - 1;
    const second = await placement.secure();
    const third = await placement.secure();
    const duringBackoff = placement.latest();
    clock.at += 1;
    answer = { code: 0, stdout: 'o "/job/1"\n', stderr: '' };
    const after = await placement.secure();

    // Assert
    should(first).deepEqual({ kind: 'failed', reason: 'Call failed: Connection timed out' });
    should(second).equal(first);
    should(third).equal(first);
    should(asked).equal(2);
    should(duringBackoff).equal(first);
    should(tmuxScopeFinding(duringBackoff)?.state).equal('warn');
    should(after.kind).equal('placed');
  });

  it('is believed for a minute, a number that is two ticks of the backstop timer', () => {
    should(FAILURE_BACKOFF_MS).equal(60_000);
  });

  it('covers a move the manager accepts but never makes, and then asks the manager again rather than trusting the answer', async () => {
    // Arrange: accepted, but the server never leaves the daemon's unit (a daemon in an SSH session scope).
    const { ran, clock, placement } = world();

    // Act
    const stuck = await placement.secure();
    const held = await placement.secure();
    clock.at += FAILURE_BACKOFF_MS;
    const again = await placement.secure();

    // Assert
    should(stuck.kind).equal('failed');
    should(held).equal(stuck);
    should(again.kind).equal('failed');
    should(ran).have.length(2);
  });

  it('is forgotten when a later look does not fail, so a recovered server is secured at once', async () => {
    // Arrange: refused once, then the tick finds the server in a scope (moved by hand).
    let at = DAEMON;
    let asked = 0;
    const { placement } = world({
      placement: { placement: async () => `0::${at}\n` },
      commands: {
        execute: async () => {
          asked += 1;
          return { code: 1, stdout: '', stderr: 'no' };
        },
      },
    });
    const failed = await placement.secure();
    at = MOVED;

    // Act
    const looked = await placement.ensure();
    const next = await placement.secure();

    // Assert: no wait for the backoff to pass, and the doctor no longer warns.
    should(failed.kind).equal('failed');
    should(looked).deepEqual({ kind: 'elsewhere' });
    should(next).deepEqual({ kind: 'elsewhere' });
    should(asked).equal(1);
  });
});

describe('the guard of a placement still being worked out', () => {
  it('holds a command until the placement is known, then secures through it and reports the outcome', async () => {
    // Arrange
    let known: (value: { secure: () => Promise<TmuxServerPlacementOutcome> } | undefined) => void = () => undefined;
    const pending = new Promise<{ secure: () => Promise<TmuxServerPlacementOutcome> } | undefined>(resolve => {
      known = resolve;
    });
    const events: string[] = [];
    const guard = guardAwaiting(pending, outcome => events.push(`report ${outcome.kind}`));

    // Act: asked in the instant before the placement exists.
    const asked = guard.secure().then(() => events.push('released'));
    await Promise.resolve();
    await Promise.resolve();
    events.push('still waiting');
    known({
      secure: async () => {
        events.push('secure');
        return { kind: 'elsewhere' };
      },
    });
    await asked;

    // Assert
    should(events).deepEqual(['still waiting', 'secure', 'report elsewhere', 'released']);
  });

  it('lets a command through, reporting nothing, where there is no placement', async () => {
    // Arrange
    const reported: unknown[] = [];

    // Act
    await guardAwaiting(Promise.resolve(undefined), outcome => reported.push(outcome)).secure();

    // Assert
    should(reported).be.empty();
  });
});

describe('securing the terminal server before the first pane', () => {
  it('starts an empty server when none runs, moves it, and returns only once the manager has moved it', async () => {
    // Arrange: no server; once started its pid reads as the daemon's for two looks, then as the new scope's.
    let started = false;
    let looks = 0;
    const pauses: number[] = [];
    const { ran, placement } = world({
      serverPid: async () => (started ? 8737 : undefined),
      startEmptyServer: async () => {
        started = true;
        return true;
      },
      placement: {
        placement: async () => {
          looks += 1;
          return `0::${looks <= 4 ? DAEMON : MOVED}\n`;
        },
      },
      pause: async ms => void pauses.push(ms),
    });

    // Act
    const outcome = await placement.secure();

    // Assert
    should(outcome).deepEqual({ kind: 'placed', scope: tmuxServerScopeName('abc123') });
    should(ran).have.length(1);
    should(pauses.length).be.greaterThan(0);
    should(placement.latest()).deepEqual(outcome);
  });

  it('leaves a server that is already in its own scope alone', async () => {
    // Arrange
    const { ran, placement } = world({ at: MOVED });

    // Act
    const outcome = await placement.secure();

    // Assert
    should(outcome).deepEqual({ kind: 'elsewhere' });
    should(ran).be.empty();
  });

  it('says so when the server cannot be started, and when the manager accepts the move but never makes it', async () => {
    // Arrange
    const nostart = world({ serverPid: async () => undefined, startEmptyServer: async () => false });
    const stuck = world();

    // Act
    const first = await nostart.placement.secure();
    const second = await stuck.placement.secure();

    // Assert
    should(first).deepEqual({ kind: 'failed', reason: 'the terminal server could not be started empty' });
    should(second).deepEqual({
      kind: 'failed',
      reason: "the user manager accepted moving terminal server 8737 but it is still in the daemon's own unit",
    });
    should(stuck.placement.latest()).deepEqual(second);
  });

  it('treats a server that cannot be read while settling as still unmoved, and shares one move among simultaneous callers', async () => {
    // Arrange
    let reads = 0;
    const { ran, placement } = world({
      placement: {
        placement: async () => {
          reads += 1;
          if (reads === 1) return `0::${DAEMON}\n`;
          throw new Error('gone');
        },
      },
    });

    // Act
    const [a, b] = await Promise.all([placement.secure(), placement.secure()]);

    // Assert: the second look could not be read, which is not "still in the daemon's unit".
    should(a).deepEqual(b);
    should(a.kind).equal('placed');
    should(ran).have.length(1);
  });

  it('keeps no latest answer before any look', () => {
    should(world().placement.latest()).be.undefined();
  });
});

describe('the slot the terminal port asks', () => {
  it('does nothing unbound, asks the guard once bound, and never lets a failing guard refuse a launch', async () => {
    // Arrange
    const slot = new TmuxServerScopeSlot();
    const asked: number[] = [];

    // Act
    await slot.secure();
    slot.bind({ secure: async () => void asked.push(1) });
    await slot.secure();
    slot.bind({
      secure: async () => {
        throw new Error('manager gone');
      },
    });
    await slot.secure();

    // Assert
    should(asked).have.length(1);
  });
});

describe('what the doctor says of the terminal server scope', () => {
  it('says nothing before a look or without a server, is fine once moved, and warns with the reason when it could not be', () => {
    // Arrange / Act / Assert
    should(tmuxScopeFinding(undefined)).be.undefined();
    should(tmuxScopeFinding({ kind: 'no-server' })).be.undefined();
    const noBus = tmuxScopeFinding({ kind: 'no-bus' });
    should(noBus).containDeep({ state: 'ok', requirement: 'capability' });
    should(noBus?.detail).not.match(/would stop every pane/u);
    should(noBus?.detail).match(/nothing is moved/u);
    should(tmuxScopeFinding({ kind: 'elsewhere' })).containDeep({ state: 'ok', requirement: 'capability' });
    should(tmuxScopeFinding({ kind: 'placed', scope: 'x-tmux-1.scope' })?.detail).match(/stops no pane/u);
    const failed = tmuxScopeFinding({ kind: 'failed', reason: 'Call failed: refused' });
    should(failed).containDeep({ state: 'warn', requirement: 'capability' });
    should(failed?.detail).match(/would stop every pane: Call failed: refused$/u);
    should(failed?.fix).match(/systemctl --user show-environment/u);
  });
});
