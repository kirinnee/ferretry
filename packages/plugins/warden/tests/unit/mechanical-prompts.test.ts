import { Connectivity } from '../../daemon/lib/connectivity.ts';
import { TEST_FRESH_MS } from '../../daemon/lib/outage.ts';
import { NETWORKS, offlineGate } from '../support/offline.ts';
import { expect, test } from 'bun:test';
import { MechanicalPrompts, mechanicalKeys } from '../../daemon/lib/mechanical-prompts.ts';
import type { MechanicalPromptPorts } from '../../daemon/lib/mechanical-prompts.ts';
import type { ClearFrame } from '../../daemon/lib/dialog-clear.ts';
import type { WatchedDialog } from '../../daemon/lib/dialog-watch.ts';

const claude = await Bun.file(
  new URL('../../../claude-code/tests/fixtures/harness-dialogs/claude-2.1.327-directory-trust.txt', import.meta.url),
).text();
const codex = await Bun.file(
  new URL(
    '../../../claude-code/tests/fixtures/codex-harness-dialogs/codex-0.170.0-directory-trust.txt',
    import.meta.url,
  ),
).text();
const parent = await Bun.file(
  new URL(
    '../../../claude-code/tests/fixtures/codex-harness-dialogs/codex-0.163.0-directory-trust-subdirectory.txt',
    import.meta.url,
  ),
).text();
const folder = '/home/dev/project';
const watched = (over: Partial<WatchedDialog> = {}): WatchedDialog => ({
  sessionId: 'f1',
  name: 'builder',
  harness: 'claude',
  mode: 'auto',
  dialog: { id: 'trust-1', kind: 'directory-trust' },
  ...over,
});
const frame = (visible = claude): ClearFrame => ({ visible, blocking: 'dialog', launch: '%1' });

test('the exact known Claude trust pane plans one Down and Enter, or only Enter on its Yes', () => {
  expect(mechanicalKeys(watched(), frame(), folder)).toEqual(['Down', 'Enter']);
  expect(mechanicalKeys(watched(), frame(claude.replace('❯ No, exit\n   Yes', '  No, exit\n ❯ Yes')), folder)).toEqual([
    'Enter',
  ]);
});
test('the exact Codex trust pane grants only the ferrets own recorded repository, never its parent', () => {
  expect(mechanicalKeys(watched({ harness: 'codex' }), frame(codex), folder)).toEqual(['Enter']);
  expect(mechanicalKeys(watched({ harness: 'codex' }), frame(parent), folder + '/sub')).toBeUndefined();
});
for (const [why, pane, item, own] of [
  ['extra choice', claude + '\nAlways trust every folder', watched(), folder],
  ['extra text', claude + '\nRun this command too', watched(), folder],
  ['another folder', claude, watched(), '/other'],
  ['unknown folder', claude, watched(), undefined],
  ['unknown kind', claude, watched({ dialog: { id: 'x', kind: 'plan-approval' } }), folder],
  ['unknown harness', claude, watched({ harness: undefined }), folder],
  ['wrong harness', claude, watched({ harness: 'codex' }), folder],
] as const)
  test('leaves the trust pane alone with ' + why, () => {
    expect(mechanicalKeys(item, frame(pane), own)).toBeUndefined();
  });

test('the folder is compared literally: nothing folded, no pattern read from it', () => {
  const hidden = (name: string) => claude.replace(folder, () => name);
  for (const name of ['/home/dev/my  project', '/home/dev/proj\tect', ' /home/dev/project', '/home/dev/project '])
    expect(mechanicalKeys(watched(), frame(hidden(name)), name)).toBeUndefined();
  for (const name of ['/home/dev/$&project', "/home/dev/$'x", '/home/dev/$1']) {
    expect(mechanicalKeys(watched(), frame(hidden(name)), name)).toEqual(['Down', 'Enter']);
    expect(mechanicalKeys(watched(), frame(hidden('/home/dev/other')), name)).toBeUndefined();
  }
});
test('the Press Enter screen is no longer answered: it needs a recorded frame first', () => {
  const item = watched({ dialog: { id: 'continue-1', kind: 'other' } });
  expect(mechanicalKeys(item, frame('Press Enter to continue'))).toBeUndefined();
});

function rig(over: Partial<MechanicalPromptPorts> = {}) {
  let memory: Record<string, readonly string[]> = {};
  let visible = claude;
  let launch: string | undefined = '%1';
  let state: Awaited<ReturnType<MechanicalPromptPorts['screenState']>> = 'idle';
  let own: string | undefined = folder;
  let current: { id: string; kind: string } | undefined = { id: 'trust-1', kind: 'directory-trust' };
  const keys: string[] = [];
  let lag = 0;
  let drawn: string | undefined;
  const slept: number[] = [];
  const acts: string[] = [];
  let before: (() => void) | undefined;
  const ports: MechanicalPromptPorts = {
    memory: {
      read: async () => memory,
      write: async rows => {
        memory = { ...rows };
      },
    },
    frame: async () => {
      if (drawn !== undefined && lag-- <= 0) {
        visible = drawn;
        drawn = undefined;
      }
      return { ...frame(visible), launch };
    },
    sleep: async ms => {
      slept.push(ms);
    },
    acted: (sessionId, action, outcome, detail) => {
      acts.push(`${sessionId} ${action} ${outcome} ${detail}`);
    },
    read: async () => current,
    folder: async () => own,
    live: async () => ['f1'],
    screenState: async () => state,
    key: async (_id, key, matches, only) => {
      expect(only?.required).toBe(true);
      expect(memory.f1).toEqual(key === 'Down' ? ['%1', 'trust-1', 'Down'] : ['%1', 'trust-1']);
      before?.();
      if (only?.launch !== launch || !(await only!.confirm()) || !matches(frame(visible))) return false;
      keys.push(key);
      if (key === 'Down') {
        const next = visible.replace('❯ No, exit\n   Yes', '  No, exit\n ❯ Yes');
        if (lag > 0) drawn = next;
        else visible = next;
      }
      return true;
    },
    ...over,
  };
  return {
    ports,
    run: new MechanicalPrompts(ports),
    keys,
    slept,
    acts,
    lag: (value: number) => {
      lag = value;
    },
    setState: (value: typeof state) => {
      state = value;
    },
    setLaunch: (value: typeof launch) => {
      launch = value;
    },
    setFolder: (value: typeof own) => {
      own = value;
    },
    setCurrent: (value: typeof current) => {
      current = value;
    },
    setVisible: (value: string) => {
      visible = value;
    },
    before: (work: () => void) => {
      before = work;
    },
    memory: () => memory,
  };
}

test('durably burns one attempt before each key, rechecks inside keyOnly, and never repeats after a restart', async () => {
  const f = rig();
  expect(await f.run.clear([watched()])).toEqual({ toTell: [], cleared: 1 });
  expect(f.keys).toEqual(['Down', 'Enter']);
  expect(f.acts).toEqual([
    'f1 dismiss_dialog done Trusted the project folder on a claude trust screen (a folder registered as a project).',
  ]);
  await f.run.clear([watched()]);
  await new MechanicalPrompts(f.ports).clear([watched()]);
  expect(f.keys).toEqual(['Down', 'Enter']);
  expect(f.acts).toHaveLength(1);
});
for (const state of ['held', 'typing', 'unknown'] as const)
  test('does nothing before taking permission while ' + state, async () => {
    const f = rig();
    f.setState(state);
    await f.run.clear([watched()]);
    expect(f.keys).toEqual([]);
    expect(f.memory()).toEqual({});
  });
for (const reason of ['hold', 'typing', 'unknown', 'launch', 'folder', 'record', 'gone', 'pane'] as const)
  test('rechecks ' + reason + ' inside the conditional key and never repeats a burned attempt', async () => {
    const f = rig();
    f.before(() => {
      if (reason === 'hold') f.setState('held');
      if (reason === 'typing') f.setState('typing');
      if (reason === 'unknown') f.setState('unknown');
      if (reason === 'launch') f.setLaunch('%2');
      if (reason === 'folder') f.setFolder('/other');
      if (reason === 'record') f.setCurrent({ id: 'other', kind: 'directory-trust' });
      if (reason === 'gone') f.setCurrent(undefined);
      if (reason === 'pane') f.setVisible(claude + '\nUnknown text');
    });
    await f.run.clear([watched()]);
    expect(f.keys).toEqual([]);
    expect(f.memory().f1).toEqual(['%1', 'trust-1']);
    expect(f.acts).toEqual([]);
  });

test('a person taking the screen between Down and Enter receives no Enter', async () => {
  const f = rig();
  f.before(() => {
    if (f.keys.length === 1) f.setState('held');
  });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual(['Down']);
  expect(f.acts).toEqual([]);
});
test('an unreadable frame and absent live launch receive no key', async () => {
  const f = rig({ frame: async () => undefined });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual([]);
  const g = rig();
  g.setLaunch(undefined);
  await g.run.clear([watched()]);
  expect(g.keys).toEqual([]);
});
test('a failed durable write cannot press; a failed key never retries', async () => {
  const f = rig({
    memory: {
      read: async () => ({}),
      write: async () => {
        throw new Error('unreadable');
      },
    },
  });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual([]);
  const g = rig({ key: async () => false });
  await g.run.clear([watched()]);
  await g.run.clear([watched()]);
  expect(g.keys).toEqual([]);
  expect(g.memory().f1).toEqual(['%1', 'trust-1']);
  expect(g.acts).toEqual([]);
});
test('unknown dialogs and unrecognized panes stay for the existing notice path', async () => {
  const f = rig();
  const item = watched({ dialog: { id: 'other', kind: 'plan-approval' } });
  expect((await f.run.clear([item])).toTell).toEqual([item]);
  f.setVisible('unknown');
  expect((await f.run.clear([watched()])).toTell).toEqual([watched()]);
  expect(f.keys).toEqual([]);
});

test('an owner-driven ferret and a held or unknown screen keep their notice, and no dialog loses its card', async () => {
  const f = rig();
  const driven = watched({ mode: 'interactive' });
  expect((await f.run.clear([driven])).toTell).toEqual([driven]);
  f.setState('held');
  expect((await f.run.clear([watched()])).toTell).toEqual([watched()]);
  f.setState('unknown');
  expect((await f.run.clear([watched()])).toTell).toEqual([watched()]);
  expect(f.keys).toEqual([]);
});

test('an input box holding any draft blocks the key', async () => {
  const f = rig();
  f.setVisible(claude + '\n❯ half a sentence');
  expect((await f.run.clear([watched()])).toTell).toEqual([watched()]);
  expect(f.keys).toEqual([]);
});

test('receipts of ended launches are pruned whenever a complete live roster is read, with no key pressed', async () => {
  const f = rig({ live: async () => ['f1'] });
  await f.ports.memory.write({ gone: ['%9', 'old'], f1: ['%1', 'other-dialog'] });
  f.setVisible('unknown');
  await f.run.clear([watched()]);
  expect(f.memory()).toEqual({ f1: ['%1', 'other-dialog'] });
  expect(f.keys).toEqual([]);
});

test('Enter after Down waits for the redraw, and is checked again inside the key', async () => {
  const f = rig();
  f.lag(3);
  expect(await f.run.clear([watched()])).toEqual({ toTell: [], cleared: 1 });
  expect(f.keys).toEqual(['Down', 'Enter']);
  expect(f.slept.length).toBeGreaterThan(0);
  expect(f.slept.length).toBeLessThanOrEqual(10);
});

test('a redraw that never comes presses no Enter, after at most a second of waiting', async () => {
  const f = rig();
  f.lag(1_000);
  expect((await f.run.clear([watched()])).toTell).toEqual([watched()]);
  expect(f.keys).toEqual(['Down']);
  expect(f.slept).toEqual(Array(10).fill(100));
});

test('a roster that cannot be read presses nothing and hands every dialog back, so the base clear still runs', async () => {
  const f = rig();
  f.ports.live = async () => {
    throw new Error('registry down');
  };
  const items = [watched(), watched({ sessionId: 'f2' })];
  expect(await f.run.clear(items)).toEqual({ toTell: items, cleared: 0 });
  expect(f.keys).toEqual([]);
});

for (const network of NETWORKS)
  test('offline mechanical prompt: ' + network, async () => {
    const f = rig();
    Object.assign(f.ports, { offlineNow: offlineGate(network) });
    await f.run.clear([watched()]);
    expect(f.keys).toEqual(network === 'refused' ? [] : ['Down', 'Enter']);
    if (network === 'refused') expect(f.memory()).toEqual({});
  });

test('an outage in the conditional key returns an unused mechanical claim', async () => {
  const f = rig();
  let down = false;
  Object.assign(f.ports, { offlineNow: async () => down, offlineKnown: () => down });
  f.before(() => {
    down = true;
  });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual([]);
  expect(f.memory()).toEqual({});
});
test('an outage between cursor movement and Enter presses no Enter', async () => {
  const f = rig();
  let down = false;
  Object.assign(f.ports, { offlineNow: async () => down, offlineKnown: () => down });
  f.before(() => {
    if (f.keys.length > 0) down = true;
  });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual(['Down']);
  expect(f.memory().f1).toEqual(['%1', 'trust-1', 'Down']);
});

test('an unused mechanical claim restores the earlier receipt exactly', async () => {
  const f = rig();
  await f.ports.memory.write({ f1: ['old-launch', 'old-dialog'] });
  let down = false;
  Object.assign(f.ports, { offlineNow: async () => down, offlineKnown: () => down });
  f.before(() => {
    down = true;
  });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual([]);
  expect(f.memory()).toEqual({ f1: ['old-launch', 'old-dialog'] });
});

test('r1-3 warms the provider verdict outside the mechanical key budget', async () => {
  const f = rig();
  let inKey = false;
  let probes = 0;
  Object.assign(f.ports, {
    offlineNow: async () => {
      if (inKey) probes++;
      return false;
    },
  });
  const key = f.ports.key;
  const guardedKey: MechanicalPromptPorts['key'] = async (...args) => {
    inKey = true;
    try {
      return await key(...args);
    } finally {
      inKey = false;
    }
  };
  Object.assign(f.ports, { key: guardedKey });
  await f.run.clear([watched()]);
  expect(probes).toBe(0);
  expect(f.keys).toEqual(['Down', 'Enter']);
});
test('r1-6 resumes Enter after Down completed and an outage held Enter on the same prompt', async () => {
  const f = rig();
  let down = false;
  Object.assign(f.ports, { offlineNow: async () => down, offlineKnown: () => down });
  const key = f.ports.key;
  const guardedKey: MechanicalPromptPorts['key'] = async (...args) => {
    const sent = await key(...args);
    if (args[1] === 'Down') down = true;
    return sent;
  };
  Object.assign(f.ports, { key: guardedKey });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual(['Down']);
  down = false;
  await f.run.clear([watched()]);
  expect(f.keys).toEqual(['Down', 'Enter']);
});

test('r1-3 a six-second unknown probe cannot spend the two-second conditional key budget', async () => {
  const f = rig();
  let clock = 0;
  Object.assign(f.ports, {
    offlineNow: async () => {
      clock += 6000;
      return false;
    },
  });
  const key = f.ports.key;
  const guardedKey: MechanicalPromptPorts['key'] = async (id, pressed, matches, only) => {
    const started = clock;
    return await key(id, pressed, matches, {
      ...only!,
      confirm: async () => {
        const confirmed = await only!.confirm();
        return confirmed && clock - started < 2000;
      },
    });
  };
  Object.assign(f.ports, { key: guardedKey });
  const result = await f.run.clear([watched()]);
  expect(result.cleared).toBe(1);
  expect(f.keys).toEqual(['Down', 'Enter']);
});

test('holds a key when another Warden caller established the outage after the last warm-up, with the verdict kept at its true age', async () => {
  let clock = 0;
  let reachable = true;
  const connectivity = new Connectivity({
    probe: async () => (reachable ? 'answered' : 'failed'),
    hosts: ['provider1.example', 'provider2.example'],
    nowMs: () => clock,
    after: () => () => undefined,
    store: { read: async () => [], update: async update => update([]) },
    journal: () => undefined,
    armed: () => true,
  });
  expect(await connectivity.offlineNow()).toBe(false);
  clock = TEST_FRESH_MS - 1;
  const f = rig({ offlineNow: () => connectivity.offlineNow(), offlineKnown: () => connectivity.offlineKnown() });
  const key = f.ports.key;
  Object.assign(f.ports, {
    key: async (...args: Parameters<typeof key>) => {
      clock++;
      reachable = false;
      expect(await connectivity.offlineNow()).toBe(true);
      return await key(...args);
    },
  });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual([]);
  expect(f.memory()).toEqual({});
});
