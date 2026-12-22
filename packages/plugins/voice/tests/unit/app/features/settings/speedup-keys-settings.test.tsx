/**
 * Settings › This device › Speed-up keys, driven against a real vault (real WebCrypto, in-memory
 * records) whose network is a fake provider. What matters is what the screen never does: show a key
 * after it is saved, or test one on load.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import {
  DeviceKeyCard,
  keyTestLine,
  SPEEDUP_KEYS_FALLBACK,
  SPEEDUP_KEYS_INTRO,
  SPEEDUP_KEYS_STORAGE,
  SpeedupKeysSettings,
  savedKeyLine,
} from '../../../../../app/features/settings/speedup-keys-settings.tsx';
import { DeviceSpeedupKeys, SPEEDUP_KEY_SHAPE_SENTENCE } from '../../../../../app/lib/stt/speedup-keys.ts';
import { interact, mount, must, submit, typeInto } from '../../../../support/app/dom.ts';
import { render, run, runAsync } from '../../../../support/app/react.ts';

const KEY = 'gsk_test_0123456789abcdXY';
const noop = () => undefined;

const vault = (answer: () => Response = () => Response.json({ data: [{ id: 'a' }, { id: 'b' }] })) => {
  const records = new Map<string, unknown>();
  const urls: string[] = [];
  const keys = new DeviceSpeedupKeys(
    {
      get: async slot => records.get(slot),
      put: async (slot, value) => void records.set(slot, value),
      delete: async slot => void records.delete(slot),
    },
    crypto.subtle,
    async url => {
      urls.push(String(url));
      return answer();
    },
  );
  return { keys, records, urls };
};

/** One token per test: a wait ends with the test that began it (never with a count of rounds, never by the next test's reset). */
let token = { over: false };
beforeEach(() => {
  token = { over: false };
});
afterEach(() => {
  token.over = true;
});

/**
 * Lets WebCrypto and the vault's promises settle, inside `act`, until `done` holds. WebCrypto takes real time, so a
 * fixed number of rounds is a guess a busy server loses; the wait is for what the screen must show.
 */
const until = async (done: () => boolean): Promise<void> => {
  const mine = token;
  while (!mine.over && !done()) await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 1)));
};

const card = (renderer: ReactTestRenderer, provider: string): ReactTestInstance =>
  renderer.root.find(node => node.type === 'li' && node.props['data-device-key'] === provider);
const button = (scope: ReactTestInstance, label: string): ReactTestInstance =>
  scope.find(node => node.type === 'button' && node.props['aria-label'] === label);
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join(' ');
const text = (node: ReactTestInstance | ReactTestRenderer): string => textOf('root' in node ? node.root : node);

/** The same, for a real DOM. */
const untilDom = async (done: () => boolean): Promise<void> => {
  const mine = token;
  while (!mine.over && !done()) await interact(async () => await new Promise(resolve => setTimeout(resolve, 1)));
};
const domCard = (container: HTMLElement, provider: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`li[data-device-key="${provider}"]`), `the ${provider} card`);
/** Each key row keeps its long explanation behind its (i). */
const openInfo = (renderer: ReactTestRenderer): void =>
  run(() => {
    for (const info of renderer.root.findAll(
      node => node.type === 'button' && node.props['data-setting-info'] !== undefined,
    ))
      info.props.onClick();
  });

describe('the speed-up keys lines', () => {
  it('should say only that a key is saved and how it ends', () => {
    expect(savedKeyLine({ kind: 'saved', endsWith: 'XY' })).toBe('Saved · ends with ••XY');
    expect(savedKeyLine({ kind: 'none' })).toBeUndefined();
    expect(keyTestLine({ ok: true, models: 1 })).toBe('Worked: this key can use 1 model.');
    expect(keyTestLine({ ok: true, models: 3 })).toBe('Worked: this key can use 3 models.');
    expect(keyTestLine({ ok: false, message: 'Groq rejected it.' })).toBe('Failed: Groq rejected it.');
  });
});

describe('Settings › This device › Speed-up keys', () => {
  it('should say what it is, where the key lives, and what happens without one, and test nothing on load', async () => {
    // Arrange
    const { keys, urls } = vault();

    // Act
    const renderer = render(<SpeedupKeysSettings keys={keys} />);
    await until(() => text(renderer).includes('Not saved'));
    openInfo(renderer);

    // Assert
    const page = text(renderer);
    for (const sentence of [SPEEDUP_KEYS_INTRO, SPEEDUP_KEYS_STORAGE, SPEEDUP_KEYS_FALLBACK])
      expect(page).toContain(sentence);
    expect(page).toContain('Not saved');
    expect(page).toContain('https://console.groq.com/keys');
    expect(page).toContain('https://cloud.cerebras.ai');
    expect(button(card(renderer, 'groq'), 'Test the Groq key').props.disabled).toBe(true);
    expect(button(card(renderer, 'groq'), 'Remove the Groq key from this device').props.disabled).toBe(true);
    expect(urls).toEqual([]);
  });

  it('should save a key, clear the field, and never show the key again', async () => {
    // Arrange
    const { keys } = vault();
    const mounted = await mount(<SpeedupKeysSettings keys={keys} />);
    try {
      await untilDom(() => (mounted.container.textContent ?? '').includes('Not saved'));
      const groq = domCard(mounted.container, 'groq');
      const input = must(groq.querySelector<HTMLInputElement>('input'), 'the Groq key field');

      // Act
      await typeInto(input, `  ${KEY}  `);
      // Typed: the field holds it as its live value only, never as the `value` attribute or anywhere in the markup.
      expect(input.getAttribute('value')).toBeNull();
      expect(mounted.container.innerHTML).not.toContain(KEY);
      await submit(groq.querySelector('form'));
      await untilDom(() => (mounted.container.textContent ?? '').includes('Saved · ends with ••XY'));

      // Assert
      const page = mounted.container.textContent ?? '';
      expect(page).toContain('Saved · ends with ••XY');
      expect(page).not.toContain(KEY);
      expect(mounted.container.innerHTML).not.toContain(KEY);
      expect(input.value).toBe('');
      expect(groq.querySelector('input')?.getAttribute('aria-label')).toBe('Replace the Groq key');
      expect(domCard(mounted.container, 'cerebras').textContent).toContain('Not saved');
    } finally {
      await mounted.unmount();
    }
  });

  it('should Test a saved key against its own provider, then Remove it', async () => {
    // Arrange
    const { keys, urls } = vault();
    await keys.save('groq', KEY);
    const renderer = render(<SpeedupKeysSettings keys={keys} />);
    await until(() => button(card(renderer, 'groq'), 'Test the Groq key').props.disabled === false);

    // Act
    await runAsync(async () => button(card(renderer, 'groq'), 'Test the Groq key').props.onClick());
    await until(() => text(card(renderer, 'groq')).includes('Worked:'));
    const tested = text(card(renderer, 'groq'));
    await runAsync(async () => button(card(renderer, 'groq'), 'Remove the Groq key from this device').props.onClick());
    await until(() => text(card(renderer, 'groq')).includes('Not saved'));

    // Assert
    expect(urls).toEqual(['https://api.groq.com/openai/v1/models']);
    expect(tested).toContain('Worked: this key can use 2 models.');
    expect(text(card(renderer, 'groq'))).toContain('Not saved');
    expect(await keys.status('groq')).toEqual({ kind: 'none' });
  });

  it('should say why a pasted value was refused, and keep nothing', async () => {
    // Arrange
    const { keys, records } = vault();
    const mounted = await mount(<SpeedupKeysSettings keys={keys} />);
    try {
      await untilDom(() => (mounted.container.textContent ?? '').includes('Not saved'));
      const cerebras = domCard(mounted.container, 'cerebras');

      // Act
      await typeInto(cerebras.querySelector('input'), 'not a key');
      await submit(cerebras.querySelector('form'));
      await untilDom(() => (mounted.container.textContent ?? '').includes(SPEEDUP_KEY_SHAPE_SENTENCE));

      // Assert
      expect(domCard(mounted.container, 'cerebras').textContent).toContain(SPEEDUP_KEY_SHAPE_SENTENCE);
      expect(records.size).toBe(0);
    } finally {
      await mounted.unmount();
    }
  });

  it('should say a key this browser can no longer open is unreadable, and still allow Remove', async () => {
    // Arrange
    const { keys, records } = vault();
    records.set('provider:groq', 'damaged');

    // Act
    const renderer = render(<SpeedupKeysSettings keys={keys} />);
    await until(() => text(card(renderer, 'groq')).includes('can no longer open the key it saved'));

    // Assert
    expect(text(card(renderer, 'groq'))).toContain('can no longer open the key it saved');
    expect(button(card(renderer, 'groq'), 'Remove the Groq key from this device').props.disabled).toBe(false);
    expect(button(card(renderer, 'groq'), 'Test the Groq key').props.disabled).toBe(true);
  });

  it('should say so when the page has no key store', () => {
    // Act
    const renderer = render(<SpeedupKeysSettings keys={null} />);

    // Assert
    expect(text(renderer)).toContain('no key can be saved here');
    expect(
      renderer.root.findAll(node => node.type === 'li' && node.props['data-device-key'] !== undefined),
    ).toHaveLength(0);
  });

  it('should read the app store’s keys when none are handed in', () => {
    // Act — outside a store there are none, which is the honest answer.
    const renderer = render(<SpeedupKeysSettings />);

    // Assert
    expect(text(renderer)).toContain('no key can be saved here');
  });
});

describe('one key card', () => {
  const base = {
    provider: 'groq' as const,
    test: null,
    error: null,
    onSave: noop,
    onTest: noop,
    onRemove: noop,
  };

  it('should show each busy state and lock every action while one runs', () => {
    for (const [busy, label] of [
      ['saving', 'Saving…'],
      ['testing', 'Testing…'],
      ['removing', 'Removing…'],
    ] as const) {
      const renderer = render(<DeviceKeyCard {...base} status={{ kind: 'saved', endsWith: 'XY' }} busy={busy} />);
      expect(text(renderer)).toContain(label);
      expect(button(renderer.root, 'Test the Groq key').props.disabled).toBe(true);
    }
  });

  it('should not submit an empty field, and say it is checking before the first read', () => {
    // Arrange
    const saved: string[] = [];
    const renderer = render(
      <DeviceKeyCard {...base} status={undefined} busy={null} onSave={value => void saved.push(value)} />,
    );

    // Act
    run(() => renderer.root.findByType('form').props.onSubmit({ preventDefault: noop }));

    // Assert
    expect(saved).toEqual([]);
    expect(text(renderer)).toContain('Checking…');
  });

  it('should show a failed Test and an error', () => {
    // Act
    const renderer = render(
      <DeviceKeyCard
        {...base}
        status={{ kind: 'saved', endsWith: 'XY' }}
        busy={null}
        test={{ ok: false, message: 'Groq rejected it.' }}
        error="Something went wrong."
      />,
    );

    // Assert
    expect(text(renderer)).toContain('Failed: Groq rejected it.');
    expect(text(renderer)).toContain('Something went wrong.');
  });
});
