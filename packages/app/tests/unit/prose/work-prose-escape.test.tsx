import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { provideToShell } from '../../../src/connect/provides.ts';
import { WorkProse } from '../../../src/prose/work-prose.tsx';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import { useDialogFocus } from '../../../src/ui/hooks/use-dialog-focus.ts';
import { interact, type Mounted, mount, must, pressKey } from '../../support/dom.ts';
import { entryOf, manifestOf } from '../shell/frame-fixtures.tsx';

/**
 * ONE ESCAPE CLOSES THE MEANING OF A WORD AND NOTHING MORE. Conversation's Durian opens a word as a meaning drawn into a portal and closes it
 * on Escape from a listener on `document` that never says it used the key; the item in the side panel hears the same key and used to close
 * with it. The box of a Work text says the key was used while one of its words is open, so the dialog around it stays; the second Escape
 * finds no open word and closes the dialog.
 */

/** Durian's word, as the page sees it: a word with aria-expanded, a meaning in a portal with its own Copy button, closed by `document`. */
const provider = () => {
  const manifest = manifestOf('conversation', { ui: { screens: [] } });
  return entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({}) }), {
      prose: function Durian({ text }) {
        const [open, setOpen] = useState(false);
        useEffect(() => {
          const close = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') setOpen(false);
          };
          document.addEventListener('keydown', close);
          return () => document.removeEventListener('keydown', close);
        }, []);
        return (
          <p>
            <button type="button" data-dh-slot="term" aria-expanded={open} onClick={() => setOpen(true)}>
              {text}
            </button>
            {open ? createPortal(<button type="button">Copy</button>, document.body) : null}
          </p>
        );
      },
    }),
  );
};

const closed: string[] = [];
function Panel({ children }: { children: ReactElement }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { onKeyDown } = useDialogFocus(true, ref, () => closed.push('panel'), { autoFocus: false });
  return (
    <div ref={ref} role="dialog" aria-label="Item" tabIndex={-1} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

const runtime = (): unknown => ({
  surfaces: [provider()],
  standing: () => ({ state: 'allowed' }),
  subscribe: () => () => undefined,
});
const shown = (text: string): ReactElement => (
  <ShellContext.Provider value={{ runtime: runtime() } as unknown as ShellModel}>
    <WithViewPlace place={{ daemon: 'd1', machine: 'Durian' } as unknown as ViewPlace}>
      <Panel>
        <WorkProse text={text} />
      </Panel>
    </WithViewPlace>
  </ShellContext.Provider>
);

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  closed.length = 0;
});
const word = (): HTMLElement => must(document.querySelector<HTMLElement>("[data-dh-slot='term']"), 'the word');
const open = async (): Promise<void> => {
  view = await mount(shown('trellis'));
  await interact(() => word().click());
  expect(word().getAttribute('aria-expanded')).toBe('true');
};

describe('an Escape with a word of an item open', () => {
  test('typed on the word: the meaning closes and the panel stays; the second one closes the panel', async () => {
    await open();
    await interact(() => pressKey(word(), 'Escape'));
    expect(word().getAttribute('aria-expanded')).toBe('false');
    expect(closed).toEqual([]);
    await interact(() => pressKey(word(), 'Escape'));
    expect(closed).toEqual(['panel']);
  });

  test('typed on the Copy button inside the meaning (drawn in a portal): the same', async () => {
    await open();
    const copy = must(
      [...document.querySelectorAll('button')].find(button => button.textContent === 'Copy'),
      'Copy',
    );
    await interact(() => pressKey(copy, 'Escape'));
    expect(word().getAttribute('aria-expanded')).toBe('false');
    expect(closed).toEqual([]);
    await interact(() => pressKey(word(), 'Escape'));
    expect(closed).toEqual(['panel']);
  });

  test('a text with no open word: Escape closes the panel at once, as before', async () => {
    view = await mount(shown('trellis'));
    await interact(() => pressKey(word(), 'Escape'));
    expect(closed).toEqual(['panel']);
  });

  test('another key never says it was used', async () => {
    await open();
    const typed = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    await interact(() => word().dispatchEvent(typed));
    expect(typed.defaultPrevented).toBe(false);
  });
});
