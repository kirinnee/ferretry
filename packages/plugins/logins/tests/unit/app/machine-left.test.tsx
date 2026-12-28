import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { noteClientDaemon, WithSlotPanels } from '@ferretry/app/testing';
import { useEffect } from 'react';
import { SignInsTab } from '../../../app/features/sign-ins-tab.tsx';
import { MACHINE_LEFT_SLOT, type MachineLeftSlotProps } from '../../../contract/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';

beforeEach(() => window.history.pushState({}, '', '/'));
afterEach(() => window.history.pushState({}, '', '/'));

/** A tool's own panel: it draws only when it has something to say, and tells the page so. `mounts` counts how often it began. */
const log = { mounts: 0, looks: [] as string[] };
function Tool({ says, look, onShown }: MachineLeftSlotProps & { readonly says: boolean }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the real one asks
  useEffect(() => {
    log.mounts += 1;
    log.looks.push(look);
    onShown('garden-tool', says);
    return () => onShown('garden-tool', false);
  }, []);
  return says ? <p>Garden tool, 60% left</p> : null;
}

const page = async (logins: readonly unknown[], says: boolean) => {
  log.mounts = 0;
  log.looks.length = 0;
  const client = scripted({
    'GET /v1/logins': loginList(...(logins as never[])),
    'GET /v1/grants': { capabilities: [] },
  });
  noteClientDaemon(client, 'ws');
  const view = await mount(
    <WithSlotPanels
      slots={{
        [MACHINE_LEFT_SLOT]: [
          {
            plugin: 'garden',
            id: 'left',
            view: props => <Tool {...(props as never as MachineLeftSlotProps)} says={says} />,
          },
        ],
      }}
    >
      <SignInsTab client={client} now={() => Date.parse('2026-12-28T10:00:00.000Z')} />
    </WithSlotPanels>,
  );
  for (let turn = 0; turn < 50 && log.mounts === 0; turn += 1)
    await interact(() => new Promise(resolve => setTimeout(resolve, 5)));
  return view;
};
const group = (container: HTMLElement): Element | null => container.querySelector('[data-logins-group="machine"]');

describe('a sign-in the machine itself holds, on the Logins list', () => {
  it('stands among the logins and is counted like one', async () => {
    const view = await page([login()], true);
    expect(group(view.container)?.className).toBe('fy-lg-group');
    expect(view.container.textContent).toContain('Garden tool, 60% left');
    expect(view.container.textContent).toContain('2 logins on box');
    expect([log.mounts, log.looks]).toEqual([1, ['list']]);
    await view.unmount();
  });

  it('is there where it is the only one: the page does not say that there is no login, and the tool is not asked again', async () => {
    const view = await page([], true);
    expect(view.container.querySelector('[data-logins-empty]')).toBeNull();
    expect(view.container.querySelector('[data-add-login]')).not.toBeNull();
    expect(view.container.textContent).toContain('1 login on box');
    expect(view.container.textContent).toContain('Garden tool, 60% left');
    expect(log.mounts).toBe(1);
    await view.unmount();
  });

  it('leaves no empty group, no heading and no count where it has nothing to say', async () => {
    const view = await page([login()], false);
    expect(group(view.container)?.className).toBe('hidden');
    expect(view.container.textContent).toContain('1 login on box');
    await view.unmount();
    const none = await page([], false);
    expect(none.container.textContent).toContain('No logins on box');
    await none.unmount();
  });
});
