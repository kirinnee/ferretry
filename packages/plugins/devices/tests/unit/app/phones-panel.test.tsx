/**
 * THE PHONE TAB, mounted: the list, an open phone as an instance tab, the controls per kind, take over and hand back, the
 * pointer and keys going up the stream only while a person holds the phone, and the plain sentence when the grant is missing.
 */
import {
  ensureDom,
  installManualClock,
  interact,
  mount,
  settleUntil,
  WorkspaceInstances,
  WorkspaceInstancesProvider,
} from '@ferretry/app/testing';
import type { PanelIntent } from '@ferretry/kernel/manifest';
import { afterEach, describe, expect, test } from 'bun:test';
import { encodePictureChunks, type PhoneView } from '../../../contract/index.ts';
import { PhonesPanel } from '../../../app/features/phones-panel.tsx';
import { phoneClient, phoneView, refusal } from '../../support/app-client.ts';

ensureDom();

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
};
const pick = (selector: string): HTMLElement => {
  const found = document.body.querySelector<HTMLElement>(selector);
  if (found === null) throw new Error(`no ${selector}`);
  return found;
};
const press = async (selector: string): Promise<void> => {
  await interact(() => pick(selector).click());
  await settle();
};
const words = (): string => document.body.textContent ?? '';
const byLabel = (label: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll('button')].find(button => button.textContent?.trim() === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
};

/** A daemon that keeps phones in memory: open/control change the list the next read answers. */
function daemon(initial: PhoneView[]) {
  const phones = [...initial];
  const fake = phoneClient((route, init) => {
    if (route === 'GET /v1/devices') return { phones };
    // The phone the call names (`:phone`), else the first.
    const named = phones.findIndex(candidate => candidate.id === init?.params?.phone);
    const index = Math.max(0, named);
    const phone = phones[index] as PhoneView;
    if (route.endsWith('/open')) {
      phones[index] = { ...phone, open: true };
      return phones[index];
    }
    if (route.endsWith('/control')) return { holder: 'person' };
    phones[index] = { ...phone, open: false };
    return { closed: true };
  });
  return { ...fake, phones };
}

const PANEL = 'devices.phones';
const mountPanel = async (fake: ReturnType<typeof daemon>, intent?: PanelIntent) => {
  const store = new WorkspaceInstances();
  // The Phones panel is the one on show, as when a person picked it in the shell.
  store.select(PANEL);
  const page = await mount(
    <WorkspaceInstancesProvider store={store}>
      <PhonesPanel client={fake.client} pollMs={3_600_000} {...(intent === undefined ? {} : { intent })} />
    </WorkspaceInstancesProvider>,
  );
  await settle();
  return { store, page };
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('PhonesPanel', () => {
  test('reads its list every 5 seconds on show and every 15 behind another tab, and at once when it comes on show', async () => {
    const clock = installManualClock();
    try {
      const fake = daemon([phoneView('emu-1')]);
      const store = new WorkspaceInstances();
      store.select(PANEL);
      const page = await mount(
        <WorkspaceInstancesProvider store={store}>
          <PhonesPanel client={fake.client} />
        </WorkspaceInstancesProvider>,
      );
      await settle();
      const reads = (): number => fake.calls.filter(call => call.route === 'GET /v1/devices').length;
      const during = async (ms: number): Promise<number> => {
        const before = reads();
        for (let gone = 0; gone < ms; gone += 1_000) {
          await interact(() => clock.advance(1_000));
          await settle();
        }
        return reads() - before;
      };
      expect(await during(60_000)).toBe(12);
      await interact(() => store.select('chat'));
      await settle();
      expect(await during(60_000)).toBe(4);
      const before = reads();
      await interact(() => store.select(PANEL));
      await settle();
      expect(reads() - before).toBe(1);
      await page.unmount();
    } finally {
      clock.restore();
    }
  });

  test('says there are no phones, in a sentence', async () => {
    const { page } = await mountPanel(daemon([]));
    expect(words()).toContain('No phones yet');
    await page.unmount();
  });

  test('says what the device grant and the unlock are for when the daemon refuses', async () => {
    const fake = phoneClient(() => refusal(403));
    const store = new WorkspaceInstances();
    const page = await mount(
      <WorkspaceInstancesProvider store={store}>
        <PhonesPanel client={fake.client} pollMs={3_600_000} />
      </WorkspaceInstancesProvider>,
    );
    await settle();
    expect(words()).toContain('"device" grant');
    await page.unmount();
  });

  test('lists phones with their machine and shape, and opening one makes it a tab', async () => {
    const fake = daemon([phoneView('emu-1')]);
    const { store, page } = await mountPanel(fake);
    expect(words()).toContain('Android VM 1');
    expect(words()).toContain('360×720');
    await interact(() => byLabel('Open').click());
    await settle();
    expect(fake.calls.some(call => call.route.endsWith('/open'))).toBe(true);
    expect(store.list().map(tab => tab.key)).toEqual(['devices.phones:w1/emu-1']);
    expect(store.list()[0]?.label).toBe('Pixel emu-1');
    expect(pick('[data-phone-machine]').textContent).toBe('Android VM 1 · Android');
    await page.unmount();
  });

  test('shows an open phone at once, closes it from the tab’s ✕, and keeps the tab when the daemon refuses', async () => {
    const fake = daemon([phoneView('emu-1', { open: true })]);
    const { store, page } = await mountPanel(fake);
    expect(document.body.querySelector('[data-phone-screen]')).not.toBeNull();
    const key = 'devices.phones:w1/emu-1';
    await interact(async () => {
      await store.close(key);
    });
    await settle();
    expect(fake.calls.some(call => call.route.endsWith('/close'))).toBe(true);
    expect(store.list()).toEqual([]);
    await page.unmount();
  });

  describe('asked for one phone (a pressed %phone:)', () => {
    const asks = (target: string, action = 'show-phone'): PanelIntent => ({ id: 1, action, target });
    const opens = (fake: ReturnType<typeof daemon>): (string | undefined)[] =>
      fake.calls.filter(call => call.route.endsWith('/open')).map(call => call.params?.phone);

    test('opens it and shows its tab, once: a panel drawn anew does not open a phone that was closed since', async () => {
      const fake = daemon([phoneView('emu-1'), phoneView('emu-2')]);
      const { store, page } = await mountPanel(fake, asks('w1/emu-2'));
      expect(opens(fake)).toEqual(['emu-2']);
      expect(store.active()).toBe('devices.phones:w1/emu-2');
      await interact(async () => {
        await store.close('devices.phones:w1/emu-2');
      });
      await settle();
      await page.unmount();
      const again = await mount(
        <WorkspaceInstancesProvider store={store}>
          <PhonesPanel client={fake.client} intent={asks('w1/emu-2')} pollMs={3_600_000} />
        </WorkspaceInstancesProvider>,
      );
      await settle();
      expect(opens(fake)).toEqual(['emu-2']);
      await again.unmount();
    });

    test('shows one that is open already without opening it again', async () => {
      const fake = daemon([phoneView('emu-1', { open: true }), phoneView('emu-2', { open: true })]);
      const { store, page } = await mountPanel(fake, asks('w1/emu-2'));
      expect(opens(fake)).toEqual([]);
      expect(store.active()).toBe('devices.phones:w1/emu-2');
      await page.unmount();
    });

    test('leaves a phone that is not listed, and another panel’s request, alone', async () => {
      for (const intent of [asks('w1/emu-9'), asks('w1/emu-1', 'show-page')]) {
        const fake = daemon([phoneView('emu-1')]);
        const { page } = await mountPanel(fake, intent);
        expect(opens(fake)).toEqual([]);
        await page.unmount();
      }
    });

    test('is over with the next list that lacks it: a phone that comes back later does not open by itself', async () => {
      const fake = daemon([]);
      const store = new WorkspaceInstances();
      store.select(PANEL);
      const scene = (intent?: PanelIntent) => (
        <WorkspaceInstancesProvider store={store}>
          <PhonesPanel client={fake.client} pollMs={20} {...(intent === undefined ? {} : { intent })} />
        </WorkspaceInstancesProvider>
      );
      // Waits for the lists themselves, never for a time: on a busy computer the next one comes late. The second one asked for means the first is drawn.
      const nextList = async (): Promise<void> => {
        const asked = () => fake.calls.filter(call => call.route === 'GET /v1/devices').length;
        const before = asked();
        await settleUntil(() => asked() >= before + 2, 'the next list of phones', interact);
      };
      const page = await mount(scene());
      await settle();
      // It came a moment ago: the list on screen does not have it yet, the next one does.
      fake.phones.push(phoneView('emu-1'));
      await page.render(scene(asks('w1/emu-1')));
      await nextList();
      expect(opens(fake)).toEqual(['emu-1']);
      await page.render(scene({ ...asks('w1/emu-2'), id: 2 }));
      await nextList();
      fake.phones.push(phoneView('emu-2'));
      await nextList();
      expect(opens(fake)).toEqual(['emu-1']);
      await page.unmount();
    });

    test('outside a shell it is answered too, once', async () => {
      const fake = daemon([phoneView('emu-1')]);
      const page = await mount(<PhonesPanel client={fake.client} intent={asks('w1/emu-1')} pollMs={3_600_000} />);
      await settle();
      expect(opens(fake)).toEqual(['emu-1']);
      expect(document.body.querySelector('[data-phone-screen]')).not.toBeNull();
      await page.unmount();
    });
  });

  test('"All phones" goes back to the list; Show returns to the screen', async () => {
    const { page } = await mountPanel(daemon([phoneView('emu-1', { open: true })]));
    await interact(() => byLabel('All phones').click());
    await settle();
    expect(document.body.querySelector('[data-phones-list]')).not.toBeNull();
    await interact(() => byLabel('Show').click());
    await settle();
    expect(document.body.querySelector('[data-phone-screen]')).not.toBeNull();
    await page.unmount();
  });

  test('says so when opening is refused, and stays on the list', async () => {
    const fake = phoneClient(route =>
      route === 'GET /v1/devices'
        ? { phones: [phoneView('emu-1')] }
        : refusal(409, 'Close a phone before opening another.'),
    );
    const { page } = await mountPanel({ ...fake, phones: [] });
    await interact(() => byLabel('Open').click());
    await settle();
    expect(words()).toContain('Close a phone before opening another.');
    expect(document.body.querySelector('[data-phone-screen]')).toBeNull();
    await page.unmount();
  });
});

describe('the Phones panel and the shell', () => {
  const two = () => daemon([phoneView('emu-1', { open: true }), phoneView('emu-2')]);

  test('All phones keeps working after a phone is shown: open the first, list, open the second, and the second is the active tab', async () => {
    const { store, page } = await mountPanel(two());
    expect(pick('[data-phone-screen]').getAttribute('data-phone-screen')).toBe('w1/emu-1');
    expect(store.active()).toBe('devices.phones:w1/emu-1');
    await interact(() => byLabel('All phones').click());
    await settle();
    expect(document.body.querySelector('[data-phone-screen]')).toBeNull();
    expect(document.body.querySelector('[data-phones-list]')).not.toBeNull();
    // The list stays up on later reads, even though the first phone is still the one the tab row marks.
    await interact(() => byLabel('Open').click());
    await settle();
    expect(pick('[data-phone-screen]').getAttribute('data-phone-screen')).toBe('w1/emu-2');
    expect(store.active()).toBe('devices.phones:w1/emu-2');
    expect(store.list().map(tab => tab.key)).toEqual(['devices.phones:w1/emu-1', 'devices.phones:w1/emu-2']);
    // Back through the list to the first phone: Show selects its tab too, and a tab press still shows its screen.
    await interact(() => byLabel('All phones').click());
    await settle();
    await interact(() => [...document.body.querySelectorAll('button')].find(b => b.textContent === 'Show')?.click());
    await settle();
    expect(store.active()).toBe('devices.phones:w1/emu-1');
    expect(pick('[data-phone-screen]').getAttribute('data-phone-screen')).toBe('w1/emu-1');
    await page.unmount();
  });

  test('a hidden panel holds no picture stream: none before it is shown, it closes on Chat and opens again on return', async () => {
    const fake = two();
    const store = new WorkspaceInstances();
    const page = await mount(
      <WorkspaceInstancesProvider store={store}>
        <PhonesPanel client={fake.client} pollMs={3_600_000} />
      </WorkspaceInstancesProvider>,
    );
    await settle();
    // Mounted, its tab registered, but Chat (nothing yet) is on show: no stream.
    expect(store.list().map(tab => tab.key)).toEqual(['devices.phones:w1/emu-1']);
    expect(fake.opened).toHaveLength(0);
    await interact(() => store.select('devices.phones:w1/emu-1'));
    await settle();
    expect(fake.opened).toHaveLength(1);
    expect(fake.closes).toHaveLength(0);
    await interact(() => store.select('chat'));
    await settle();
    expect(fake.closes).toHaveLength(1);
    expect(document.body.querySelector('[data-phone-screen]')).toBeNull();
    await interact(() => store.select('devices.phones:w1/emu-1'));
    await settle();
    expect(fake.opened).toHaveLength(2);
    expect(document.body.querySelector('[data-phone-screen]')).not.toBeNull();
    await page.unmount();
  });
});

describe('PhoneScreen', () => {
  const live = async (view: PhoneView) => {
    const fake = daemon([view]);
    const { store, page } = await mountPanel(fake);
    await interact(() => {
      fake.daemon.open();
      for (const chunk of encodePictureChunks(1, 360, 720, new Uint8Array([1, 2, 3, 4]))) fake.daemon.frame(chunk);
    });
    await settle();
    return { fake, store, page };
  };

  test('draws the controls of each kind, disabled until a person holds the phone', async () => {
    const { page } = await live(phoneView('emu-1', { open: true }));
    const bar = pick('[data-phone-toolbar]');
    expect([...bar.querySelectorAll('button')].map(button => button.textContent).filter(Boolean)).toEqual([
      'Back',
      'Home',
      'Recents',
      'Rotate',
      'Take over',
    ]);
    expect(byLabel('Home').disabled).toBe(true);
    await page.unmount();
  });

  test('an iPhone gets Home, Rotate and Shake; a Watch its Crown and side button', async () => {
    const ios = await live(phoneView('sim-1', { open: true, kind: 'ios' }));
    expect(
      [...pick('[data-phone-toolbar]').querySelectorAll('button')].map(button => button.textContent).filter(Boolean),
    ).toContain('Shake');
    await ios.page.unmount();
    document.body.innerHTML = '';
    const watch = await live(phoneView('watch-1', { open: true, kind: 'watchos' }));
    expect(byLabel('Crown')).toBeDefined();
    expect(byLabel('Side button')).toBeDefined();
    await watch.page.unmount();
  });

  test('Take over asks the daemon, and a held phone lets controls, touch and keys up the stream', async () => {
    const { fake, page } = await live(phoneView('emu-1', { open: true, holder: 'person', heldByYou: true }));
    expect(byLabel('Hand back')).toBeDefined();
    await interact(() => byLabel('Home').click());
    expect(fake.sent.at(-1)).toBe('{"t":"key","key":"home"}');

    const glass = pick('[data-phone-glass]');
    glass.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 180, height: 360, right: 180, bottom: 360, x: 0, y: 0 }) as DOMRect;
    const pointer = (type: string, id: number, x: number, y: number) =>
      glass.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id, clientX: x, clientY: y }));
    await interact(() => {
      pointer('pointerdown', 5, 90, 180);
      pointer('pointermove', 5, 90, 90);
      pointer('pointermove', 77, 10, 10);
      pointer('pointerup', 5, 90, 90);
    });
    expect(fake.sent.slice(-3)).toEqual([
      '{"t":"touch","action":"down","pointer":0,"x":180,"y":360}',
      '{"t":"touch","action":"move","pointer":0,"x":180,"y":180}',
      '{"t":"touch","action":"up","pointer":0,"x":180,"y":180}',
    ]);
    await interact(() => {
      glass.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'h' }));
      glass.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }));
    });
    expect(fake.sent.at(-1)).toBe('{"t":"text","text":"h"}');
    await page.unmount();
  });

  test('a phone another screen holds says so, cannot be taken, and sends nothing up the stream', async () => {
    const { fake, page } = await live(phoneView('emu-1', { open: true, holder: 'person', heldByYou: false }));
    expect(words()).toContain('Held by another screen');
    expect(words()).not.toContain('You hold it');
    expect(byLabel('Take over').disabled).toBe(true);
    expect(byLabel('Home').disabled).toBe(true);
    const glass = pick('[data-phone-glass]');
    const before = fake.sent.length;
    await interact(() => {
      glass.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 5, clientY: 5 }));
      glass.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
    });
    expect(fake.sent.length).toBe(before);
    await page.unmount();
  });

  test('after Rotate in a narrow pane a touch lands where the picture is drawn, and a touch in the bars is no touch', async () => {
    const { fake, page } = await live(phoneView('emu-1', { open: true, holder: 'person', heldByYou: true }));
    // The phone turns: the next picture is landscape, drawn at 390 px wide inside a frame that stays tall.
    await interact(() => {
      for (const chunk of encodePictureChunks(2, 720, 360, new Uint8Array([1, 2, 3, 4]))) fake.daemon.frame(chunk);
    });
    await settle();
    const glass = pick('[data-phone-glass]');
    glass.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 390, height: 700, right: 390, bottom: 700, x: 0, y: 0 }) as DOMRect;
    const pointer = (type: string, id: number, x: number, y: number) =>
      glass.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id, clientX: x, clientY: y }));
    const before = fake.sent.length;
    await interact(() => {
      // The bar above the picture (the picture covers y 252.5–447.5): not a touch, its finger is given back.
      pointer('pointerdown', 3, 195, 100);
      pointer('pointermove', 3, 195, 300);
      pointer('pointerup', 3, 195, 300);
    });
    expect(fake.sent.length).toBe(before);
    await interact(() => {
      // A quarter across and a quarter down the picture itself, off centre.
      pointer('pointerdown', 4, 97.5, 301.25);
      pointer('pointerup', 4, 97.5, 301.25);
    });
    expect(fake.sent.slice(-2)).toEqual([
      '{"t":"touch","action":"down","pointer":0,"x":180,"y":90}',
      '{"t":"touch","action":"up","pointer":0,"x":180,"y":90}',
    ]);
    await interact(() => {
      // A lift in the bars still lifts the finger, where it was last seen on the picture.
      pointer('pointerdown', 5, 195, 350);
      pointer('pointerup', 5, 195, 20);
    });
    expect(fake.sent.at(-1)).toBe('{"t":"touch","action":"up","pointer":0,"x":360,"y":180}');
    await page.unmount();
  });

  test('does not send touch or keys while nobody holds the phone, and Take over / Hand back call the daemon', async () => {
    const { fake, page } = await live(phoneView('emu-1', { open: true }));
    const glass = pick('[data-phone-glass]');
    const before = fake.sent.length;
    await interact(() => {
      glass.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 5, clientY: 5 }));
      glass.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
    });
    expect(fake.sent.length).toBe(before);
    await press('[data-phone-take-over]');
    expect(fake.calls.find(call => call.route.endsWith('/control'))?.body).toEqual({ act: 'take-over' });
    await page.unmount();
  });

  test('folds the row into one menu that sends the same keys', async () => {
    const { fake, page } = await live(phoneView('emu-1', { open: true, holder: 'person', heldByYou: true }));
    await press('button[aria-label="Phone controls"]');
    const menu = pick('[data-phone-menu]');
    await interact(() =>
      [...menu.querySelectorAll('button')].find(button => button.textContent === 'Recents')?.click(),
    );
    expect(fake.sent.at(-1)).toBe('{"t":"key","key":"recents"}');
    expect(document.body.querySelector('[data-phone-menu]')).toBeNull();
    await page.unmount();
  });

  test('says why the screen ended and tries again on a press', async () => {
    const fake = daemon([phoneView('emu-1', { open: true })]);
    const { page } = await mountPanel(fake);
    await interact(() => fake.daemon.close('The worker disconnected.', 1000));
    await settle();
    expect(pick('[data-phone-ended]').textContent).toContain('The worker disconnected.');
    await interact(() => byLabel('Try again').click());
    await settle();
    expect(fake.opened).toHaveLength(2);
    expect(fake.opened[1]?.confirm).toBe(true);
    await page.unmount();
  });

  test('keeps the last picture under the sentence when the stream drops after it showed one', async () => {
    const { fake, page } = await live(phoneView('emu-1', { open: true }));
    await interact(() => fake.daemon.close('The worker disconnected.', 1000));
    await settle();
    expect(document.body.querySelector('[data-phone-glass] img')).not.toBeNull();
    expect(pick('[data-phone-ended]').textContent).toContain('The worker disconnected.');
    await page.unmount();
  });
});
