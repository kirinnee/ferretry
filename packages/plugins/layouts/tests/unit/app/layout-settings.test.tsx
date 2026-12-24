import { interact, mount, must } from '@ferretry/app/testing';
import type { DeviceLayout } from '@ferretry/app';
import { describe, expect, test } from 'bun:test';
import { COMPACT_LAYOUT, DEFAULT_LAYOUT } from '../../../contract/index.ts';
import { LayoutSettings } from '../../../app/features/layout/layout-settings.tsx';
import { compactRead, listOf, readOf, refusal, scriptedLayouts } from '../../support/layouts-app.ts';

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
};

/** Types into a React-controlled input the way a browser does: through the native setter, then an input event. */
const type = async (input: HTMLInputElement, text: string): Promise<void> => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await interact(() => {
    setter?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** Picks a row of a select box the way a person does: open the combobox, then press the option (its list is drawn in the document body). */
const choose = async (box: HTMLElement, label: string): Promise<void> => {
  await interact(() => box.click());
  const option = must(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      candidate => candidate.querySelector('[data-label]')?.textContent === label,
    ),
    `the option "${label}"`,
  );
  await interact(() => option.click());
};

const row = (root: HTMLElement, name: string): HTMLElement =>
  must(root.querySelector<HTMLElement>(`[data-setting-row="${name}"]`), `the ${name} row`);

const press = (root: HTMLElement, name: string): HTMLButtonElement =>
  must(
    [...root.querySelectorAll('button')].find(
      button => button.textContent === name || button.getAttribute('aria-label') === name,
    ),
    `the ${name} button`,
  );

const group = (root: HTMLElement, label: string, scope = 0): HTMLElement =>
  must(root.querySelectorAll<HTMLElement>(`[role="radiogroup"][aria-label="${label}"]`)[scope], `the ${label} choice`);

const pick = async (root: HTMLElement, label: string, word: string, scope = 0): Promise<void> => {
  const radio = must(group(root, label, scope).querySelector<HTMLInputElement>(`input[value="${word}"]`), word);
  await interact(() => radio.click());
};

const fakeDevice = (over: Partial<DeviceLayout> = {}): DeviceLayout & { readonly calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    overrides: {},
    base: DEFAULT_LAYOUT,
    inForce: DEFAULT_LAYOUT,
    set: (path, value) => {
      calls.push(`set ${path} ${value}`);
      return undefined;
    },
    reset: () => {
      calls.push('reset');
    },
    ...over,
  };
};

describe('the Layout tab', () => {
  test('it shows the layout in use, the theme, and a row for every key it edits', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const text = view.container.textContent ?? '';
    for (const name of [
      'Layout',
      'Theme',
      'Navigation',
      'Second column',
      'Density',
      'Navigation items',
      'Top bar',
      'Ferret side panels',
      'Phone navigation',
      'Phone second column',
      'Phone density',
      'Phone navigation items',
      'Phone top bar',
    ])
      expect(text).toContain(name);
    expect(text).toContain('the layout in use, with your changes applied');
    expect(group(view.container, 'Navigation').querySelector<HTMLInputElement>('input:checked')?.value).toBe(
      'dock-icons',
    );
    expect(view.container.textContent).not.toContain('this device only');
    await view.unmount();
  });

  test('a read that fails says so, and a read that fails after one worked keeps the screen', async () => {
    const script = scriptedLayouts();
    script.readFails = new Error('the daemon did not answer');
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('the daemon did not answer');
    await view.unmount();

    const working = scriptedLayouts();
    const kept = await mount(<LayoutSettings connection={working.connection} />);
    await settle();
    working.readFails = new Error('gone');
    await interact(() => working.push());
    await settle();
    expect(kept.container.textContent).toContain('Navigation');
    await kept.unmount();
  });

  test('choosing a word saves that one key through Layouts, then reads again', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const before = script.reads();
    script.held = readOf({ layout: { ...DEFAULT_LAYOUT, nav: { ...DEFAULT_LAYOUT.nav, side: 'bottom' } } });
    await pick(view.container, 'Navigation', 'bottom');
    await settle();
    expect(script.calls).toEqual(['set nav.side bottom']);
    expect(script.reads()).toBeGreaterThan(before);
    expect(group(view.container, 'Navigation').querySelector<HTMLInputElement>('input:checked')?.value).toBe('bottom');
    await view.unmount();
  });

  test('a phone row saves its `phone.*` key: on this device, and on the machine when there is no device', async () => {
    const script = scriptedLayouts();
    const device = fakeDevice();
    const view = await mount(<LayoutSettings connection={script.connection} device={device} />);
    await settle();
    // A phone follows the wide layout: the places are in its menu, and the bottom bar is the one switch.
    expect(group(view.container, 'Phone navigation').querySelector<HTMLInputElement>('input:checked')?.value).toBe(
      'left',
    );
    await pick(view.container, 'Phone navigation', 'bottom');
    await pick(view.container, 'Phone density', 'compact');
    await settle();
    expect(device.calls).toEqual(['set phone.nav.side bottom', 'set phone.density compact']);
    expect(script.calls).toEqual([]);
    await view.unmount();

    const alone = scriptedLayouts();
    const bare = await mount(<LayoutSettings connection={alone.connection} />);
    await settle();
    await pick(bare.container, 'Phone navigation', 'bottom');
    await settle();
    expect(alone.calls).toEqual(['set phone.nav.side bottom']);
    await bare.unmount();
  });

  const list = (root: HTMLElement, path: string): HTMLElement =>
    must(root.querySelector<HTMLElement>(`[data-layout-list="${path}"]`), `the ${path} list`);
  const names = (root: HTMLElement, path: string): string[] =>
    [...list(root, path).querySelectorAll<HTMLElement>('li[data-sortable-key]')].map(
      row => row.dataset.sortableKey ?? '',
    );

  test('no list is a text box: places are chips with a handle, Earlier and Later buttons and an eye', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    // The only text input left on the tab is the name a layout is saved under.
    const texts = [...view.container.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    expect(texts.map(input => input.placeholder)).toEqual(['mine']);
    for (const path of ['nav.items', 'top', 'panels.ferret.side', 'phone.nav.items', 'phone.top']) {
      expect(list(view.container, path).querySelector('[data-sortable-grip]')).not.toBeNull();
    }
    expect(names(view.container, 'nav.items')).toEqual([
      'ferrets',
      'agenda',
      'asks',
      'board',
      'projects',
      'insights',
      'settings',
    ]);
    await view.unmount();
  });

  test('moving a place saves the order and the hidden list together, in one change set', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    await interact(() => press(list(view.container, 'nav.items'), 'Move Ferrets later').click());
    await settle();
    expect(script.calls).toEqual([
      'set nav.items agenda,ferrets,asks,board,projects,insights,settings + set nav.hidden ',
    ]);
    await view.unmount();
  });

  test('the keyboard lifts, moves and drops a place: one save, on drop', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const grip = press(list(view.container, 'nav.items'), 'Reorder Board');
    const key = (name: string) =>
      interact(() => {
        grip.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
      });
    await key(' ');
    await key('ArrowUp');
    expect(script.calls).toEqual([]);
    await key('Enter');
    await settle();
    expect(script.calls).toEqual([
      'set nav.items ferrets,agenda,board,asks,projects,insights,settings + set nav.hidden ',
    ]);
    await view.unmount();
  });

  test('the eye hides a place and shows it again; Settings has no eye at all', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    await interact(() => press(list(view.container, 'nav.items'), 'Hide Board').click());
    await settle();
    expect(script.calls).toEqual([
      'set nav.items ferrets,agenda,asks,board,projects,insights,settings + set nav.hidden board',
    ]);
    const nav = list(view.container, 'nav.items');
    expect(
      [...nav.querySelectorAll('button')].some(
        button =>
          /Settings/.test(button.getAttribute('aria-label') ?? '') &&
          /^(Hide|Show) /.test(button.getAttribute('aria-label') ?? ''),
      ),
    ).toBe(false);
    expect(script.calls).toHaveLength(1);
    await view.unmount();
  });

  test('editing the wide nav of a legacy layout keeps Daemons, and writes the phone bar its own hidden list', async () => {
    const legacy = {
      ...DEFAULT_LAYOUT,
      nav: { ...DEFAULT_LAYOUT.nav, items: ['ferrets', 'daemons', 'settings'] },
      phone: { nav: { items: ['ferrets', 'board', 'settings'] } },
    };
    const script = scriptedLayouts(readOf({ layout: legacy }));
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    await interact(() => press(list(view.container, 'nav.items'), 'Hide Ferrets').click());
    await settle();
    expect(script.calls).toHaveLength(1);
    expect(script.calls[0]).toContain('set nav.items ferrets,daemons,settings');
    expect(script.calls[0]).toContain('set nav.hidden ferrets');
    expect(script.calls[0]).toContain('set phone.nav.hidden');
    await view.unmount();
  });

  test('a hidden place shows as hidden and its eye shows it again', async () => {
    const script = scriptedLayouts(
      readOf({ layout: { ...DEFAULT_LAYOUT, nav: { ...DEFAULT_LAYOUT.nav, hidden: ['board'] } } }),
    );
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const row = must(list(view.container, 'nav.items').querySelector<HTMLElement>('[data-hidden]'), 'the hidden row');
    expect(row.textContent).toContain('Board');
    await interact(() => press(list(view.container, 'nav.items'), 'Show Board').click());
    await settle();
    expect(script.calls).toEqual([
      'set nav.items ferrets,agenda,asks,board,projects,insights,settings + set nav.hidden ',
    ]);
    await view.unmount();
  });

  test('the top bar and the side panels have no hidden list: what is not named is hidden', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    expect(names(view.container, 'top')).toEqual(['daemon-picker', 'search', 'status']);
    await interact(() => press(list(view.container, 'top'), 'Show Status').click());
    await settle();
    expect(script.calls).toEqual(['set top daemon-picker,search,status']);
    await view.unmount();
  });

  test('the phone lists save their own phone keys: on this device by default, on the machine with no device', async () => {
    const script = scriptedLayouts();
    const device = fakeDevice();
    const view = await mount(<LayoutSettings connection={script.connection} device={device} />);
    await settle();
    await interact(() => press(list(view.container, 'phone.top'), 'Move Daemon picker later').click());
    expect(device.calls).toEqual(['set phone.top search,daemon-picker']);
    expect(script.calls).toEqual([]);
    await view.unmount();

    const alone = scriptedLayouts();
    const bare = await mount(<LayoutSettings connection={alone.connection} />);
    await settle();
    await interact(() => press(list(bare.container, 'phone.nav.items'), 'Hide Projects').click());
    await settle();
    expect(alone.calls).toEqual([
      'set phone.nav.items ferrets,agenda,asks,board,projects,insights,settings + set phone.nav.hidden projects',
    ]);
    await bare.unmount();
  });

  test('a refusal is the daemon’s sentence and its first reason, and the row goes back to what the daemon holds', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    script.refuseWith = refusal('"board" is not an installed screen');
    await interact(() => press(list(view.container, 'nav.items'), 'Hide Board').click());
    await settle();
    const alerts = [...view.container.querySelectorAll('[role="alert"]')].map(alert => alert.textContent);
    expect(alerts).toContain('that layout cannot be used: "board" is not an installed screen');
    expect(list(view.container, 'nav.items').querySelector('[data-hidden]')).toBeNull();
    await view.unmount();
  });

  test('switching layout and theme are the verbs `fy layout use` and `fy theme use`', async () => {
    const script = scriptedLayouts(
      readOf(
        {},
        listOf({
          themes: [
            { id: 'default', origin: 'built-in' },
            { id: 'studio', origin: 'saved' },
          ],
        }),
      ),
    );
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    expect(view.container.querySelector('select')).toBeNull();
    await choose(
      must(view.container.querySelector<HTMLElement>('[role="combobox"][aria-label="Layout"]'), 'layout'),
      'Compact',
    );
    await settle();
    await choose(
      must(view.container.querySelector<HTMLElement>('[role="combobox"][aria-label="Theme"]'), 'theme'),
      'studio (saved)',
    );
    await settle();
    expect(script.calls).toEqual(['use compact', 'theme studio']);
    await view.unmount();
  });

  test('the choosers name a built-in preset in plain words and draw a preview of the one in use', async () => {
    const script = scriptedLayouts(
      readOf(
        {},
        listOf({
          layouts: [
            { id: 'default', origin: 'built-in' },
            { id: 'compact', origin: 'built-in' },
            { id: 'mine', origin: 'saved' },
          ],
        }),
      ),
    );
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const layoutBox = must(
      view.container.querySelector<HTMLElement>('[role="combobox"][aria-label="Layout"]'),
      'layout',
    );
    await interact(() => layoutBox.click());
    const labels = [...document.querySelectorAll('[role="option"] [data-label]')].map(item => item.textContent);
    expect(labels).toEqual(['Default', 'Compact', 'mine (saved)']);
    await interact(() => layoutBox.click());
    const row = (name: string) => must(view.container.querySelector<HTMLElement>(`[data-setting-row="${name}"]`), name);
    expect(row('Layout').textContent).toContain('Default — the layout in use');
    expect(row('Layout').textContent).not.toContain('default —');
    expect(row('Layout').querySelector('[data-sp-label]')?.getAttribute('data-sp-label')).toBe('Layout: Default');
    expect(row('Theme').querySelector('[data-sp-label]')?.getAttribute('data-sp-label')).toBe('Theme: Default');
    // Choosing another layout moves its preview with it.
    script.held = compactRead();
    await choose(layoutBox, 'Compact');
    await settle();
    expect(row('Layout').querySelector('[data-sp-label]')?.getAttribute('data-sp-label')).toBe('Layout: Compact');
    await view.unmount();
  });

  test('reset asks first, and keeping it sends nothing', async () => {
    const script = scriptedLayouts(compactRead());
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    await interact(() => press(view.container, 'Reset').click());
    expect(script.calls).toEqual([]);
    await interact(() => press(view.container, 'Keep').click());
    expect(script.calls).toEqual([]);
    await interact(() => press(view.container, 'Reset').click());
    await interact(() => press(view.container, 'Confirm reset').click());
    await settle();
    expect(script.calls).toEqual(['reset']);
    await view.unmount();
  });

  test('B5-24 Confirm reset shows it is working while the machine answers, and a second press resets once', async () => {
    const script = scriptedLayouts(compactRead());
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const { api } = script.connection;
    const connection = {
      ...script.connection,
      api: {
        ...api,
        reset: async () => {
          await gate;
          return api.reset();
        },
      },
    };
    const view = await mount(<LayoutSettings connection={connection} />);
    await settle();
    await interact(() => press(view.container, 'Reset').click());
    const confirm = press(view.container, 'Confirm reset');
    await interact(() => confirm.click());
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(confirm.disabled).toBe(true);
    expect(confirm.textContent).toBe('Resetting…');
    await interact(() => confirm.click());
    release();
    await settle();
    expect(script.calls).toEqual(['reset']);
    expect([...view.container.querySelectorAll('button')].some(button => button.textContent === 'Confirm reset')).toBe(
      false,
    );
    await view.unmount();
  });

  test('on the device page Start over resets this device only and never the machine’s layout', async () => {
    const script = scriptedLayouts(compactRead());
    const device = fakeDevice({ inForce: COMPACT_LAYOUT, overrides: { density: 'compact' } });
    const view = await mount(<LayoutSettings connection={script.connection} device={device} />);
    await settle();
    const startOver = (): HTMLButtonElement => press(row(view.container, 'Start over'), 'Reset');
    await interact(() => startOver().click());
    // Asking first, and keeping it, touches nothing.
    await interact(() => press(view.container, 'Keep').click());
    expect(device.calls).toEqual([]);
    await interact(() => startOver().click());
    await interact(() => press(view.container, 'Confirm reset').click());
    await settle();
    expect(device.calls).toEqual(['reset']);
    expect(script.calls).toEqual([]);
    await view.unmount();
  });

  test('on the device page Start over has nothing to do while this device follows the shared layout', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} device={fakeDevice()} />);
    await settle();
    expect(press(row(view.container, 'Start over'), 'Reset').disabled).toBe(true);
    await view.unmount();
  });

  test('a layout is saved under a name Layouts accepts, and a saved one can be removed; a built-in cannot', async () => {
    const script = scriptedLayouts(
      readOf(
        {},
        listOf({
          layouts: [
            { id: 'default', origin: 'built-in' },
            { id: 'mine', origin: 'saved' },
          ],
        }),
      ),
    );
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const name = must(view.container.querySelector<HTMLInputElement>('input[placeholder="mine"]'), 'the name box');
    await type(name, 'My Layout');
    expect(press(view.container, 'Save layout').disabled).toBe(true);
    await type(name, 'work');
    await interact(() => press(view.container, 'Save layout').click());
    await settle();
    await interact(() => press(view.container, 'Remove mine').click());
    await settle();
    expect(script.calls).toEqual(['save work', 'remove mine']);
    expect(view.container.querySelectorAll('button[aria-label^="Remove "]')).toHaveLength(1);
    await view.unmount();
  });

  test('another writer’s change is read at once', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    script.held = compactRead();
    await interact(() => script.push());
    await settle();
    expect(group(view.container, 'Density').querySelector<HTMLInputElement>('input:checked')?.value).toBe('compact');
    await view.unmount();
    expect(script.listeners()).toBe(0);
  });

  test('the page is device-first: no switch, one set of rows, this device named as where a change is saved', async () => {
    const script = scriptedLayouts();
    const device = fakeDevice();
    const view = await mount(<LayoutSettings connection={script.connection} device={device} />);
    await settle();
    // There is no "where a change is saved" switch any more: a change is saved on this device.
    expect(view.container.querySelector('[role="radiogroup"][aria-label="Where a change is saved"]')).toBeNull();
    expect(view.container.textContent).not.toContain('Same on all my devices');
    expect(
      view.container
        .querySelector('[data-layout-scope="device"] , [data-layout-scope]')
        ?.getAttribute('data-layout-scope'),
    ).toBe('device');
    expect(view.container.querySelector('[data-layout-caption]')?.textContent).toBe(
      'Saved on this device only. It follows the shared layout until you change a row.',
    );
    expect(view.container.querySelectorAll('[role="radiogroup"][aria-label="Navigation"]')).toHaveLength(1);
    await pick(view.container, 'Navigation', 'bottom');
    expect(device.calls).toEqual(['set nav.side bottom']);
    expect(script.calls).toEqual([]);
    await view.unmount();
  });

  test('"Use on all my devices" is an explicit button: it saves this device’s own changes on the machine', async () => {
    const script = scriptedLayouts();
    const device = fakeDevice({
      overrides: {
        nav: { side: 'bottom' },
        density: 'compact',
        phone: { top: ['search'] },
        panels: { 'ferret.side': ['a', 'b'] },
      },
    });
    const view = await mount(<LayoutSettings connection={script.connection} device={device} />);
    await settle();
    expect(script.calls).toEqual([]);
    await interact(() => press(view.container, 'Use on all my devices').click());
    await settle();
    expect(script.calls).toEqual([
      'set nav.side bottom + set density compact + set phone.top search + set panels.ferret.side a,b',
    ]);
    expect(device.calls).toEqual([]);
    await view.unmount();
  });

  test('a device with nothing of its own has nothing to share, and nothing to follow again', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} device={fakeDevice()} />);
    await settle();
    expect(press(view.container, 'Use on all my devices').disabled).toBe(true);
    expect(press(view.container, 'Follow again').disabled).toBe(true);
    expect(view.container.textContent).toContain('This device has no changes of its own');
    await view.unmount();
  });

  test('a device that already differs says so, follows again on request, and still reaches the machine’s own rows', async () => {
    const script = scriptedLayouts();
    const device = fakeDevice({ inForce: COMPACT_LAYOUT, overrides: { density: 'compact' } });
    const view = await mount(<LayoutSettings connection={script.connection} device={device} />);
    await settle();
    expect(group(view.container, 'Density').querySelector<HTMLInputElement>('input:checked')?.value).toBe('compact');
    expect(view.container.querySelector('[data-layout-caption]')?.textContent).toBe(
      'Saved on this device only. 1 change is yours here; other devices are not touched.',
    );
    await interact(() => press(view.container, 'Follow again').click());
    expect(device.calls).toEqual(['reset']);
    // The machine's own Layout and Theme choosers and its saved layouts are still here, under "All my devices".
    expect(view.container.textContent).toContain('All my devices');
    expect(view.container.textContent).toContain('Save as a new layout');
    expect(script.calls).toEqual([]);
    await view.unmount();
  });

  test('outside a shell there is no device, so the page is the machine’s layout alone', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    expect(view.container.querySelector('[data-layout-scope]')).toBeNull();
    expect(view.container.textContent).not.toContain('Use on all my devices');
    await view.unmount();
  });

  test('the keys are grouped, and every choice says in plain text what the chosen word does', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const heads = [...view.container.querySelectorAll('[data-setting-group] > h3')].map(head => head.textContent);
    expect(heads).toEqual(['In use', 'Navigation', 'The page', 'On a phone', 'Saved layouts']);
    const row = must(view.container.querySelector<HTMLElement>('[data-setting-row="Density"]'), 'the Density row');
    expect(row.querySelector('[data-layout-caption]')?.textContent).toBe('Room between rows.');
    // The caption is outside the decorative preview, so a screen reader reads it.
    expect(row.querySelector('[data-layout-caption]')?.closest('[aria-hidden="true"]')).toBeNull();
    await view.unmount();
  });

  test('each navigation chip carries a name, Earlier, Later and an eye; the chip itself is the drag handle', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const chip = must(
      list(view.container, 'nav.items').querySelector<HTMLElement>('[data-chip-key="board"]'),
      'the Board chip',
    );
    expect(chip.querySelector('[data-chip-main]')?.textContent).toContain('Board');
    for (const name of ['Move Board earlier', 'Move Board later', 'Hide Board'])
      expect(press(chip, name)).toBeDefined();
    const first = must(
      list(view.container, 'nav.items').querySelector<HTMLElement>('[data-chip-key="ferrets"]'),
      'first',
    );
    expect(press(first, 'Move Ferrets earlier').getAttribute('aria-disabled')).toBe('true');
    await view.unmount();
  });

  test('a pointer drag of the whole chip drops it in the new place, and saves once', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const nav = list(view.container, 'nav.items');
    const chip = must(nav.querySelector<HTMLElement>('[data-chip-key="ferrets"]'), 'the Ferrets chip');
    // happy-dom has no layout: every chip is 100 x 40, one per row, so a chip's middle is its place down the list.
    const all = [...nav.querySelectorAll<HTMLElement>('[data-chip-key]')];
    all.forEach((element, index) => {
      Object.defineProperties(element, {
        offsetLeft: { value: 0, configurable: true },
        offsetTop: { value: index * 40, configurable: true },
        offsetWidth: { value: 100, configurable: true },
        offsetHeight: { value: 40, configurable: true },
      });
    });
    const point = (type: string, y: number) =>
      new PointerEvent(type, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        clientX: 10,
        clientY: y,
        bubbles: true,
        cancelable: true,
      });
    await interact(() => chip.dispatchEvent(point('pointerdown', 20)));
    await interact(() => document.dispatchEvent(point('pointermove', 130)));
    expect(script.calls).toEqual([]);
    await interact(() => document.dispatchEvent(point('pointerup', 130)));
    await settle();
    expect(script.calls).toHaveLength(1);
    expect(script.calls[0]).toContain('set nav.items agenda,asks,ferrets,board,projects');
    await view.unmount();
  });

  test('moving chips writes no browser storage', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} device={fakeDevice()} />);
    await settle();
    const before = [localStorage.length, sessionStorage.length];
    await interact(() => press(list(view.container, 'nav.items'), 'Hide Board').click());
    await settle();
    expect([localStorage.length, sessionStorage.length]).toEqual(before);
    await view.unmount();
  });

  test('a layout the shell refused is named under In use with the first reason', async () => {
    const script = scriptedLayouts();
    const device = fakeDevice({
      refused: {
        layout: 'default',
        issues: [{ at: 'panels.ferret.side', message: '"sitrep" is not a panel of ferret.side' }],
      },
    });
    const view = await mount(<LayoutSettings connection={script.connection} device={device} />);
    await settle();
    expect(view.container.textContent).toContain(
      'The layout "default" cannot be used here: "sitrep" is not a panel of ferret.side.',
    );
    await view.unmount();
  });
});

describe('the Layout tab through a short drop of the machine', () => {
  test('what was read stays where it is while the machine is away, and is read again behind it when it is back', async () => {
    const script = scriptedLayouts();
    const view = await mount(<LayoutSettings connection={script.connection} />);
    await settle();
    const navigation = group(view.container, 'Navigation');
    const readsBefore = script.reads();
    expect(readsBefore).toBeGreaterThan(0);

    await view.render(<LayoutSettings connection={script.connection} away />);
    await settle();
    expect(group(view.container, 'Navigation')).toBe(navigation);
    expect(view.container.querySelector('[data-loading]')).toBeNull();

    await view.render(<LayoutSettings connection={script.connection} away={false} backSignal={1} />);
    await settle();
    expect(group(view.container, 'Navigation')).toBe(navigation);
    expect(view.container.querySelector('[data-loading]')).toBeNull();
    expect(script.reads()).toBeGreaterThan(readsBefore);
    await view.unmount();
  });

  test('nothing read yet: no loader turns while the machine is away', async () => {
    const script = scriptedLayouts();
    script.readFails = undefined;
    const never = {
      ...script.connection,
      call: () => new Promise(() => undefined),
    } as unknown as typeof script.connection;
    const view = await mount(<LayoutSettings connection={never} away />);
    await settle();
    expect(view.container.querySelector('[data-loading]')).toBeNull();
    await view.unmount();
  });
});
