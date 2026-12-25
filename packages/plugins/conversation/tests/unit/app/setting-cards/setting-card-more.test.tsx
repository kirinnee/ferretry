/**
 * THE CARD'S TWO LATER SETTINGS: the layout, which can also be kept for every device (a write to the machine, with its own
 * Undo that can be refused), and quiet hours, a window of the day with its two times edited in the card.
 */
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { memoryStore, type SettingBinding } from '@ferretry/app';
import { interact, type Mounted, mount } from '@ferretry/app/testing';
import { askedSettings } from '../../../../app/setting-cards/card-lines.ts';
import { KeptChanges } from '../../../../app/setting-cards/kept-changes.ts';
import { SettingCard } from '../../../../app/setting-cards/setting-card.tsx';
import { DENSITY, type HeldSetting, held, MENU, MODE, QUIET, ran } from './card-kit.ts';

const NOW = Date.parse('2026-12-23T23:00:00.000Z');
const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

let chats = 0;
const draw = async (words: string, settings: readonly HeldSetting[]) => {
  chats += 1;
  const ferret = `more-${String(chats)}`;
  const asked = askedSettings(
    [ran(words)],
    settings.map(each => each.here),
    ferret,
  );
  // The card takes no click for a second after a press that did something: the clock moves on between two presses, as a person's would.
  let clock = NOW;
  const view = await mount(
    <SettingCard asked={asked} at={NOW} ferret={ferret} now={() => clock} record={new KeptChanges(memoryStore())} />,
  );
  mounted.push(view);
  const button = (name: string): HTMLButtonElement | undefined =>
    [...view.container.querySelectorAll('button')].find(each => each.textContent === name);
  const labels = (): string[] => [...view.container.querySelectorAll('button')].map(each => each.textContent ?? '');
  // A press that goes to the machine answers a turn later.
  const press = async (name: string): Promise<void> => {
    const found = button(name);
    if (found === undefined) throw new Error(`no button "${name}" in: ${labels().join(' | ')}`);
    clock += 1_000;
    await interact(() => found.click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  };
  /** A tap that does not move the clock: the second half of a double tap. */
  const tap = async (name: string): Promise<void> => {
    const found = button(name);
    if (found === undefined) throw new Error(`no button "${name}" in: ${labels().join(' | ')}`);
    await interact(() => found.click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  };
  const advance = (ms: number): void => {
    clock += ms;
  };
  return {
    view,
    button,
    labels,
    press,
    tap,
    advance,
    card: () => view.container.querySelector('[data-setting-card]') as HTMLElement,
    text: () => view.container.textContent ?? '',
  };
};

interface Machine {
  readonly writes: string[];
  readonly undos: (readonly [string, string])[];
}

/** The menu, held in memory, that can also be kept for every device through a machine of its own. */
const menu = (
  start: string,
  behave: { available?: boolean; refuse?: string; refuseUndo?: string; maybe?: boolean } = {},
  more: Partial<SettingBinding> = {},
) => {
  const machine: Machine = { writes: [], undos: [] };
  const setting: HeldSetting = held(MENU, start, {
    everywhere: {
      available: () => behave.available ?? true,
      write: async value => {
        machine.writes.push(value);
        if (behave.refuse !== undefined)
          throw behave.maybe === true
            ? Object.assign(new Error(behave.refuse), { maybeKept: true })
            : new Error(behave.refuse);
        setting.change(value);
        return `was-${start}`;
      },
      undo: async (mark, value) => {
        machine.undos.push([mark, value]);
        if (behave.refuseUndo !== undefined) throw new Error(behave.refuseUndo);
        setting.change(start);
      },
    },
    ...more,
  });
  return { setting, machine };
};

describe('the second tap of a double tap', () => {
  test('for a second after a press that did something no click inside the card does anything, the link out of the chat included', async () => {
    const { setting } = menu('side');
    Object.assign(setting.here, { href: '/settings/layout' });
    const { tap, advance, view, labels, card } = await draw('layout.menu bottom', [setting]);
    const link = (): HTMLElement => view.container.querySelector('a.fy-setting-link') as HTMLElement;
    const clickLink = (): MouseEvent => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link().dispatchEvent(event);
      return event;
    };
    await tap('Use A bar at the bottom here');
    expect(setting.value).toBe('bottom');
    expect(card().dataset['settingCard']).toBe('kept');
    // The same place, a moment later: Undo (or the link) now stands under the finger. Neither takes it.
    for (const wait of [120, 180, 400, 290]) {
      advance(wait);
      expect(clickLink().defaultPrevented).toBe(true);
      await tap('Undo');
      expect(setting.value).toBe('bottom');
      expect(labels()).toContain('Undo');
    }
    // Past the second it is a person pressing again: the link works at 1.2 s, and so does Undo.
    advance(1_000);
    expect(clickLink().defaultPrevented).toBe(false);
    await tap('Undo');
    expect(setting.value).toBe('side');
    expect(card().dataset['settingCard']).toBe('offer');
    // And Undo starts a second of its own: a click on the link 120, 300 and 700 ms after it does nothing, at 1.2 s it works.
    for (const wait of [120, 180, 400]) {
      advance(wait);
      expect(clickLink().defaultPrevented).toBe(true);
    }
    advance(500);
    expect(clickLink().defaultPrevented).toBe(false);
  });
});

describe('the quiet second after a press', () => {
  test('the buttons and the link look resting (aria-disabled) for exactly that second, and then do not', async () => {
    const { setting } = menu('side');
    Object.assign(setting.here, { href: '/settings/layout' });
    const { button, view, advance } = await draw('layout.menu bottom', [setting]);
    const link = (): HTMLElement => view.container.querySelector('a.fy-setting-link') as HTMLElement;
    const card = (): HTMLElement => view.container.querySelector('[data-setting-card]') as HTMLElement;
    jest.useFakeTimers();
    try {
      expect(button('Use A bar at the bottom here')?.getAttribute('aria-disabled')).toBeNull();
      expect(card().hasAttribute('data-resting')).toBe(false);
      await interact(() => button('Use A bar at the bottom here')?.click());
      // Pressed: Undo stands there, resting, and so do the other controls of the card.
      expect(card().dataset['settingCard']).toBe('kept');
      expect(card().hasAttribute('data-resting')).toBe(true);
      expect(button('Undo')?.getAttribute('aria-disabled')).toBe('true');
      expect(link().getAttribute('aria-disabled')).toBe('true');
      await interact(() => jest.advanceTimersByTime(999));
      expect(button('Undo')?.getAttribute('aria-disabled')).toBe('true');
      await interact(() => jest.advanceTimersByTime(2));
      expect(button('Undo')?.getAttribute('aria-disabled')).toBeNull();
      expect(link().getAttribute('aria-disabled')).toBeNull();
      expect(card().hasAttribute('data-resting')).toBe(false);
      // The next press that does something rests the card again.
      advance(1_001);
      await interact(() => button('Undo')?.click());
      expect(card().dataset['settingCard']).toBe('offer');
      expect(button('Use A bar at the bottom here')?.getAttribute('aria-disabled')).toBe('true');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('where Undo stands', () => {
  test('Undo is its own place (the left end of the row), and no "Use" button is marked as that place', async () => {
    const { setting } = menu('side');
    const { view, press, button } = await draw('layout.menu bottom', [setting]);
    const marked = (): string[] =>
      [...view.container.querySelectorAll('.fy-setting-undo')].map(each => each.textContent ?? '');
    // Before the press: the buttons that keep the change stand where Undo will not.
    expect(marked()).toEqual([]);
    await press('Use A bar at the bottom here');
    // After it: nothing but Undo stands in the place of the pressed button's row end, and it has its own mark.
    expect(button('Use A bar at the bottom here')).toBeUndefined();
    expect(marked()).toEqual(['Undo']);
  });
});

describe('On all my devices', () => {
  test('is a second press beside the first, says what it does, and drawn it changes nothing', async () => {
    const { setting, machine } = menu('side');
    const { labels, text, card } = await draw('layout.menu bottom', [setting]);
    expect(card().dataset['settingCard']).toBe('offer');
    expect(labels()).toContain('On all my devices');
    expect(labels()).toContain('Use A bar at the bottom here');
    expect(text()).toContain('This device or all');
    // One short line before the press; the longer sentence about "all my devices" comes only after it.
    expect(text()).toContain('At this screen size. Your phone and laptop each keep their own.');
    expect(text()).not.toContain('Kept on your computer');
    // The filled button comes first, so a keyboard that leaves little room still shows it.
    expect(labels().indexOf('Use A bar at the bottom here')).toBeLessThan(labels().indexOf('On all my devices'));
    expect(setting.value).toBe('side');
    expect(machine.writes).toEqual([]);
  });

  test('a long value says "Use it here" (4669: over 24 characters), and the second button stays', async () => {
    const { setting } = menu(
      'side',
      {},
      { label: value => (value === 'bottom' ? 'A bar at the very bottom of the screen' : value) },
    );
    const { labels } = await draw('layout.menu bottom', [setting]);
    expect(labels()).toContain('Use it here');
    expect(labels()).toContain('On all my devices');
  });

  test('"here" is this device alone: nothing goes to the machine', async () => {
    const { setting, machine } = menu('side');
    const { press, text, card } = await draw('layout.menu bottom', [setting]);
    await press('Use A bar at the bottom here');
    expect(setting.value).toBe('bottom');
    expect(machine.writes).toEqual([]);
    expect(card().dataset['settingCard']).toBe('kept');
    expect(text()).toContain('Only this device');
  });

  test('the second press writes to the machine once, says so, and Undo goes the machine’s way back', async () => {
    const { setting, machine } = menu('side');
    const { press, text, card, view, labels } = await draw('layout.menu bottom', [setting]);
    await press('On all my devices');
    expect(machine.writes).toEqual(['bottom']);
    expect(setting.value).toBe('bottom');
    expect(card().dataset['settingCard']).toBe('kept');
    expect(text()).toContain('All my devices');
    expect(text()).toContain('Kept on your computer for every device at this screen size.');
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe(
      'Changed on all your devices: Where the menu is: A bar at the bottom.',
    );
    expect(labels()).not.toContain('On all my devices');
    await press('Undo');
    // The note the machine gave when it wrote is what it is asked to undo with, and the value it was told to undo.
    expect(machine.undos).toEqual([['was-side', 'bottom']]);
    expect(setting.value).toBe('side');
    expect(card().dataset['settingCard']).toBe('offer');
  });

  test('a window turned to another width after the press still shows kept, and Undo puts the pressed key back', async () => {
    // At the width it was pressed at the menu reads "bottom"; at the width it is drawn at now it reads "side".
    const putBack: string[] = [];
    let seen = 'side';
    const setting: HeldSetting = held(MENU, 'side', {
      mark: () => 'wide',
      readAt: () => 'bottom',
      read: () => seen,
      restore: mark => {
        putBack.push(mark);
        seen = 'side';
      },
    });
    const { press, card, labels } = await draw('layout.menu bottom', [setting]);
    seen = 'bottom';
    await press('Use A bar at the bottom');
    seen = 'side';
    setting.change('side');
    expect(card().dataset['settingCard']).toBe('kept');
    expect(labels()).toContain('Undo');
    await press('Undo');
    expect(putBack).toEqual(['wide']);
  });

  test('the keyboard goes on to Undo after the second press, and back to "Use" after its Undo', async () => {
    const { setting } = menu('side');
    const { press, button } = await draw('layout.menu bottom', [setting]);
    await press('On all my devices');
    expect(document.activeElement).toBe(button('Undo') ?? null);
    await press('Undo');
    expect(document.activeElement).toBe(button('Use A bar at the bottom here') ?? null);
  });

  test('a card kept for every device does not say "holds until you reload", whatever this browser stores', async () => {
    const { setting } = menu('side', {}, { kept: () => false });
    const everywhere = await draw('layout.menu bottom', [setting]);
    await everywhere.press('On all my devices');
    expect(everywhere.text()).not.toContain('until you reload');
    const { setting: here } = menu('side', {}, { kept: () => false });
    const alone = await draw('layout.menu bottom', [here]);
    await alone.press('Use A bar at the bottom here');
    expect(alone.text()).toContain('until you reload');
  });

  test('a note this device cannot read does not take the row down: the card says what the device holds', async () => {
    const { setting } = menu(
      'side',
      {},
      {
        readAt: () => {
          throw new Error('this device cannot tell what it was');
        },
      },
    );
    const { press, card } = await draw('layout.menu bottom', [setting]);
    await press('On all my devices');
    expect(card().dataset['settingCard']).toBe('kept');
  });

  test('a write whose answer was lost is never "nothing was changed"', async () => {
    const { setting } = menu('side', { refuse: 'It may not have been kept: look in Settings.', maybe: true });
    const { press, view } = await draw('layout.menu bottom', [setting]);
    await press('On all my devices');
    const alert = view.container.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toContain('may not have been kept');
    expect(alert).not.toContain('Nothing was changed');
  });

  test('a lost answer on the second line still names the first line, which stays changed and could not be put back', async () => {
    const { setting: first } = menu('side', { refuseUndo: 'This machine did not answer.' });
    const second = held(DENSITY, 'comfortable', {
      everywhere: {
        available: () => true,
        write: async () => {
          throw Object.assign(new Error('It may not have been kept: look in Settings.'), { maybeKept: true });
        },
        undo: async () => undefined,
      },
    });
    const { press, view } = await draw('layout.menu=bottom layout.density=compact', [first, second]);
    await press('On all my devices');
    const alert = view.container.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toContain('Look at Where the menu is in Settings');
    expect(alert).toContain('may not have been kept');
    expect(alert).not.toContain('Nothing was changed');
  });

  test('the keyboard stays where somebody is typing outside the card while the machine answers', async () => {
    let answer: (() => void) | undefined;
    let kept: HeldSetting | undefined;
    const { setting } = menu(
      'side',
      {},
      {
        everywhere: {
          available: () => true,
          write: () =>
            new Promise<string>(resolve => {
              answer = () => {
                kept?.change('bottom');
                resolve('was-side');
              };
            }),
          undo: async () => undefined,
        },
      },
    );
    kept = setting;
    const { press, button } = await draw('layout.menu bottom', [setting]);
    const typing = document.createElement('input');
    document.body.append(typing);
    try {
      await press('On all my devices');
      typing.focus();
      await interact(async () => {
        answer?.();
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      expect(button('Undo')).toBeDefined();
      expect(document.activeElement).toBe(typing);
    } finally {
      typing.remove();
    }
  });

  test('the link to Settings stands under the title, a place no button takes, before and after a press', async () => {
    const { setting } = menu('side');
    Object.assign(setting.here, { href: '/settings/layout' });
    const { press, view, button } = await draw('layout.menu bottom', [setting]);
    const foot = (): HTMLElement => view.container.querySelector('.fy-setting-foot') as HTMLElement;
    const link = (): HTMLElement => view.container.querySelector('a.fy-setting-link') as HTMLElement;
    const check = (name: string): void => {
      const row = link().parentElement as HTMLElement;
      // Its row is a child of the card between the head and the lines: never in the foot, where the buttons come and go.
      expect(row.parentElement).toBe(view.container.querySelector('[data-setting-card]'));
      expect(row.previousElementSibling?.className).toBe('fy-setting-head');
      expect(foot().contains(link())).toBe(false);
      expect(foot().contains(button(name) ?? null)).toBe(true);
    };
    check('Use A bar at the bottom here');
    await press('Use A bar at the bottom here');
    check('Undo');
    expect(link().textContent).toBe('Open in Settings');
  });

  test('on a second device that already holds the value it does not claim to be for this device alone', async () => {
    const { setting } = menu('bottom');
    const { text, labels } = await draw('layout.menu bottom', [setting]);
    expect(text()).toContain('Already');
    expect(text()).not.toContain('Only this device');
    expect(labels()).not.toContain('Undo');
    const alone = await draw('look.mode dark', [held(MODE, 'dark')]);
    expect(alone.text()).toContain('Only this device');
  });

  test('a refusal by the machine is a sentence on the card; nothing is kept and nothing changed', async () => {
    const { setting, machine } = menu('side', { refuse: 'This machine’s layout cannot be reached.' });
    const { press, view, card } = await draw('layout.menu bottom', [setting]);
    await press('On all my devices');
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('cannot be reached');
    expect(machine.writes).toEqual(['bottom']);
    expect(setting.value).toBe('side');
    expect(card().dataset['settingCard']).toBe('offer');
  });

  test('an Undo the machine refuses stays kept, with the reason, and puts nothing back', async () => {
    const { setting } = menu('side', { refuseUndo: 'Another device changed it since, so nothing was put back.' });
    const { press, view, card } = await draw('layout.menu bottom', [setting]);
    await press('On all my devices');
    await press('Undo');
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('Another device changed it');
    expect(card().dataset['settingCard']).toBe('kept');
    expect(setting.value).toBe('bottom');
  });

  test('is not offered while the machine cannot be reached, nor for a setting that is this device’s alone', async () => {
    const away = menu('side', { available: false });
    const first = await draw('layout.menu bottom', [away.setting]);
    expect(first.labels()).not.toContain('On all my devices');
    expect(first.labels()).toContain('Use A bar at the bottom');
    const alone = held(MODE, 'light');
    const second = await draw('look.mode dark', [alone]);
    expect(second.labels()).not.toContain('On all my devices');
  });

  test('is not offered when one line of the card could not be kept there', async () => {
    const { setting } = menu('side');
    const { labels } = await draw('layout.menu=bottom look.mode=dark', [setting, held(MODE, 'light')]);
    expect(labels()).not.toContain('On all my devices');
    expect(labels()).toContain('Use these');
  });
});

describe('quiet hours', () => {
  const setInput = (element: HTMLInputElement, value: string): void => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  };

  test('says that they silence everything on this device, and shows the two times to edit', async () => {
    const quiet = held(QUIET, 'off');
    const { text, view, labels } = await draw('notify.quiet-hours 22:00-07:00', [quiet]);
    expect(text()).toContain('Quiet hours silence every notice on this device, “needs you” ones too.');
    expect(text()).toContain('Only this device');
    const times = [...view.container.querySelectorAll<HTMLInputElement>('input[type="time"]')];
    expect(times.map(each => each.value)).toEqual(['22:00', '07:00']);
    expect(labels()).toContain('Use 22:00 to 07:00');
    expect(quiet.value).toBe('off');
  });

  test('a time edited before the press is the one kept; two equal times keep the last window', async () => {
    const quiet = held(QUIET, 'off');
    const { view, press, labels } = await draw('notify.quiet-hours 22:00-07:00', [quiet]);
    const [from] = [...view.container.querySelectorAll<HTMLInputElement>('input[type="time"]')];
    await interact(() => setInput(from as HTMLInputElement, '21:30'));
    expect(labels()).toContain('Use 21:30 to 07:00');
    await interact(() => setInput(from as HTMLInputElement, '07:00'));
    expect(labels()).toContain('Use 21:30 to 07:00');
    await press('Use 21:30 to 07:00');
    expect(quiet.value).toBe('21:30-07:00');
  });

  test('"off" has no times to edit, and Undo of a window puts back what was there', async () => {
    const quiet = held(QUIET, '22:00-07:00');
    const off = await draw('notify.quiet-hours off', [quiet]);
    expect(off.view.container.querySelectorAll('input')).toHaveLength(0);
    await off.press('Use Off');
    expect(quiet.value).toBe('off');
    await off.press('Undo');
    expect(quiet.value).toBe('22:00-07:00');
  });
});
