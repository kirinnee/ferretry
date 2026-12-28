/** Which windows run in a runtime's home: the live programs are asked, and nothing is remembered. */
import { describe, expect, it } from 'bun:test';
import { testHost, testProcessTable, type TestProcess } from '@ferretry/kernel/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { openWindows, programWords } from '../../../daemon/adapters/open-windows.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const HOME = '/fleet/homes/r-1';
const AT = { harness: 'claude', home: HOME, wrapper: '/fleet/bin/work' } as const;
const window = (pid: number, over: Partial<TestProcess> = {}): TestProcess => ({
  pid,
  commandLine: 'claude --model one',
  environment: { CLAUDE_CONFIG_DIR: HOME },
  ...over,
});
const launch = (pid: number): TestProcess => ({ pid, commandLine: `/bin/sh ${AT.wrapper} --model one` });

async function world(processes: readonly TestProcess[], listable = true) {
  let kernel: KernelPorts | undefined;
  const table = testProcessTable({ processes, listable });
  const plugin = implementDaemon(
    definePlugin({
      id: 'runtimes',
      title: 'Runtimes',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      permissions: { roots: ['fleet'], processes: { environment: ['CLAUDE_CONFIG_DIR'] } },
    }),
    {
      build: built => {
        kernel = built.kernel;
        return {};
      },
    },
  );
  await testHost({ plugins: [plugin], processes: table });
  const fleet = (kernel as KernelPorts).roots.root('fleet');
  const at = (path: string) => {
    const found = fleet.resolve(path);
    if (!found.ok) throw new Error(found.error);
    return found.value;
  };
  await fleet.writeText(at('homes/r-1/settings.json'), '{}');
  await fleet.writeText(at('bin/work'), '#!/bin/sh');
  const slept: number[] = [];
  const ended: string[] = [];
  let step: () => void = () => undefined;
  const kits = new Map(REAL_KITS);
  kits.set('claude', { ...REAL_KITS.get('claude'), endLeftovers: async (_host, wrapper) => void ended.push(wrapper) });
  const windows = openWindows(
    {
      fleet,
      processes: (kernel as KernelPorts).processes,
      homesDirectory: () => '/fleet/homes',
      sleep: async (ms: number) => {
        slept.push(ms);
        step();
      },
    } as never,
    () => kits,
    () => ['claude', 'claude-real'],
  );
  const each = (run: () => void) => {
    step = run;
  };
  return { windows, table, slept, ended, each };
}

describe('a window of a runtime', () => {
  it('should be named by its program, its number and how long it is open', async () => {
    const { windows, table } = await world([window(4711, { openForSeconds: 10_900 })]);
    expect(await windows.look(AT)).toEqual({ now: 'open', found: 'claude, number 4711, open for 3 hours' });
    table.end(4711);
    expect(await windows.look(AT)).toEqual({ now: 'none' });
    for (const [openForSeconds, words] of [
      [undefined, ''],
      [30, ''],
      [600, ', open for 10 minutes'],
      [7300, ', open for 2 hours'],
      [400_000, ', open for 4 days'],
    ] as const)
      expect(programWords('codex', { pid: 5, ...(openForSeconds === undefined ? {} : { openForSeconds }) })).toBe(
        `codex, number 5${words}`,
      );
  });

  it('should be the tool itself: a server begun inside one lives on and is none, and a tool of another name counts by its own', async () => {
    const left = window(51, { commandLine: 'tmux new-session -d -s dev' });
    expect(await (await world([left, window(52, { commandLine: 'node server.js' })])).windows.look(AT)).toEqual({
      now: 'none',
    });
    const other = window(53, { commandLine: '/opt/claude-real' });
    expect((await (await world([other])).windows.look(AT)).now).toBe('open');
  });

  it('should be nobody’s to say where a tool hides its home, where programs cannot be listed, or for a home elsewhere', async () => {
    const hidden = window(54, { hidden: true });
    expect(await (await world([hidden])).windows.look(AT)).toEqual({ now: 'hidden', found: 'claude, number 54' });
    // The person's own session keeps programs nobody may read. They are no tool, so they are in nobody's way.
    const session = { pid: 55, commandLine: '/usr/lib/systemd/systemd --user', hidden: true } as const;
    expect(await (await world([session])).windows.look(AT)).toEqual({ now: 'none' });
    expect(await (await world([], false)).windows.look(AT)).toEqual({ now: 'unknown' });
    const { windows } = await world([]);
    for (const over of [
      { home: '/elsewhere/r-1' },
      { home: `${HOME}/../x` },
      { harness: 'other' as never },
      { wrapper: '/fleet/bin/none' },
    ])
      expect(await windows.look({ ...AT, ...over })).toEqual({ now: 'unknown' });
  });

  it('should count a launch file on its way, but none that waits for its own answer', async () => {
    const { windows } = await world([launch(61), launch(62)]);
    expect(await windows.look(AT)).toEqual({ now: 'starting' });
    await windows.asking(61, async () => {
      expect(await windows.look(AT)).toEqual({ now: 'starting' });
      await windows.asking(62, async () => expect(await windows.look(AT)).toEqual({ now: 'none' }));
    });
    expect(await windows.look(AT)).toEqual({ now: 'starting' });
  });

  it('should believe a number only of a launch file: a window that is named as the one who asks still counts', async () => {
    const { windows } = await world([window(63)]);
    expect((await windows.asking(63, async () => await windows.look(AT))).now).toBe('open');
  });

  it('should wait a moment for another start, until it is a window, is gone, or takes too long', async () => {
    const one = await world([launch(64)]);
    one.each(() => one.table.start(window(64)));
    expect((await one.windows.settled(AT)).now).toBe('open');
    expect(one.ended).toEqual([AT.wrapper]);
    const two = await world([launch(65)]);
    two.each(() => two.table.end(65));
    expect((await two.windows.settled(AT)).now).toBe('none');
    const three = await world([launch(66)]);
    expect((await three.windows.settled(AT)).now).toBe('starting');
    expect(three.slept.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(6000);
  });
});
