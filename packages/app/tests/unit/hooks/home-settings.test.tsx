import { afterEach, beforeAll, expect, test } from 'bun:test';
import { HomeMachine } from '../../../src/hooks/home-machine.ts';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { HomeMachineSettings } from '../../../src/shell/device-home-machine.tsx';
import { interact, mount, type Mounted, registerDom } from '../../support/dom.ts';

beforeAll(registerDom);
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const machine = (daemon: string, name: string) =>
  ({ daemon, machine: name, address: `https://${daemon}.example.test`, pairedAt: 1, lastSelectedAt: 1 }) as never;

function shellWith(names: Readonly<Record<string, string>>): {
  readonly model: ShellModel;
  readonly home: HomeMachine;
} {
  const daemons = Object.entries(names).map(([id, name]) => machine(id, name));
  const home = new HomeMachine(null, () => Object.keys(names));
  const runtime = {
    home,
    daemons: { groups: () => [{ machine: 'all', daemons }], snapshot: () => ({ daemons, selected: null }) },
    subscribe: () => () => undefined,
    version: () => 0,
  };
  return { model: { runtime } as never, home };
}

const mountWith = async (model: ShellModel): Promise<Mounted> =>
  mount(
    <ShellContext.Provider value={model}>
      <HomeMachineSettings />
    </ShellContext.Provider>,
  );

test('with one machine there is nothing to choose; the layout switch is there', async () => {
  const s = shellWith({ a: 'Work Mac' });
  view = await mountWith(s.model);
  expect(view.container.querySelector('[role="radiogroup"]')).toBeNull();
  expect(view.container.textContent).toContain('Use the plugin layout');
  const toggle = view.container.querySelector('[role="switch"]') as HTMLButtonElement;
  expect(toggle.disabled).toBe(false);
  await interact(() => toggle.click());
  expect(s.home.layoutOn()).toBe(true);
});

test('with several machines none is home until the person picks one, and None unpicks it', async () => {
  const s = shellWith({ a: 'Work Mac', b: 'Home Linux' });
  view = await mountWith(s.model);
  expect(view.container.textContent).toContain('None chosen');
  expect((view.container.querySelector('[role="switch"]') as HTMLButtonElement).disabled).toBe(true);
  // A list (one button that opens options), not a row of buttons that grows with the machine names.
  expect(view.container.querySelector('[role="radiogroup"]')).toBeNull();
  const current = view;
  const pick = async (label: string): Promise<void> => {
    await interact(() => (current.container.querySelector('[data-select-box]') as HTMLButtonElement).click());
    const options = [...document.querySelectorAll('[role="option"]')] as HTMLElement[];
    expect(options.map(option => option.textContent)).toEqual(['None', 'Work Mac', 'Home Linux']);
    await interact(() => options.find(option => option.textContent === label)?.click());
  };
  await pick('Home Linux');
  expect(s.home.get()).toBe('b');
  expect(view.container.textContent).toContain('Home Linux may add an overlay or a layout');
  await pick('None');
  expect(s.home.get()).toBeUndefined();
});

test('with no machine paired the group is not drawn', async () => {
  const s = shellWith({});
  view = await mountWith(s.model);
  expect(view.container.textContent).toBe('');
});
