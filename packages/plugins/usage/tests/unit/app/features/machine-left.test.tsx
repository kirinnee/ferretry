import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, WithSlotPanels } from '@ferretry/app/testing';
import { MACHINE_LEFT_SLOT, type MachineLeftSlotProps } from '@ferretry/plugin-logins/contract';
import { useEffect } from 'react';
import { MachineLeft, useToolsWithBlock } from '../../../../app/features/status/machine-left.tsx';
import { StatusSection } from '../../../../app/features/status/status-section.tsx';
import { daemonConnection } from '../support/shell.ts';

beforeAll(() => {
  ensureDom();
});
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const connection = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 'a' });
const noLogins = async () => ({ format: 1, machine: 'x', logins: [] }) as never;
const now = () => new Date('2026-12-28T10:00:00.000Z');
const check = async () => Promise.reject(new Error('no check here'));

function Tool({ says, look, onShown }: MachineLeftSlotProps & { readonly says: boolean }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the real one asks
  useEffect(() => onShown('garden-tool', says), []);
  return says ? <p>{`Garden tool as ${look}, 60% left`}</p> : null;
}

/** The two as the Status page puts them together. */
function Page() {
  const [tools, tell] = useToolsWithBlock();
  return (
    <>
      <StatusSection
        besideOthers={tools.size > 0}
        checkLogin={check}
        connection={connection}
        now={now}
        request={noLogins}
        timeZone="UTC"
      />
      <MachineLeft daemon="daemon-a" onShown={tell} shown={tools.size > 0} />
    </>
  );
}
const page = async (says: boolean | undefined): Promise<HTMLElement> => {
  const panel = {
    plugin: 'garden',
    id: 'left',
    view: (props: Record<string, unknown>) => (
      <Tool {...(props as never as MachineLeftSlotProps)} says={says === true} />
    ),
  };
  view = await mount(
    <WithSlotPanels slots={says === undefined ? {} : { [MACHINE_LEFT_SLOT]: [panel] }}>
      <Page />
    </WithSlotPanels>,
  );
  for (let turn = 0; turn < 4; turn += 1) await interact(async () => await Promise.resolve());
  return view.container as HTMLElement;
};

describe('a sign-in the machine itself holds, under Status', () => {
  it('has a block of its own, and Status does not say beside it that there is no login', async () => {
    const root = await page(true);
    expect(root.querySelector('[data-status-machine]')?.className).toBe('fy-status-view');
    expect(root.textContent).toBe('Garden tool as status, 60% left');
  });

  it('leaves nothing where it has nothing to say, and nothing at all where no plugin fills the slot', async () => {
    const silent = await page(false);
    expect(silent.querySelector('[data-status-machine]')?.className).toBe('hidden');
    expect(silent.textContent).toContain('No logins yet.');
    await view?.unmount();
    const without = await page(undefined);
    expect(without.querySelector('[data-status-machine]')).toBeNull();
    expect(without.textContent).toContain('No logins yet.');
  });
});
