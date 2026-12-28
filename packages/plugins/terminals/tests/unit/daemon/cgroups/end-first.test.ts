import { expect, test } from 'bun:test';
import {
  CgroupLaunchPlanner,
  type CgroupLaunchPorts,
  EndOrder,
  EnforcementRuntime,
  LAUNCH_WRAPPER_PROGRAMS,
  type EnforcementState,
  raiseRunningFerrets,
  WARDEN_LABEL,
} from '../../../../daemon/lib/cgroups/index.ts';
import { GIBIBYTE, type LimitsConfig } from '../../../../daemon/lib/protocol/limits.ts';

const FERRET = ['choom', '-n', '800', '--'];
const PERSON = ['choom', '-n', '500', '--'];
const CLAUDE = ['claude', '--model', 'x'];

/** A computer whose `choom` answers `codes` in turn (the last one for ever); `throw` is a program that could not be started. */
function computer(codes: readonly (number | 'throw')[], platform = 'linux') {
  const asked: (readonly string[])[] = [];
  let now = 1_000;
  const order = new EndOrder({
    platform,
    now: () => now,
    commands: {
      execute: async argv => {
        asked.push(argv);
        const code = codes[Math.min(asked.length, codes.length) - 1] ?? 0;
        if (code === 'throw') throw new Error('ENOENT');
        return { code, stdout: '', stderr: '' };
      },
    },
  });
  const later = (ms: number): void => {
    now += ms;
  };
  return { order, asked, later };
}

test('each number is proven around `true` once, by one question for starts that come together', async () => {
  const { order, asked } = computer([0]);
  expect(await Promise.all([order.ferret(), order.ferret(), order.person()])).toEqual([FERRET, FERRET, PERSON]);
  expect(await order.ferret()).toEqual(FERRET);
  expect(asked).toEqual([
    [...FERRET, 'true'],
    [...PERSON, 'true'],
  ]);
});

test('a container started with a number between the two: the ferret has its prefix, a person’s shell starts without one', async () => {
  // Nobody inside may go below the container's own number, so `choom -n 500` ends with an error there and would close every shell at once.
  const order = new EndOrder({
    platform: 'linux',
    now: () => 0,
    commands: { execute: async argv => ({ code: argv.includes('800') ? 0 : 1, stdout: '', stderr: '' }) },
  });
  expect(await order.ferret()).toEqual(FERRET);
  expect(await order.person()).toEqual([]);
  expect(await order.ferret()).toEqual(FERRET);
});

test('without a `choom` that works nothing is put before a ferret, and it is asked again half a minute later', async () => {
  const { order, asked, later } = computer(['throw', 1, 0]);
  expect(await order.ferret()).toEqual([]);
  later(29_999);
  expect(await order.ferret()).toEqual([]);
  expect(asked).toHaveLength(1);
  later(1);
  expect(await order.ferret()).toEqual([]);
  later(30_000);
  expect(await order.ferret()).toEqual(FERRET);
  expect(asked).toHaveLength(3);
});

test('another system is not asked', async () => {
  const { order, asked } = computer([0], 'darwin');
  expect(await order.ferret()).toEqual([]);
  expect(await order.person()).toEqual([]);
  expect(asked).toEqual([]);
});

const planner = (config: LimitsConfig, state: EnforcementState, more: Partial<CgroupLaunchPorts> = {}) =>
  new CgroupLaunchPlanner({
    limits: async () => config,
    host: {
      platform: 'linux',
      unifiedHierarchy: true,
      cpus: 4,
      physicalBytes: 4 * GIBIBYTE,
      memoryCeilingBytes: 4 * GIBIBYTE,
      ceilingSource: 'the machine’s memory',
      swapBytes: 0,
    },
    commands: { execute: async () => ({ code: 0, stdout: '', stderr: '' }) },
    sessions: { facts: async id => (id === 'warden' ? { label: WARDEN_LABEL } : {}) },
    enforcement: new EnforcementRuntime(
      async () => state,
      () => 1,
    ),
    nonce: () => 'n1',
    endOrder: { ferret: async () => FERRET, person: async () => PERSON },
    ...more,
  });
const FENCED: EnforcementState = { kind: 'cgroups', ionice: true };
const UNFENCED: EnforcementState = { kind: 'direct', reason: 'no user manager', ionice: true };

test('a ferret goes before the daemon with a fence, without one, when its scope fails, and with limits switched off', async () => {
  const wrapped = ['ionice', '-c2', '-n7', '--', ...FERRET, ...CLAUDE];
  const fenced = await planner({}, FENCED).command('f1', CLAUDE);
  expect(fenced[0]).toBe('systemd-run');
  expect(fenced.slice(fenced.indexOf('--') + 1)).toEqual(wrapped);
  expect(await planner({}, UNFENCED).command('f1', CLAUDE)).toEqual(wrapped);
  const refused = planner({}, FENCED, {
    commands: { execute: async () => ({ code: 1, stdout: '', stderr: 'no bus' }) },
  });
  expect(await refused.command('f1', CLAUDE)).toEqual(wrapped);
  // Not a limit, so `enabled: false` keeps it; nothing else is put there.
  expect(await planner({ enabled: false }, FENCED).command('f1', CLAUDE)).toEqual([...FERRET, ...CLAUDE]);
  expect(await planner({ enabled: false }, FENCED).browserCommand(CLAUDE)).toEqual([...FERRET, ...CLAUDE]);
});

test('every program the planner really puts before a ferret is known as a step of its launch', async () => {
  // A pane that shows a program the list does not name reads as "no longer live", and the first message to a new ferret is lost.
  const mac = (wrapper: 'taskpolicy' | 'nice') => planner({}, { kind: 'priority', wrapper }).command('f1', CLAUDE);
  const environment = { managerEnvironment: () => ({ XDG_RUNTIME_DIR: '/run/user/1' }) };
  const launches = [
    await planner({}, FENCED, environment).command('f1', CLAUDE),
    await planner({}, FENCED, environment).command('f1', CLAUDE, { terminal: true }),
    await planner({}, UNFENCED).command('f1', CLAUDE),
    await planner({ enabled: false }, FENCED).command('f1', CLAUDE),
    await mac('taskpolicy'),
    await mac('nice'),
  ];
  // A program stands first, after the names `env` sets, after a `--`, or (macOS) after the QoS word.
  const programs = launches.flatMap(argv => {
    const before = argv.slice(0, argv.indexOf('claude'));
    return before.filter(
      (word, at) =>
        /^[a-z-]+$/u.test(word) &&
        !word.startsWith('-') &&
        (at === 0 || before[at - 1] === '--' || before[at - 1] === 'utility' || before[at - 1]?.includes('=') === true),
    );
  });
  expect(new Set(programs)).toEqual(new Set(['env', 'systemd-run', 'ionice', 'choom', 'taskpolicy', 'nice']));
  expect(new Set(LAUNCH_WRAPPER_PROGRAMS)).toEqual(new Set(programs));
});

test('one test that runs out of memory does not end its ferret, and an older systemd that refuses the word starts it without', async () => {
  const GOES_ON = '--property=OOMPolicy=continue';
  const scopes: (readonly string[])[] = [];
  const answering = (stderr: string | undefined) => ({
    commands: {
      execute: async (argv: readonly string[]) => {
        if (argv[0] !== 'systemd-run') return { code: 0, stdout: '', stderr: '' };
        scopes.push(argv);
        return argv.includes(GOES_ON) && stderr !== undefined
          ? { code: 1, stdout: '', stderr }
          : { code: 0, stdout: '', stderr: '' };
      },
    },
  });
  const today = await planner({}, FENCED, answering(undefined)).command('f1', CLAUDE);
  expect(today.slice(0, today.indexOf('--'))).toContain(GOES_ON);
  expect(scopes).toHaveLength(1);

  // Both spellings of the refusal: the program's own, and the user manager's.
  for (const refusal of [
    'Unknown assignment: OOMPolicy=continue',
    'Failed to start transient scope unit: Cannot set property OOMPolicy, or unknown property.',
  ]) {
    scopes.length = 0;
    const old = planner({}, FENCED, answering(refusal));
    for (let start = 0; start < 2; start += 1) {
      const argv = await old.command('f1', CLAUDE);
      expect(argv[0]).toBe('systemd-run');
      expect(argv).not.toContain(GOES_ON);
    }
    // Asked with the word once, without it at every start.
    expect(scopes.map(argv => argv.includes(GOES_ON))).toEqual([true, false, false]);
  }

  // Any other failure is not taken for an old systemd: the ferret starts without a scope, as before.
  scopes.length = 0;
  const gone = await planner({}, FENCED, answering('Failed to connect to bus: No medium found')).command('f1', CLAUDE);
  expect(gone[0]).toBe('ionice');
  expect(scopes).toHaveLength(1);
});

test('supervision is left alone; a person’s own shell stands between the ferrets and the daemon and gets no limit', async () => {
  expect(await planner({}, FENCED).command('warden', CLAUDE)).toEqual(CLAUDE);
  expect(await planner({ enabled: false }, FENCED).command('warden', CLAUDE)).toEqual(CLAUDE);
  expect(await planner({}, FENCED).personCommand(['zsh', '-l'])).toEqual([...PERSON, 'zsh', '-l']);
});

test('a planner without the order starts everything as it was', async () => {
  const plain = new CgroupLaunchPlanner({
    limits: async () => ({ enabled: false }),
    host: {
      platform: 'linux',
      unifiedHierarchy: true,
      cpus: 4,
      physicalBytes: 1,
      memoryCeilingBytes: 1,
      ceilingSource: 'x',
      swapBytes: 0,
    },
    commands: { execute: async () => ({ code: 0, stdout: '', stderr: '' }) },
    sessions: { facts: async () => ({}) },
    enforcement: new EnforcementRuntime(
      async () => FENCED,
      () => 1,
    ),
    nonce: () => 'n1',
  });
  expect(await plain.command('f1', CLAUDE)).toEqual(CLAUDE);
  expect(await plain.personCommand(['zsh'])).toEqual(['zsh']);
});

test('ferrets that ran before this daemon get the number from outside: the pane first, then what is under it, never supervision', async () => {
  const raised: [number, number][] = [];
  const whole = await raiseRunningFerrets({
    panes: async () => ({
      panes: [
        { sessionId: 'f1', pid: 10 },
        { sessionId: 'warden', pid: 20 },
        { sessionId: 'f2', pid: 30 },
      ],
    }),
    exempt: async ferret => ferret === 'warden',
    under: async pid => (pid === 10 ? [11, 12] : []),
    raise: async (pid, number) => void raised.push([pid, number]),
  });
  expect(whole).toBe(true);
  expect(raised).toEqual([
    [10, 800],
    [11, 800],
    [12, 800],
    [30, 800],
  ]);
});

test('panes that could not be read are looked at again later', async () => {
  const raise = async (): Promise<void> => {
    throw new Error('not reached');
  };
  const ports = { exempt: async () => false, under: async () => [], raise };
  expect(await raiseRunningFerrets({ ...ports, panes: async () => ({ panes: [], incomplete: 'no list' }) })).toBe(
    false,
  );
});
