/** The row of answers over the message box: one row, every answer filled alike, a label up to two lines, else all under each other. */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { noteRequestPress } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import { DockAnswers } from '../../../../app/features/agenda/dock-answers.tsx';

ensureDom();

/** Widths as a browser would give them: a letter is 8 px, a label's box is `room` wide, a line is 20 px high. */
const withWidths = async (room: () => number, run: () => Promise<void>): Promise<void> => {
  const isLabel = (element: HTMLElement): boolean => element.className === 'fy-dock-answer__label';
  const names = ['scrollWidth', 'clientWidth', 'scrollHeight'] as const;
  const kept = names.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  const words = (element: HTMLElement): number => (element.textContent ?? '').length * 8;
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      // Text wraps at spaces: the label is as wide as its box, unless its longest word is wider.
      return isLabel(this)
        ? Math.max(room(), Math.max(...(this.textContent ?? '').split(' ').map(word => word.length * 8)))
        : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return isLabel(this) ? room() : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return isLabel(this) ? Math.ceil(words(this) / room()) * 20 : 0;
    },
  });
  try {
    await run();
  } finally {
    names.forEach((name, at) => {
      const was = kept[at];
      if (was === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, was);
    });
  }
};

const Row = ({ labels, pick }: { readonly labels: readonly string[]; readonly pick?: string }) => (
  <DockAnswers
    choices={labels.map(label => ({
      key: label,
      label,
      onPress: () => undefined,
      ...(label === pick ? { recommended: true } : {}),
    }))}
    disabled={false}
    pressed={null}
  />
);
const row = (root: HTMLElement) => root.querySelector<HTMLElement>('.fy-dock-answers');

describe('the answers over the message box', () => {
  it('are always the row on the box, side by side while every label fits in two lines', async () => {
    await withWidths(
      () => 100,
      async () => {
        const view = await mount(<Row labels={['January', 'In the week after Easter']} />);
        // 24 letters = 192 px in a 100 px button: two lines, still side by side.
        expect(row(view.container)?.getAttribute('data-dock-place')).toBe('answers');
        expect(row(view.container)?.hasAttribute('data-stack')).toBe(false);
        expect(row(view.container)?.hasAttribute('inert')).toBe(false);
        expect(row(view.container)?.hasAttribute('data-measure')).toBe(false);
        await view.unmount();
      },
    );
  });

  it('put ALL answers under each other when one label needs more than two lines, and back when there is room', async () => {
    const long = 'In the week after Easter, when the whole team is back from leave';
    await withWidths(
      () => 100,
      async () => {
        const view = await mount(<Row labels={['January', long]} />);
        expect(row(view.container)?.hasAttribute('data-stack')).toBe(true);
        // They never leave the box: the row and its answers are still there, pressable.
        expect(row(view.container)?.getAttribute('data-dock-place')).toBe('answers');
        expect(view.container.querySelectorAll('[data-answer]')).toHaveLength(2);
        await view.render(<Row labels={['January', 'April']} />);
        expect(row(view.container)?.hasAttribute('data-stack')).toBe(false);
        await view.unmount();
      },
    );
  });

  it('stack when one word is wider than its button, rather than cutting it', async () => {
    await withWidths(
      () => 40,
      async () => {
        const view = await mount(<Row labels={['Yes', 'Okay']} />);
        // "Okay" is 32 px in a 40 px box: fits. A longer single word does not.
        expect(row(view.container)?.hasAttribute('data-stack')).toBe(false);
        await view.render(<Row labels={['Yes', 'Unquestionably']} />);
        expect(row(view.container)?.hasAttribute('data-stack')).toBe(true);
        await view.unmount();
      },
    );
  });

  it('fill every answer alike: the recommended one is told by its badge and its spoken word, not by another fill', async () => {
    await withWidths(
      () => 200,
      async () => {
        const view = await mount(<Row labels={['Blue', 'Green', 'Red']} pick="Green" />);
        const buttons = [...view.container.querySelectorAll<HTMLElement>('[data-answer]')];
        expect(new Set(buttons.map(button => button.getAttribute('data-variant'))).size).toBe(1);
        expect(buttons[0]?.getAttribute('data-variant')).toBe('primary');
        expect(buttons.map(button => button.querySelector('.fy-dock-answer__badge')?.textContent ?? null)).toEqual([
          null,
          'My pick',
          null,
        ]);
        expect(buttons[1]?.querySelector('.sr-only')?.textContent).toBe(', my pick');
        expect(buttons[1]?.hasAttribute('data-recommended')).toBe(true);
        await view.unmount();
      },
    );
  });
});

describe('"My pick"', () => {
  it('never hold back an answer that allows nothing: three of them within a second, and one right after a yes', async () => {
    const sent: string[] = [];
    const choice = (label: string, allows = false) => ({
      key: label,
      label,
      detail: undefined,
      recommended: false,
      allows,
      onPress: () => void sent.push(label),
    });
    const view = await mount(<DockAnswers choices={[choice('Got it')]} disabled={false} pressed={null} />);
    const press = async (label: string) =>
      await interact(() =>
        [...view.container.querySelectorAll('button')].find(each => each.textContent?.includes(label))?.click(),
      );
    for (let item = 0; item < 3; item += 1) await press('Got it');
    expect(sent).toEqual(['Got it', 'Got it', 'Got it']);
    noteRequestPress();
    await view.render(
      <DockAnswers choices={[choice('Allow', true), choice('Blue')]} disabled={false} pressed={null} still="A1:1" />,
    );
    await press('Allow');
    await press('Blue');
    expect(sent.slice(3)).toEqual(['Blue']);
    await view.unmount();
  });

  it('is not drawn when the only answer is the recommended one', async () => {
    await withWidths(
      () => 200,
      async () => {
        const view = await mount(<Row labels={['Yes']} pick="Yes" />);
        expect(view.container.querySelector('.fy-dock-answer__badge')).toBeNull();
        expect(view.container.querySelector('.sr-only')).toBeNull();
        await view.unmount();
      },
    );
  });
});

describe('the answers’ stylesheet', () => {
  const css = readFileSync(new URL('../../../../app/features/agenda/dock-answers.css', import.meta.url), 'utf8');
  const rule = (selector: string): string =>
    css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} \\{[^}]*\\}`, 'u'))?.[0] ?? '';

  it('is one row of equal parts, and every answer is 44 px high on every width', () => {
    const rowRule = rule('.fy-dock-answers');
    expect(rowRule).toContain('display: grid;');
    expect(rowRule).toContain('grid-auto-columns: minmax(0, 1fr);');
    expect(rowRule).toContain('grid-auto-flow: column;');
    expect(rule('.fy-dock-answers[data-stack]')).toContain('grid-auto-flow: row;');
    // Stacked, the row has a greatest height and its own scroll: three long answers never fill the screen over the item.
    expect(rule('.fy-dock-answers[data-stack]')).toContain('max-height: calc(var(--app-h, 100dvh) * 0.4);');
    expect(rule('.fy-dock-answers[data-stack]')).toContain('overflow-y: auto;');
    expect(rule('.fy-dock-answers[data-stack]')).toContain('grid-auto-rows: max-content;');
    expect(rule('.fy-dock-answers[data-stack]')).toContain('gap: 11px;');
    // The 8 px under the row are a margin (outside the scroll), the 10 px above it room for the badge that hangs over the buttons.
    expect(rule('.fy-dock-answers')).toContain('margin: 0 0 8px;');
    expect(rule('.fy-dock-answers')).toContain('padding: 10px var(--ask-dock-gutter) 0;');
    // All alike and strong: the accent with its own text colour, 15 px, 12 px corners, no textured edge.
    const button = rule('.kt-btn.fy-dock-answer');
    expect(button).toContain('background: var(--accent);');
    expect(button).toContain('color: var(--accent-fg);');
    expect(button).toContain('font-size: 15px;');
    expect(button).toContain('border-radius: 12px;');
    expect(css).toContain('.kt-btn.fy-dock-answer::before,\n.kt-btn.fy-dock-answer::after {\n  content: none;');
    expect(rule('.fy-dock-answer__badge')).toContain('background: var(--surface);');
    // Plain in Paint too: a heavier selector than Paint's filled-button rule; disabled stays grey; the focus ring's band is left alone.
    // The formatter wraps long selectors: compare with the white space folded.
    const flat = css.replace(/\s+/gu, ' ').replace(/\( /gu, '(').replace(/ \)/gu, ')');
    expect(flat).toContain(
      ".fy-dock-answers .kt-btn.fy-dock-answer[data-answer]:not(:disabled):not([aria-disabled='true']):not([aria-busy='true']) { background-image: none; border-radius: 12px;",
    );
    expect(flat).toContain(':not(:focus-visible):not(:active) { box-shadow: none;');
    expect(rule('.kt-btn.fy-dock-answer')).toContain('min-height: 44px;');
    expect(rule('.kt-btn.fy-dock-answer')).toContain('white-space: normal;');
    // No answer is held to one line or cut: the old 36 px, one-line, 20rem-wide button is gone.
    expect(css).not.toContain('max-width: 20rem');
    expect(rule('.kt-btn.fy-dock-answer')).not.toContain('nowrap');
    // The answer that carries the badge has 4 px more at its top, so "My pick" never touches a two-line label.
    expect(css).toContain('.kt-btn.fy-dock-answer:has(.fy-dock-answer__badge) {\n  padding-top: 11px;');
  });
});
