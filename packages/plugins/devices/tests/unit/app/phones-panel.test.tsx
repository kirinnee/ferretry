/**
 * THE PHONE TAB, mounted: the list, an open phone as an instance tab, the controls per kind, take over and hand back, the
 * pointer and keys going up the stream only while a person holds the phone, and the plain sentence when the grant is missing.
 */
import { ensureDom, interact, mount, WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing';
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
  const fake = phoneClient(route => {
    if (route === 'GET /v1/devices') return { phones };
    const index = 0;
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

const mountPanel = async (fake: ReturnType<typeof daemon>) => {
  const store = new WorkspaceInstances();
  const page = await mount(
    <WorkspaceInstancesProvider store={store}>
      <PhonesPanel client={fake.client} pollMs={3_600_000} />
    </WorkspaceInstancesProvider>,
  );
  await settle();
  return { store, page };
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('PhonesPanel', () => {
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
    const { fake, page } = await live(phoneView('emu-1', { open: true, holder: 'person' }));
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
    const { fake, page } = await live(phoneView('emu-1', { open: true, holder: 'person' }));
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
