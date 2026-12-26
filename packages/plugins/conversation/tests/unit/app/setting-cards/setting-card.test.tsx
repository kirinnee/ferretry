/**
 * The card a person presses: drawn it changes nothing; one press changes this device; Undo puts back the old value; an
 * older or long-forgotten card does not ask again by itself.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { memoryStore } from '@ferretry/app';
import { interact, type Mounted, mount } from '@ferretry/app/testing';
import { askedSettings } from '../../../../app/setting-cards/card-lines.ts';
import { KeptChanges } from '../../../../app/setting-cards/kept-changes.ts';
import { SettingCard } from '../../../../app/setting-cards/setting-card.tsx';
import { type HeldSetting, held, MODE, ran, SPEED, VOICE } from './card-kit.ts';

const NOW = Date.parse('2026-12-23T23:00:00.000Z');
const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

/** A chat of its own per test: which card is the newest is remembered for the page. */
let chats = 0;
const chat = (): string => {
  chats += 1;
  return `ferret-${String(chats)}`;
};

const draw = async (
  words: string,
  settings: readonly HeldSetting[],
  {
    ferret = chat(),
    record = new KeptChanges(memoryStore()),
    at = NOW,
    key = 'call-1#0',
  }: { readonly ferret?: string; readonly record?: KeptChanges; readonly at?: number; readonly key?: string } = {},
) => {
  const asked = askedSettings(
    [ran(words, { key })],
    settings.map(each => each.here),
    ferret,
  );
  let clock = NOW;
  const view = await mount(<SettingCard asked={asked} at={at} ferret={ferret} now={() => clock} record={record} />);
  mounted.push(view);
  const card = (): HTMLElement => view.container.querySelector('[data-setting-card]') as HTMLElement;
  const button = (name: string): HTMLButtonElement => {
    const found = [...view.container.querySelectorAll('button')].find(
      each => each.textContent === name || each.getAttribute('aria-label') === name,
    );
    if (found === undefined) throw new Error(`no button "${name}" in: ${view.container.textContent ?? ''}`);
    return found;
  };
  /** One press, a second after the one before; `after`: sooner. */
  const press = (name: string, after = 1_000): Promise<void> => {
    clock += after;
    return interact(() => button(name).click());
  };
  return { view, card, button, press, text: () => view.container.textContent ?? '' };
};

describe('SettingCard', () => {
  test('drawn, it changes nothing; it shows now, then, and what the setting does not reach', async () => {
    const speed = held(SPEED, '1.1');
    const { card, text } = await draw('voice.speed slower', [speed]);
    expect(speed.value).toBe('1.1');
    expect(card().dataset['settingCard']).toBe('offer');
    expect(text()).toContain('Reading speed');
    expect(text()).toContain('Now 1.1x, would be 1.0x');
    expect(text()).toContain('Only this device');
    expect(text()).toContain('no speed setting yet');
  });

  test('one press keeps it, says so, and moves the keyboard to Undo; Undo puts back the old value', async () => {
    const speed = held(SPEED, '1.1');
    const { card, press, button, view } = await draw('voice.speed slower', [speed]);
    await press('Use 1.0x');
    expect(speed.value).toBe('1.0');
    expect(card().dataset['settingCard']).toBe('kept');
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe(
      'Changed on this device: Reading speed: 1.0x.',
    );
    expect(document.activeElement).toBe(button('Undo'));
    await press('Undo');
    expect(speed.value).toBe('1.1');
    expect(document.activeElement).toBe(button('Use 1.0x'));
  });

  test('a double press is one press, on "Use" and on "Undo"', async () => {
    const speed = held(SPEED, '1.1');
    const { press } = await draw('voice.speed slower', [speed]);
    await press('Use 1.0x');
    await press('Undo', 200);
    expect(speed.value).toBe('1.0');
    // Still the same burst: a press inside a second of the one that did something is part of it.
    await press('Undo', 400);
    expect(speed.value).toBe('1.0');
    await press('Undo', 399);
    expect(speed.value).toBe('1.0');
    await press('Undo');
    await press('Use 1.0x', 200);
    expect(speed.value).toBe('1.1');
  });

  test('while the device still looks for a name the card says so, and offers it once it is found', async () => {
    let names: readonly string[] = [];
    let done = false;
    const voice = held(VOICE, 'best', {
      ready: () => done,
      resolve: name => names.find(each => each === name),
    });
    const { text, card, button, press } = await draw('voice.voice Samantha', [voice]);
    expect(text()).toContain('Still looking');
    expect(text()).not.toContain('none by that name');
    expect(button('Use it').disabled).toBe(true);
    names = ['Samantha'];
    done = true;
    // The device's value is the same: only what it can find has changed.
    await interact(() => voice.change('best'));
    expect(card().dataset['settingCard']).toBe('offer');
    await press('Use Samantha');
    expect(voice.value).toBe('Samantha');
  });

  test('a long name stands in the box, not in the button: that would be wider than a phone', async () => {
    const name = 'com.apple.voice.premium.en-GB.Serena';
    const voice = held(VOICE, 'best', { ready: () => true, resolve: each => each });
    const { text, press } = await draw(`voice.voice ${name}`, [voice]);
    expect(text()).toContain(name);
    await press('Use it');
    expect(voice.value).toBe(name);
  });

  test('a name the device does not have after it looked is said to be none', async () => {
    const { text } = await draw('voice.voice Nobody', [
      held(VOICE, 'best', { ready: () => true, resolve: () => undefined }),
    ]);
    expect(text()).toContain('none by that name');
  });

  test('drawn again after a press (a reload) it offers no second step, and Undo still works', async () => {
    const speed = held(SPEED, '1.1');
    const [ferret, storage] = [chat(), memoryStore()];
    const first = await draw('voice.speed slower', [speed], { ferret, record: new KeptChanges(storage) });
    await first.press('Use 1.0x');
    await first.view.unmount();
    mounted.length = 0;
    const second = await draw('voice.speed slower', [speed], { ferret, record: new KeptChanges(storage) });
    expect(second.card().dataset['settingCard']).toBe('kept');
    expect(second.text()).not.toContain('0.9x');
    await second.press('Undo');
    expect(speed.value).toBe('1.1');
  });

  test('changed somewhere else since: no Undo, and the reason', async () => {
    const speed = held(SPEED, '1.1');
    const { press, text, view } = await draw('voice.speed slower', [speed]);
    await press('Use 1.0x');
    await interact(() => speed.change('1.8'));
    expect(text()).toContain('Now 1.8x: it was changed again since');
    expect([...view.container.querySelectorAll('button')].map(each => each.textContent)).not.toContain('Undo');
  });

  test('− and + move the offer before the press, and stop at the end of the range', async () => {
    const speed = held(SPEED, '1.0');
    const { press, button } = await draw('voice.speed slower', [speed]);
    await press('Reading speed: slower');
    expect(button('Reading speed: slower').disabled).toBe(true);
    expect(speed.value).toBe('1.0');
    await press('Use 0.8x');
    expect(speed.value).toBe('0.8');
  });

  test('several settings are one press; a line switched off is left alone', async () => {
    const [mode, speed] = [held(MODE, 'light'), held(SPEED, '1.1')];
    const { press, view, text } = await draw('look.mode=dark voice.speed=1.5', [mode, speed]);
    expect(text()).toContain('2 settings');
    const [first] = view.container.querySelectorAll<HTMLButtonElement>('[role="switch"]');
    await interact(() => first?.click());
    await press('Use these');
    expect([mode.value, speed.value]).toEqual(['light', '1.5']);
    expect(text()).toContain('Left at Light');
  });

  test('already so: said, with no press to make', async () => {
    const { text, view } = await draw('look.mode dark', [held(MODE, 'dark')]);
    expect(text()).toContain('Already Dark.');
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
  });

  test('a newer card for the same setting folds the older one; "Open again" changes nothing by itself', async () => {
    const speed = held(SPEED, '1.1');
    const ferret = chat();
    const older = await draw('voice.speed slower', [speed], { ferret, at: NOW - 60_000 });
    expect(older.card().dataset['settingCard']).toBe('offer');
    const newer = await draw('voice.speed faster', [speed], { ferret, key: 'call-2#0' });
    expect(older.card().dataset['settingCard']).toBe('folded');
    expect(newer.card().dataset['settingCard']).toBe('offer');
    await older.press('Open again');
    expect(older.card().dataset['settingCard']).toBe('offer');
    expect(speed.value).toBe('1.1');
  });

  test('beside a `fy show sign-in` command in one row: only setting boxes draw, the older one folds, the newest opens', async () => {
    const speed = held(SPEED, '1.1');
    const ferret = chat();
    const signIn = (key: string): ReturnType<typeof ran> => ({
      key,
      words: ['show', 'sign-in'],
      alone: true,
      state: 'ended',
    });
    const row = [
      ran('voice.speed slower', { key: 'call-1#0' }),
      signIn('call-2#0'),
      ran('voice.speed faster', { key: 'call-3#0' }),
    ];
    // The sign-in command is not a setting: the row hands over two setting requests for one setting (slower, then faster), and the newest wins.
    const asked = askedSettings(row, [speed.here], ferret);
    expect(asked.map(each => each.change)).toEqual([{ by: 0.1, kind: 'step' }]);
    const older = await draw('voice.speed slower', [speed], { ferret, at: NOW - 60_000 });
    const newer = await draw('voice.speed faster', [speed], { ferret, key: 'call-3#0' });
    expect(older.card().dataset['settingCard']).toBe('folded');
    expect(older.text()).toContain('asked again further down');
    expect(newer.card().dataset['settingCard']).toBe('offer');
    expect(older.view.container.textContent).not.toContain('sign');
    expect(newer.view.container.textContent).not.toContain('sign');
  });

  test('a double press on "Open again" opens the card and sets nothing', async () => {
    const speed = held(SPEED, '1.1');
    const { press } = await draw('voice.speed slower', [speed], { at: NOW - 24 * 60 * 60_000 });
    await press('Open again');
    await press('Use 1.0x', 200);
    expect(speed.value).toBe('1.1');
    await press('Use 1.0x');
    expect(speed.value).toBe('1.0');
  });

  test('a card nobody pressed since yesterday is folded', async () => {
    const { card } = await draw('voice.speed slower', [held(SPEED, '1.1')], { at: NOW - 24 * 60 * 60_000 });
    expect(card().dataset['settingCard']).toBe('folded');
  });

  test('a write that fails says that nothing was changed', async () => {
    const speed = held(SPEED, '1.1', {
      write: () => {
        throw new Error('the browser is full');
      },
    });
    // The way back is the same write: a store that refuses both has changed nothing.
    const { press, view } = await draw('voice.speed slower', [speed]);
    await press('Use 1.0x');
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('the browser is full');
    expect(speed.value).toBe('1.1');
  });

  test('a preview is heard before the press, changes nothing, and ends with the card', async () => {
    const played: string[] = [];
    let stops = 0;
    const speed = held(SPEED, '1.1', {
      preview: () => ({
        label: 'Hear it',
        play: value => {
          played.push(value);
          return () => {
            stops += 1;
          };
        },
      }),
    });
    const { press, view } = await draw('voice.speed slower', [speed]);
    await press('Hear it');
    expect(played).toEqual(['1.0']);
    expect(speed.value).toBe('1.1');
    await press('Stop');
    await press('Hear it');
    await view.unmount();
    mounted.length = 0;
    expect(stops).toBe(2);
  });

  test('a browser that keeps nothing, and a value that needs a warning, are said', async () => {
    const speed = held(SPEED, '1.1', { kept: () => false, warning: value => `${value} is sent away.` });
    const { press, text } = await draw('voice.speed slower', [speed]);
    expect(text()).toContain('1.0 is sent away.');
    await press('Use 1.0x');
    expect(text()).toContain('until you reload');
  });
});
