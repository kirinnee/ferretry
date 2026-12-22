import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { WardenStrayLogins } from '../../daemon/lib/stray-logins.ts';
import { currentStrayTarget } from '../../daemon/stray-logins.ts';

const dialog = (kind = 'login-ended') => ({
  id: '0123456789abcdef',
  harness: 'claude',
  kind,
  title: 'Login ended',
  options: [],
  escape: 'dismiss',
});

function world() {
  const clock = fixedClock();
  const ferrets = new FakeFerrets();
  const id = ferretId('f1');
  ferrets.add({ id, state: 'idle', login: 'work' as never });
  ferrets.setPrompt(id, { dialog: dialog() });
  const state = {
    enabled: true as boolean | undefined,
    paused: false as boolean | undefined,
    counter: 4 as number | undefined,
    listed: true,
    duringPrompt: () => {},
    staged: () => {},
  };
  let memory: Readonly<Record<string, readonly string[]>> = { 'f1|work|3': ['lapsed'] };
  const calls: string[] = [];
  const ports = {
    allowed: async () => ({ enabled: state.enabled as boolean, mayNudge: true }),
    paused: () => state.paused as boolean,
    renewer: () => async (login: string, reporter: string) => {
      calls.push(`${login}:${reporter}:${state.counter}`);
      return 'renewed';
    },
    failing: async () => [{ ferret: 'f1', login: 'work', signIn: 4 }],
    known: async () => new Set(['f1']),
    knownLogins: async () => new Set(['work']),
    current: async (ferret: string) =>
      await currentStrayTarget(
        {
          ferrets: {
            get: async target => await ferrets.get(target),
            prompt: async target => {
              const prompt = await ferrets.prompt(target);
              state.duringPrompt();
              return prompt;
            },
          },
          logins: () => ({
            list: async () => ({ logins: state.listed ? [{ id: 'work', signInCounter: state.counter }] : [] }),
          }),
          runtimes: () => undefined,
        },
        ferret,
      ),
    held: async () => undefined,
    after: (ms: number, action: () => void) => clock.after(ms as never, action),
    memory: {
      read: async () => memory,
      write: async (rows: typeof memory) => {
        memory = rows;
        if (rows['f1|work|4']?.[0] === 'renewing') state.staged();
      },
    },
    record: () => {},
  };
  return { state, ports, ferrets, id, calls, memory: () => memory, catcher: new WardenStrayLogins(ports) };
}

test('r3: a counter disappearing at the final read defers and preserves earlier deduplication', async () => {
  const w = world();
  w.state.staged = () => {
    w.state.counter = undefined;
  };
  await w.catcher.look();
  expect(w.calls).toEqual([]);
  expect(w.memory()).toEqual({ 'f1|work|3': ['lapsed'] });
  w.state.staged = () => {};
  w.state.counter = 4;
  await new WardenStrayLogins(w.ports).look();
  await new WardenStrayLogins(w.ports).look();
  expect(w.calls).toEqual(['work:f1:4']);
  expect(w.memory()).toEqual({ 'f1|work|4': ['owed'] });
});

test('r3: a ferret stopping during the final recorded-prompt read cannot renew', async () => {
  const w = world();
  w.state.staged = () => {
    w.state.duringPrompt = () => {
      w.ferrets.setState(w.id, 'stopped');
    };
  };
  await w.catcher.look();
  expect(w.calls).toEqual([]);
  expect(w.memory()).toEqual({ 'f1|work|3': ['lapsed'] });
});

type World = ReturnType<typeof world>;
const changes: readonly [string, (w: World) => void][] = [
  [
    'ferret missing',
    w => {
      w.ferrets.get = async () => undefined;
    },
  ],
  [
    'ferret identity changed',
    w => {
      w.ferrets.add({ id: w.id, state: 'idle', login: 'work' as never });
      const get = w.ferrets.get.bind(w.ferrets);
      w.ferrets.get = async id => {
        const row = await get(id);
        return row && { ...row, id: ferretId('f2') };
      };
    },
  ],
  [
    'lifecycle missing',
    w => {
      w.ferrets.add({ id: w.id, state: undefined as never, login: 'work' as never });
      const get = w.ferrets.get.bind(w.ferrets);
      w.ferrets.get = async id => {
        const row = await get(id);
        return row && { ...row, state: undefined as never };
      };
    },
  ],
  [
    'lifecycle stopped',
    w => {
      w.ferrets.setState(w.id, 'stopped');
    },
  ],
  [
    'login missing',
    w => {
      w.ferrets.add({ id: w.id, state: 'idle' });
    },
  ],
  [
    'login changed',
    w => {
      w.ferrets.add({ id: w.id, state: 'idle', login: 'other' as never });
    },
  ],
  [
    'login row missing',
    w => {
      w.state.listed = false;
    },
  ],
  [
    'counter missing',
    w => {
      w.state.counter = undefined;
    },
  ],
  [
    'counter changed',
    w => {
      w.state.counter = 5;
    },
  ],
  [
    'prompt missing',
    w => {
      w.ferrets.setPrompt(w.id, {});
    },
  ],
  [
    'prompt changed',
    w => {
      w.ferrets.setPrompt(w.id, { dialog: dialog('update') });
    },
  ],
  [
    'enablement missing',
    w => {
      w.state.enabled = undefined;
    },
  ],
  [
    'enablement changed',
    w => {
      w.state.enabled = false;
    },
  ],
  [
    'load missing',
    w => {
      w.state.paused = undefined;
    },
  ],
  [
    'load held',
    w => {
      w.state.paused = true;
    },
  ],
  [
    'login changes during prompt',
    w => {
      w.state.duringPrompt = () => {
        w.ferrets.add({ id: w.id, state: 'idle', login: 'other' as never });
      };
    },
  ],
  [
    'counter changes during prompt',
    w => {
      w.state.duringPrompt = () => {
        w.state.counter = 5;
      };
    },
  ],
];

test.each(changes)('call-boundary gate defers when %s after staging', async (_name, change) => {
  const w = world();
  w.state.staged = () => {
    change(w);
  };
  await w.catcher.look();
  expect(w.calls).toEqual([]);
  expect(w.memory()).toEqual({ 'f1|work|3': ['lapsed'] });
});

test.each([
  ['target', false],
  ['target', true],
  ['settings', false],
  ['settings', true],
] as const)('an unreadable %s at the %s final gate defers', async (field, final) => {
  const w = world();
  let staged = false;
  w.state.staged = () => {
    staged = true;
  };
  if (field === 'target') {
    const current = w.ports.current;
    w.ports.current = async id => {
      if (staged === final) throw new Error('unreadable target');
      return await current(id);
    };
  } else {
    const allowed = w.ports.allowed;
    let reads = 0;
    w.ports.allowed = async () => {
      if (++reads > 1 && staged === final) throw new Error('unreadable settings');
      return await allowed();
    };
  }
  await w.catcher.look();
  expect(w.calls).toEqual([]);
  expect(w.memory()).toEqual({ 'f1|work|3': ['lapsed'] });
});

test.each([NaN, Infinity, -1, 4.5])('an unknown counter %s cannot stage an attempt', async counter => {
  const w = world();
  w.state.counter = counter;
  await w.catcher.look();
  expect(w.calls).toEqual([]);
  expect(w.memory()).toEqual({ 'f1|work|3': ['lapsed'] });
});

test('the renewal starts in the same continuation as the final gate read', async () => {
  const w = world();
  let staged = false;
  w.state.staged = () => {
    staged = true;
  };
  w.ports.paused = () => {
    if (staged)
      queueMicrotask(() => {
        w.state.counter = 5;
      });
    return false;
  };
  await w.catcher.look();
  expect(w.calls).toEqual(['work:f1:4']);
});
