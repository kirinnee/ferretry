/**
 * THE TOOLS LINE ON A COMPUTER'S FIRST PAGE (`home.needs`): one line while tmux is missing, a sure "none" when it is there, when this
 * computer does not know the route and when this device may not read it, "could not check" when the read broke, one read on opening,
 * and one more when the computer or the tab comes back. Never a timer.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { DaemonCallError, NeedsBoard, useNeedsTotal, type ViewPlace } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ToolsLinePanel } from '../../../app/features/host-tools/tools-line-panel.tsx';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const view = (tmux: string, ...more: [string, string][]) => ({
  platform: 'linux',
  manager: 'apt',
  tools: [['tmux', tmux], ...more].map(([id, state]) => ({ id, state })),
});
const Total = () => {
  const { count, reading, failed } = useNeedsTotal();
  return <output data-total={`${String(count)}|${reading ? 'reading' : 'read'}|${failed.join(',')}`} />;
};
const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1)
    await interact(async () => void (await new Promise(resolve => setImmediate(resolve))));
};
const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});

/** The page with a client that answers each call from the test, and a way to drop the link and bring it back. */
const open = async (answers: (() => Promise<unknown>)[]) => {
  const asked: string[] = [];
  const client = {
    call: (route: string) => {
      asked.push(route);
      return (answers.shift() ?? (async () => view('present')))();
    },
  } as never as PluginClient;
  let set: (online: boolean) => void = () => undefined;
  const Page = () => {
    const [online, setOnline] = useState(true);
    set = setOnline;
    return (
      <WithViewPlace place={place(online)}>
        <WithAppHooks provided={{}}>
          <NeedsBoard>
            <Total />
            <ToolsLinePanel client={client} />
          </NeedsBoard>
        </WithAppHooks>
      </WithViewPlace>
    );
  };
  mounted = await mount(<Page />);
  await settle();
  const root = mounted.container;
  return {
    asked,
    total: () => root.querySelector('[data-total]')?.getAttribute('data-total'),
    titles: () => [...root.querySelectorAll('.fy-need__title')].map(each => each.textContent),
    button: () => root.querySelector('button')?.textContent,
    drop: async () => {
      await interact(async () => set(false));
      await interact(async () => new Promise(resolve => setTimeout(resolve, 5)));
      await interact(async () => set(true));
      await settle();
    },
  };
};

describe('the tools line on the first page', () => {
  it('is one line with one button while tmux is missing', async () => {
    const page = await open([async () => view('missing', ['git', 'missing'])]);
    expect(page.titles()).toEqual(['No ferret can start yet: tmux is missing.']);
    expect(page.button()).toBe('Install');
    expect(page.total()).toBe('1|read|');
    expect(page.asked).toEqual(['GET /v1/onboarding/tools']);
  });

  it('is a sure none when tmux is there, and goes by itself when it comes', async () => {
    const page = await open([async () => view('present', ['git', 'missing']), async () => view('present')]);
    expect(page.titles()).toEqual([]);
    expect(page.total()).toBe('0|read|');
  });

  it('is a sure none for a computer that does not know the route and a device that may not read it', async () => {
    expect((await open([async () => await Promise.reject(new DaemonCallError(404, 'not_found', 'no'))])).total()).toBe(
      '0|read|',
    );
    await mounted?.unmount();
    expect(
      (await open([async () => await Promise.reject(new DaemonCallError(403, 'grant_denied', 'no'))])).total(),
    ).toBe('0|read|');
  });

  it('says it could not check, never none, when the read broke', async () => {
    const page = await open([async () => await Promise.reject(new DaemonCallError(500, 'internal', 'it broke'))]);
    expect(page.total()).toBe('0|read|Computer tools');
  });

  it('reads ONCE on opening, again when the link comes back, and not otherwise', async () => {
    const page = await open([async () => view('missing'), async () => view('present')]);
    expect(page.asked).toHaveLength(1);
    expect(page.titles()).toHaveLength(1);
    await page.drop();
    expect(page.asked).toHaveLength(2);
    expect(page.titles()).toEqual([]);
    expect(page.total()).toBe('0|read|');
  });
});
