/**
 * THE PRESS ON THE CONNECTION CARD that installs the tunnel's program: what it says before, that it tells the card once and only for its
 * own press, and that there is no dead button where nothing can be got.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import type { InstallJob, ToolRow, ToolsView } from '../../../contract/index.ts';
import {
  TUNNEL_INSTALL_LABEL,
  TUNNEL_OTHER_JOB_WORDS,
  TunnelProgramPanel,
} from '../../../app/features/host-tools/tunnel-program-panel.tsx';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const LOAD = { version: '9.9.9', url: 'https://github.com/x', sizeMb: 40 };
const row = (over: Partial<ToolRow> = {}): ToolRow =>
  ({
    id: 'cloudflared',
    label: 'Cloudflare tunnel',
    use: 'x',
    need: 'extra',
    state: 'missing',
    load: LOAD,
    ...over,
  }) as ToolRow;
const view = (tool: ToolRow | undefined, job?: InstallJob): ToolsView =>
  ({
    platform: 'linux',
    manager: 'apt',
    prelude: [],
    end: [],
    tools: tool === undefined ? [] : [tool],
    ...(job === undefined ? {} : { job }),
  }) as ToolsView;
const job = (state: 'waiting' | 'installing' | 'here' | 'failed', why?: string, id = 'tools-1'): InstallJob => ({
  id,
  state: state === 'here' || state === 'failed' ? 'finished' : 'running',
  tools: [{ id: 'cloudflared', state, ...(why === undefined ? {} : { why }) }],
});

const open = async (reads: ToolsView[], install: () => Promise<InstallJob>, after?: () => Promise<void>) => {
  let told = 0;
  const states: string[] = [];
  let last = reads[0] as ToolsView;
  const read = async () => {
    last = reads.shift() ?? last;
    return last;
  };
  mounted = await mount(
    <TunnelProgramPanel
      read={read}
      install={install}
      onInstalled={async () => {
        told += 1;
        await after?.();
      }}
      onState={state => states.push(state)}
      pollMs={1}
    />,
  );
  await wait();
  return { told: () => told, states };
};
const wait = async () => await interact(async () => void (await new Promise(resolve => setTimeout(resolve, 30))));
const text = () => mounted?.container.textContent ?? '';
const button = () => mounted?.container.querySelector<HTMLButtonElement>('[data-tunnel-program-install]') ?? null;
const press = async () => {
  await interact(async () => button()?.click());
  await wait();
};

describe('the press on the Connection card', () => {
  it('says what it gets before it is pressed, and tells the card once when the program is there', async () => {
    let installs = 0;
    const page = await open(
      [view(row()), view(row(), job('installing')), view(row({ state: 'present' }), job('here'))],
      async () => {
        installs += 1;
        return job('waiting');
      },
    );
    expect(text()).toContain('From Cloudflare, version 9.9.9, 40 MB.');
    expect(button()?.textContent).toBe(TUNNEL_INSTALL_LABEL);
    expect(page.told()).toBe(0);
    await press();
    await wait();
    expect([installs, page.told()]).toEqual([1, 1]);
    expect(page.states.slice(0, 2)).toEqual(['ready', 'installing']);
  });

  it('a page loaded while an install runs, or after one, tells nothing: only its own press does', async () => {
    const page = await open([view(row(), job('installing')), view(row({ state: 'present' }), job('here'))], async () =>
      job('here'),
    );
    await wait();
    expect(page.told()).toBe(0);
  });

  it('a failure stands in one sentence, the button is there again and the card is not told', async () => {
    const page = await open([view(row())], async () => job('failed', 'It was not the file we expect.'));
    await press();
    expect(text()).toContain('It was not the file we expect.');
    expect(button()?.disabled).toBe(false);
    expect(button()?.textContent).toBe('Try again');
    // What happened stands under the button, and the card is told, so the other ways open.
    expect(mounted?.container.querySelector('[data-tunnel-program]')?.lastElementChild?.getAttribute('role')).toBe(
      'alert',
    );
    expect(page.states).toEqual(['ready', 'installing', 'failed']);
    expect(page.told()).toBe(0);
  });

  it('while it installs the button turns its sign and cannot be pressed', async () => {
    const page = await open([view(row(), job('installing'))], async () => job('installing'));
    await press();
    expect(button()?.textContent).toBe('Installing…');
    expect(button()?.disabled).toBe(true);
    expect(button()?.querySelector('[data-spinner]')).not.toBeNull();
    expect(page.states.at(-1)).toBe('installing');
  });

  it('works on while the card tries the tunnel, so nobody is asked to install twice', async () => {
    let settle = (): void => undefined;
    const page = await open(
      [view(row())],
      async () => job('here'),
      () => new Promise(resolve => (settle = resolve)),
    );
    await press();
    expect([page.told(), button()?.disabled]).toEqual([1, true]);
    await interact(async () => settle());
    await wait();
    expect(button()?.disabled).toBe(false);
  });

  it('a machine that does not answer gets no button, and the card is told', async () => {
    const states: string[] = [];
    mounted = await mount(
      <TunnelProgramPanel
        read={async () => await Promise.reject(new Error('gone'))}
        install={async () => job('here')}
        onInstalled={async () => undefined}
        onState={state => states.push(state)}
      />,
    );
    await wait();
    expect(text()).toBe('');
    expect(states).toEqual(['none']);
  });

  it('another job runs: it says so, nothing was changed', async () => {
    const page = await open([view(row())], async () => ({
      id: 'tools-7',
      state: 'running',
      tools: [{ id: 'tmux', state: 'installing' }],
    }));
    await press();
    expect(text()).toContain(TUNNEL_OTHER_JOB_WORDS);
    expect(page.told()).toBe(0);
  });

  it('a refusal is said in the machine’s own words', async () => {
    await open([view(row())], async () => await Promise.reject(new Error('This device may not install programs.')));
    await press();
    expect(text()).toContain('This device may not install programs.');
  });

  it('no dead button: no release for this computer, no row, or a program that is here draw nothing', async () => {
    const noRelease = row();
    delete (noRelease as { load?: unknown }).load;
    for (const shown of [view(noRelease), view(undefined), view(row({ state: 'present', load: undefined }))]) {
      const page = await open([shown], async () => job('here'));
      expect(text()).toBe('');
      expect(page.states).toEqual(['none']);
      await mounted?.unmount();
      mounted = null;
    }
  });
});
