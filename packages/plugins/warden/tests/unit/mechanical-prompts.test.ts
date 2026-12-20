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
  mode: 'interactive',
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

test('the choice-free literal continuation gets only Enter', () => {
  const item = watched({ dialog: { id: 'continue-1', kind: 'other' } });
  expect(mechanicalKeys(item, frame('Press Enter to continue'))).toEqual(['Enter']);
  expect(mechanicalKeys(item, frame('Press Enter to continue.'))).toEqual(['Enter']);
  expect(
    mechanicalKeys(item, { ...frame('Press Enter to continue'), dialog: { title: 'Choose', options: 1, footer: '' } }),
  ).toBeUndefined();
  expect(mechanicalKeys(item, frame('Unknown terms\nPress Enter to continue'))).toBeUndefined();
  expect(mechanicalKeys(item, { ...frame('Press Enter to continue'), blocking: false })).toBeUndefined();
});

function rig(over: Partial<MechanicalPromptPorts> = {}) {
  let memory: Record<string, readonly string[]> = {};
  let visible = claude;
  let launch: string | undefined = '%1';
  let state: Awaited<ReturnType<MechanicalPromptPorts['screenState']>> = 'idle';
  let own: string | undefined = folder;
  let current: { id: string; kind: string } | undefined = { id: 'trust-1', kind: 'directory-trust' };
  const keys: string[] = [];
  let before: (() => void) | undefined;
  const ports: MechanicalPromptPorts = {
    memory: {
      read: async () => memory,
      write: async rows => {
        memory = { ...rows };
      },
    },
    frame: async () => ({ ...frame(visible), launch }),
    read: async () => current,
    folder: async () => own,
    live: async () => ['f1'],
    screenState: async () => state,
    key: async (_id, key, matches, only) => {
      expect(only?.required).toBe(true);
      expect(memory.f1).toEqual(['%1', 'trust-1']);
      before?.();
      if (only?.launch !== launch || !(await only!.confirm()) || !matches(frame(visible))) return false;
      keys.push(key);
      if (key === 'Down') visible = visible.replace('❯ No, exit\n   Yes', '  No, exit\n ❯ Yes');
      return true;
    },
    ...over,
  };
  return {
    ports,
    run: new MechanicalPrompts(ports),
    keys,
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
  await f.run.clear([watched()]);
  await new MechanicalPrompts(f.ports).clear([watched()]);
  expect(f.keys).toEqual(['Down', 'Enter']);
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
  });

test('a person taking the screen between Down and Enter receives no Enter', async () => {
  const f = rig();
  f.before(() => {
    if (f.keys.length === 1) f.setState('held');
  });
  await f.run.clear([watched()]);
  expect(f.keys).toEqual(['Down']);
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
});
test('unknown dialogs and unrecognized panes stay for the existing notice path', async () => {
  const f = rig();
  const item = watched({ dialog: { id: 'other', kind: 'plan-approval' } });
  expect((await f.run.clear([item])).toTell).toEqual([item]);
  f.setVisible('unknown');
  expect((await f.run.clear([watched()])).toTell).toEqual([watched()]);
  expect(f.keys).toEqual([]);
});
