import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { WardenStrayLogins } from '../../daemon/lib/stray-logins.ts';
import { currentStrayTarget } from '../../daemon/stray-logins.ts';

type Signal = { ferret: string; login: string; signIn?: number };
const failure = (ferret = 'f1', login = 'work', signIn: number | undefined = 3): Signal => ({
  ferret,
  login,
  ...(signIn === undefined ? {} : { signIn }),
});
const flush = async () => {
  for (let n = 0; n < 100; n++) await Promise.resolve();
};

function rig() {
  const clock = fixedClock();
  const state = {
    signals: [failure()],
    current: new Map<string, Signal>([
      ['f1', failure()],
      ['f2', failure('f2')],
    ]),
    logins: new Set(['work', 'other']),
    paused: false,
    enabled: true,
    held: false,
  };
  let memory: Readonly<Record<string, readonly string[]>> = {};
  const calls: string[] = [],
    sent: string[] = [];
  const ports = {
    allowed: async () => ({ enabled: state.enabled, mayNudge: true }),
    paused: () => state.paused,
    renewer:
      () =>
      async (login: string, reporter: string): Promise<string> => {
        calls.push(`${login}:${reporter}`);
        return 'renewed';
      },
    failing: async () => state.signals as never,
    known: async () => new Set(['f1', 'f2']),
    knownLogins: async (): Promise<ReadonlySet<string> | undefined> => state.logins,
    current: async (ferret: string) => state.current.get(ferret),
    live: async (ferret: string) => state.current.has(ferret),
    held: async () => (state.held ? 'held' : undefined),
    tell: async (ferret: string) => {
      sent.push(ferret);
    },
    noted: async () => {},
    after: (ms: number, fn: () => void) => clock.after(ms as never, fn),
    memory: {
      read: async () => memory,
      write: async (next: typeof memory) => {
        memory = next;
      },
    },
    record: () => {},
  };
  return { state, ports, clock, calls, sent, memory: () => memory, catcher: new WardenStrayLogins(ports) };
}

describe('stray-login review regressions', () => {
  test('a cleared login-ended prompt while persisting prevents renewal through the production reader', async () => {
    const w = rig();
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('f1'), state: 'idle', login: 'work' as never });
    ferrets.setPrompt(ferretId('f1'), {
      dialog: {
        id: '0123456789abcdef',
        harness: 'claude',
        kind: 'login-ended',
        title: 'Login ended',
        options: [],
        escape: 'dismiss',
      },
    });
    w.ports.current = async id => {
      const target = await currentStrayTarget(
        {
          ferrets,
          logins: () => ({ list: async () => ({ logins: [{ id: 'work', signInCounter: 3 }] }) }),
          runtimes: () => undefined,
        },
        id,
      );
      return target === undefined ? undefined : { ...target, ferret: id };
    };
    const save = w.ports.memory.write;
    w.ports.memory.write = async rows => {
      await save(rows);
      if (rows['f1|work|3']?.[0] === 'renewing') ferrets.setPrompt(ferretId('f1'), {});
    };
    await w.catcher.look();
    expect(w.calls).toEqual([]);
    expect(w.memory()).toEqual({});
    expect(w.catcher.why('f1')).toBeUndefined();
  });

  for (const gate of ['enabled', 'paused'] as const)
    test(`rechecks ${gate} after the final target lookup before renewal`, async () => {
      const w = rig();
      let reads = 0;
      w.ports.current = async id => {
        if (++reads === 2) w.state[gate] = gate === 'paused';
        return w.state.current.get(id);
      };
      await w.catcher.look();
      expect(w.calls).toEqual([]);
      expect(w.memory()).toEqual({});
      w.state.enabled = true;
      w.state.paused = false;
      await w.catcher.look();
      expect(w.calls).toEqual(['work:f1']);
    });

  test('persists the fresh counter when inventory is unknown so the next sign-in still renews', async () => {
    const w = rig();
    w.state.signals = [{ ferret: 'f1', login: 'work' }];
    const { tell: _tell, ...ports } = w.ports;
    let atCall: ReturnType<typeof w.memory> = {};
    ports.renewer = () => async (login, reporter) => {
      atCall = w.memory();
      w.calls.push(`${login}:${reporter}`);
      return 'renewed';
    };
    await new WardenStrayLogins(ports).look();
    expect(w.calls).toEqual(['work:f1']);
    expect(atCall).toEqual({ 'f1|work|3': ['renewing'] });
    expect(w.memory()).toEqual({ 'f1|work|3': ['owed'] });
    w.state.signals = [failure('f1', 'work', 4)];
    w.state.current.set('f1', failure('f1', 'work', 4));
    ports.renewer = w.ports.renewer;
    await new WardenStrayLogins(ports).look();
    expect(w.calls).toEqual(['work:f1', 'work:f1']);
    expect(w.memory()).toEqual({ 'f1|work|4': ['owed'] });
  });

  test('a counter learned only after persistence cannot spend an unknown episode on a later sign-in', async () => {
    const w = rig();
    w.state.signals = [{ ferret: 'f1', login: 'work' }];
    w.state.current.set('f1', w.state.signals[0] ?? failure());
    const save = w.ports.memory.write;
    w.ports.memory.write = async rows => {
      await save(rows);
      if (rows['f1|work|unknown']?.[0] === 'renewing') w.state.current.set('f1', failure());
    };
    await w.catcher.look();
    expect(w.calls).toEqual([]);
    expect(w.memory()).toEqual({});
    await w.catcher.look();
    expect(w.calls).toEqual(['work:f1']);
    expect(Object.keys(w.memory())).toEqual(['f1|work|3']);
  });

  test('bounds a hung renewal, persists its attempt and moves on to another reporter', async () => {
    const w = rig();
    w.state.signals.push(failure('f2', 'other'));
    w.state.current.set('f2', failure('f2', 'other'));
    w.ports.renewer = () => async (login, reporter) => {
      w.calls.push(`${login}:${reporter}`);
      return login === 'work' ? await new Promise<string>(() => {}) : 'renewed';
    };
    let finished = false;
    const look = w.catcher.look().then(() => {
      finished = true;
    });
    await flush();
    expect(w.memory()['f1|work|3']).toEqual(['renewing']);
    await w.clock.advance(10_000);
    await flush();
    expect(finished).toBe(true);
    await look;
    expect(w.calls).toEqual(['work:f1', 'other:f2']);
    expect(w.catcher.why('f1')).toBe('login_lapsed');
    await new WardenStrayLogins(w.ports).look();
    expect(w.calls).toHaveLength(2);
    expect(w.clock.pending()).toBe(0);
  });

  test('rechecks load after renewal and preserves the owed retry until released', async () => {
    const w = rig();
    w.state.signals.push(failure('f2'));
    w.ports.renewer = () => async (login, reporter) => {
      w.calls.push(`${login}:${reporter}`);
      w.state.paused = true;
      return 'renewed';
    };
    await w.catcher.look();
    expect(w.calls).toEqual(['work:f1']);
    expect(w.sent).toEqual([]);
    expect(w.memory()['f1|work|3']).toEqual(['owed']);
    w.state.paused = false;
    w.state.signals = [];
    await w.catcher.look();
    expect(w.sent).toEqual(['f1']);
  });

  test('rechecks each reporter before renewing after inventory or another renewal', async () => {
    const w = rig();
    w.state.signals.push(failure('f2', 'other'));
    w.state.current.set('f2', failure('f2', 'other'));
    w.ports.renewer = () => async (login, reporter) => {
      w.calls.push(`${login}:${reporter}`);
      w.state.current.delete('f2');
      return 'renewed';
    };
    await w.catcher.look();
    expect(w.calls).toEqual(['work:f1']);
    expect(w.sent).toEqual(['f1']);
  });

  test('drops an owed retry for a ferret now running on another login', async () => {
    const w = rig();
    w.state.held = true;
    await w.catcher.look();
    w.state.held = false;
    w.state.signals = [];
    w.state.current.set('f1', failure('f1', 'other'));
    await w.catcher.look();
    expect(w.sent).toEqual([]);
  });

  test('renews once for EACH reporter on the same login and episode', async () => {
    const w = rig();
    w.state.signals.push(failure('f2'));
    await w.catcher.look();
    await w.catcher.look();
    expect(w.calls).toEqual(['work:f1', 'work:f2']);
  });

  test('keeps the same durable episode across known, unknown, known counter readings', async () => {
    const w = rig();
    await w.catcher.look();
    w.state.signals = [{ ferret: 'f1', login: 'work' }];
    w.state.current.set('f1', w.state.signals[0] ?? failure());
    await w.catcher.look();
    w.state.signals = [failure()];
    w.state.current.set('f1', failure());
    await new WardenStrayLogins(w.ports).look();
    expect(w.calls).toEqual(['work:f1']);
    expect(w.sent).toEqual(['f1']);
    expect(Object.keys(w.memory())).toEqual(['f1|work|3']);
  });

  test('prunes retired login IDs authoritatively while retaining a configured login that may recur', async () => {
    const w = rig();
    await w.catcher.look();
    w.state.signals = [failure('f1', 'other')];
    w.state.current.set('f1', w.state.signals[0] ?? failure());
    await w.catcher.look();
    expect(Object.keys(w.memory())).toHaveLength(2);
    w.state.logins.delete('work');
    await w.catcher.look();
    expect(Object.keys(w.memory())).toEqual(['f1|other|3']);
  });
});

describe('stray-login persistence and refusal boundaries', () => {
  test('shows the owed renewal on Why when no inbox-only port exists', async () => {
    const w = rig();
    const { tell: _tell, noted: _noted, ...ports } = w.ports;
    const catcher = new WardenStrayLogins(ports);
    await catcher.look();
    expect(w.sent).toEqual([]);
    expect(catcher.why('f1')).toBe('login_renewed');
  });
  test('a target change while persisting prevents renewal without spending its attempt', async () => {
    const w = rig();
    const save = w.ports.memory.write;
    w.ports.memory.write = async rows => {
      await save(rows);
      if (rows['f1|work|3']?.[0] === 'renewing') w.state.current.delete('f1');
    };
    await w.catcher.look();
    expect(w.calls).toEqual([]);
    expect(w.memory()).toEqual({});
    w.state.current.set('f1', failure());
    w.ports.memory.write = save;
    await w.catcher.look();
    expect(w.calls).toEqual(['work:f1']);
  });
  test('a hold while persisting retry acceptance preserves the owed word', async () => {
    const w = rig();
    const save = w.ports.memory.write;
    w.ports.memory.write = async rows => {
      await save(rows);
      if (rows['f1|work|3']?.[0] === 'done') w.state.held = true;
    };
    await w.catcher.look();
    expect(w.sent).toEqual([]);
    expect(w.memory()['f1|work|3']).toEqual(['owed']);
    w.state.held = false;
    w.ports.memory.write = save;
    await w.catcher.look();
    expect(w.sent).toEqual(['f1']);
  });
  test('unknown counters adopt the first known counter and older readings never reopen it', async () => {
    const w = rig();
    w.state.signals = [{ ferret: 'f1', login: 'work' }];
    w.state.current.set('f1', w.state.signals[0] ?? failure());
    await w.catcher.look();
    expect(Object.keys(w.memory())).toEqual(['f1|work|unknown']);
    w.state.signals = [failure()];
    w.state.current.set('f1', failure());
    await new WardenStrayLogins(w.ports).look();
    expect(Object.keys(w.memory())).toEqual(['f1|work|3']);
    w.state.signals = [failure('f1', 'work', 2)];
    await w.catcher.look();
    expect(w.calls).toEqual(['work:f1']);
  });
  test('refuses at capacity rather than evicting live deduplication when inventory is unknown', async () => {
    const w = rig();
    const rows = Object.fromEntries(Array.from({ length: 4096 }, (_, n) => [`f1|old${n}|1`, ['done']]));
    w.ports.memory.read = async () => rows;
    w.ports.knownLogins = async () => undefined;
    await w.catcher.look();
    expect(w.calls).toEqual([]);
    expect(Object.keys(w.memory())).toHaveLength(4096);
  });
  test('a late result after timeout cannot send or change the persisted outcome', async () => {
    const w = rig();
    let finish: (outcome: string) => void = () => {};
    w.ports.renewer = () => async () =>
      await new Promise<string>(resolve => {
        finish = resolve;
      });
    const look = w.catcher.look();
    await flush();
    await w.clock.advance(10_000);
    await look;
    finish('renewed');
    await flush();
    expect(w.memory()['f1|work|3']).toEqual(['lapsed']);
    expect(w.sent).toEqual([]);
  });
});

test('a newer inventory counter that fails current-target recheck must not erase the old deduplication', async () => {
  const w = rig();
  await w.catcher.look();
  w.state.signals = [failure('f1', 'work', 4)];
  await w.catcher.look();
  w.state.signals = [failure()];
  await w.catcher.look();
  expect(w.calls).toEqual(['work:f1']);
});
