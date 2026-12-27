import { describe, expect, it } from 'bun:test';
import {
  COMPOSER_SIZE_EXPLANATION,
  MARKDOWN_COMPOSER_EXPLANATION,
  MarkdownComposerSettings,
  VIM_COMPOSER_EXPLANATION,
} from '../../../../app/composer/markdown-composer-settings.tsx';
import { COMPOSER_SIZE_KEY } from '../../../../app/composer/composer-size.ts';
import { MD_COMPOSE_KEY, writeMdComposePref } from '@ferretry/app';
import { render, run } from '@ferretry/app/testing';

class MemoryStorage {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

class BrowserWindow {
  readonly listeners = new Map<string, Set<(event: Event) => void>>();

  addEventListener(type: string, listener: (event: Event) => void): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return true;
  }
}

const withBrowser = (body: (storage: MemoryStorage) => void): void => {
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new BrowserWindow() });
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    body(storage);
  } finally {
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'window');
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
};

const surface = (vimEnabled = false, onChangeVim: (enabled: boolean) => void = () => {}) => (
  <MarkdownComposerSettings vimEnabled={vimEnabled} onChangeVim={onChangeVim} />
);

/** The Vim switch is the only switch; the editor style and button layout are card groups. */
/** Open a row's (i), so the long text behind it is in the tree. */
const openInfo = (renderer: ReturnType<typeof render>, name: string): void => {
  const info = renderer.root.findAll(
    node => node.type === 'button' && node.props['aria-label'] === `More about ${name}`,
  );
  run(() => info[0]?.props.onClick());
};

const switches = (renderer: ReturnType<typeof render>) => renderer.root.findAllByProps({ role: 'switch' });

describe('MarkdownComposerSettings', () => {
  it('offers the editor styles as radios and changes the live preference', () => {
    withBrowser(storage => {
      writeMdComposePref('on');
      const renderer = render(surface());
      const styles = () =>
        renderer.root.findAll(node => node.type === 'input' && ['on', 'rich', 'off'].includes(node.props.value));

      expect(styles().map(style => [style.props.value, style.props.checked])).toEqual([
        ['on', true],
        ['rich', false],
        ['off', false],
      ]);
      expect(JSON.stringify(renderer.toJSON())).toContain('Markdown, Notion-style');
      expect(JSON.stringify(renderer.toJSON())).toContain('Plain text box');

      run(() => styles()[2]?.props.onChange());
      expect(storage.getItem(MD_COMPOSE_KEY)).toBe('off');
      expect(styles()[2]?.props.checked).toBe(true);
      run(() => styles()[1]?.props.onChange());
      expect(storage.getItem(MD_COMPOSE_KEY)).toBe('rich');
      run(() => styles()[0]?.props.onChange());
      expect(storage.getItem(MD_COMPOSE_KEY)).toBe('on');
      run(() => renderer.unmount());
    });
  });

  it('offers the size of the box as two radios, Compact on a computer until chosen, and changes the live preference', () => {
    withBrowser(storage => {
      const renderer = render(surface());
      const sizes = () =>
        renderer.root.findAll(node => node.type === 'input' && ['compact', 'large'].includes(node.props.value));
      const tree = () => JSON.stringify(renderer.toJSON());

      expect(tree()).toContain('Size of the box');
      // The old Button layout is gone: no stacked, no row, no auto, and nothing of what was stored for it is read.
      expect(tree()).not.toContain('Button layout');
      expect(sizes().map(size => [size.props.value, size.props.checked])).toEqual([
        ['compact', true],
        ['large', false],
      ]);
      expect(storage.getItem(COMPOSER_SIZE_KEY)).toBeNull();
      expect(COMPOSER_SIZE_EXPLANATION).toContain('moves nothing else');
      openInfo(renderer, 'Size of the box');
      expect(tree()).toContain(COMPOSER_SIZE_EXPLANATION);

      run(() => sizes()[1]?.props.onChange());
      expect(storage.getItem(COMPOSER_SIZE_KEY)).toBe('large');
      expect(sizes()[1]?.props.checked).toBe(true);
      run(() => sizes()[0]?.props.onChange());
      expect(storage.getItem(COMPOSER_SIZE_KEY)).toBe('compact');
      expect(sizes()[0]?.props.checked).toBe(true);
      run(() => renderer.unmount());
    });
  });

  it('says what is sent is the markdown typed, and holds no editor of its own', () => {
    withBrowser(() => {
      const renderer = render(surface());
      const tree = JSON.stringify(renderer.toJSON());

      openInfo(renderer, 'Style');
      expect(MARKDOWN_COMPOSER_EXPLANATION).toContain('what you send is markdown');
      expect(MARKDOWN_COMPOSER_EXPLANATION).toContain('markers kept faintly visible');
      expect(tree).toContain('Editor style');
      expect(renderer.root.findAllByType('textarea')).toHaveLength(0);
      expect(renderer.root.findAll(node => 'contentEditable' in node.props)).toHaveLength(0);
      run(() => renderer.unmount());
    });
  });

  it('offers Vim-style editing off by default and reports the reader’s choice', () => {
    withBrowser(() => {
      writeMdComposePref('off');
      const chosen: boolean[] = [];
      const renderer = render(surface(false, enabled => chosen.push(enabled)));
      const vim = switches(renderer)[0];

      expect(switches(renderer)).toHaveLength(1);
      expect(vim?.props['aria-checked']).toBe(false);
      expect(vim?.props.className).toContain('min-h-[44px]');
      expect(JSON.stringify(renderer.toJSON())).toContain('Vim-style editing');

      run(() => vim?.props.onClick());
      expect(chosen).toEqual([true]);
      run(() => renderer.unmount());
    });
  });

  it('shows an enabled Vim switch and states the physical-keyboard limit honestly', () => {
    withBrowser(() => {
      writeMdComposePref('off');
      const chosen: boolean[] = [];
      const renderer = render(surface(true, enabled => chosen.push(enabled)));

      expect(switches(renderer)[0]?.props['aria-checked']).toBe(true);
      // Escape has no on-screen key, so the limit is stated rather than implied.
      expect(VIM_COMPOSER_EXPLANATION).toContain('Off by default');
      expect(VIM_COMPOSER_EXPLANATION).toContain('normal and insert');
      expect(VIM_COMPOSER_EXPLANATION).not.toContain('visual');
      expect(VIM_COMPOSER_EXPLANATION).toContain('physical keyboard');
      openInfo(renderer, 'Vim-style editing');
      const tree = JSON.stringify(renderer.toJSON());
      expect(tree).toContain(VIM_COMPOSER_EXPLANATION);
      expect(tree).toContain('NORMAL and INSERT shown under the box');
      expect(renderer.root.findAllByType('textarea')).toHaveLength(0);

      run(() => switches(renderer)[0]?.props.onClick());
      expect(chosen).toEqual([false]);
      run(() => renderer.unmount());
    });
  });
});
