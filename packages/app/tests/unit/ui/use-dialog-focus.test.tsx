import { describe, expect, it } from 'bun:test';
import { useRef } from 'react';
import {
  escapeLayerCount,
  isTopEscapeLayer,
  pushEscapeLayer,
  useDialogFocus,
} from '../../../src/ui/hooks/use-dialog-focus.ts';
import { interact, mount, pressKey } from '../../support/dom.ts';

function Dialog({
  open,
  onClose,
  autoFocus = true,
  label = 'Dialog',
  keepMounted = false,
}: {
  open: boolean;
  onClose: () => void;
  autoFocus?: boolean;
  label?: string;
  keepMounted?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { onKeyDown } = useDialogFocus(open, ref, onClose, { autoFocus });
  if (!open && !keepMounted) return null;
  return (
    <div ref={ref} role="dialog" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown} hidden={!open}>
      <button type="button">first</button>
      <button type="button">second</button>
    </div>
  );
}

/**
 * A dialog shaped like the one that exposed the hole: a `<details>` fold and a
 * horizontally scrolling panel BEFORE the buttons in DOM order.
 *
 * That order is the point. The trap wraps from the last focusable element to the
 * first, so an element the selector misses is skipped in BOTH directions when it
 * precedes everything the selector finds — and the trap `preventDefault()`s the Tab
 * that would otherwise have reached it, inside a container claiming
 * `aria-modal="true"`. `fy-render`'s failure state is exactly this shape.
 */
function FoldDialog({ onClose = () => {} }: { onClose?: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { onKeyDown } = useDialogFocus(true, ref, onClose, { autoFocus: false });
  return (
    <div ref={ref} role="dialog" aria-label="Fold" tabIndex={-1} onKeyDown={onKeyDown}>
      <details>
        <summary>Why</summary>
        <p>the precise reason</p>
      </details>
      <button type="button">Source</button>
      <button type="button">Exit</button>
      {/* LAST on purpose. The trap only intervenes at the two ends of its list, so a
          candidate placed in the middle is never proved to be in the list at all: the
          native order would carry Tab past it either way. With the summary FIRST and
          the scrollport LAST, each wrap has to name the other one, and dropping either
          from the selector makes one of the two tests below fail. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: mirrors the shipped scrollport */}
      <section aria-label="Authored source" tabIndex={0}>
        <pre>a very long line</pre>
      </section>
    </div>
  );
}

/** A dialog that is NOT modal and leaves an Escape typed in its "side" alone, as the sheet over a chat's column does. */
function BesideDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { onKeyDown } = useDialogFocus(true, ref, onClose, { autoFocus: false, trap: false, escapeNotFrom: '.beside' });
  return (
    <div>
      <div ref={ref} role="dialog" aria-label="Beside" tabIndex={-1} onKeyDown={onKeyDown}>
        <button type="button">first</button>
        <button type="button">last</button>
      </div>
      <aside className="beside">
        <input aria-label="in the side panel" />
      </aside>
    </div>
  );
}

describe('a dialog beside a side panel (trap off, escapeNotFrom)', () => {
  it('Tab is not trapped: from the last control the browser decides, no wrap', async () => {
    const view = await mount(<BesideDialog onClose={() => {}} />);
    const last = view.container.querySelector<HTMLButtonElement>('button:last-of-type');
    last?.focus();
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    await interact(() => {
      last?.dispatchEvent(event);
    });
    expect(event.defaultPrevented, 'the trap would have wrapped to the first control').toBe(false);
    await view.unmount();
  });

  it('an Escape typed inside the side panel is its own; one anywhere else closes', async () => {
    let closed = 0;
    const view = await mount(
      <BesideDialog
        onClose={() => {
          closed += 1;
        }}
      />,
    );
    const inside = view.container.querySelector<HTMLInputElement>('.beside input');
    await interact(() => pressKey(inside ?? document.body, 'Escape'));
    expect(closed, 'left alone').toBe(0);
    await interact(() => pressKey(view.container.querySelector('button') ?? document.body, 'Escape'));
    expect(closed, 'the dialog closes').toBe(1);
    await view.unmount();
  });
});

describe('escape layers', () => {
  // The stack is module state, and a dialog another test file left mounted is still on it — the whole
  // suite in one process only happens to start this file at zero. So every count is relative to
  // whatever the stack held when the test began.
  it('gives the topmost layer ownership and releases idempotently', () => {
    const base = escapeLayerCount();
    const first = {};
    const second = {};
    const releaseFirst = pushEscapeLayer(first);
    const releaseSecond = pushEscapeLayer(second);

    expect(escapeLayerCount()).toBe(base + 2);
    expect(isTopEscapeLayer(second)).toBe(true);
    expect(isTopEscapeLayer(first)).toBe(false);

    releaseSecond();
    releaseSecond();
    expect(escapeLayerCount()).toBe(base + 1);
    expect(isTopEscapeLayer(first)).toBe(true);

    releaseFirst();
    expect(escapeLayerCount()).toBe(base);
    expect(isTopEscapeLayer(first)).toBe(false);
  });

  it('removes the most recent entry when a token somehow appears twice', () => {
    const base = escapeLayerCount();
    const token = {};
    const releaseFirst = pushEscapeLayer(token);
    const releaseSecond = pushEscapeLayer(token);

    releaseSecond();
    expect(escapeLayerCount()).toBe(base + 1);

    releaseFirst();
    expect(escapeLayerCount()).toBe(base);
  });

  it('ignores a release for a token that already left the stack', () => {
    const base = escapeLayerCount();
    const token = {};
    const release = pushEscapeLayer(token);
    const other = pushEscapeLayer({});
    release();
    release();

    expect(escapeLayerCount()).toBe(base + 1);
    other();
  });
});

describe('useDialogFocus', () => {
  it('closes on Escape only for the dialog opened last', async () => {
    const closed: string[] = [];
    const under = await mount(<Dialog open onClose={() => closed.push('under')} label="Under" />);
    const over = await mount(<Dialog open onClose={() => closed.push('over')} label="Over" />);

    const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await interact(() => document.dispatchEvent(escapeEvent));

    expect(closed).toEqual(['over']);
    expect(escapeEvent.defaultPrevented).toBe(true);

    await over.unmount();
    await interact(() => pressKey(document, 'Escape'));
    expect(closed).toEqual(['over', 'under']);

    await under.unmount();
  });

  it('wraps forward onto a <summary>, which the selector used to skip entirely', async () => {
    // Arrange — `<summary>` is focusable natively and carries no `tabindex`, so it
    // matched none of the selector's arms. The trap then wrapped straight past the fold
    // and `preventDefault()`ed the Tab that would have reached it — inside a container
    // claiming `aria-modal="true"`.
    const dialog = await mount(<FoldDialog />);
    const summary = dialog.container.querySelector('summary') as HTMLElement;
    const region = dialog.container.querySelector('section[aria-label]') as HTMLElement;
    region.focus();

    // Act — Tab from the LAST focusable element, which is where a forward wrap happens.
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab' });
    await interact(() => region.dispatchEvent(event));

    // Assert — it lands on the summary. Without `summary` in the selector the wrap
    // would land on the Source button instead, so this discriminates.
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(summary);

    await dialog.unmount();
  });

  it('wraps backward onto an explicitly focusable scrollport, so a long line is reachable', async () => {
    // Arrange — the other half of the same hole. A scrollport carries no attribute or
    // tag name the selector could match, so it needs an explicit `tabIndex={0}` from
    // its own component; Chromium focuses such scrollers natively, which is exactly
    // why a browser test kept looking correct while the trap skipped them.
    const dialog = await mount(<FoldDialog />);
    const summary = dialog.container.querySelector('summary') as HTMLElement;
    const region = dialog.container.querySelector('section[aria-label]') as HTMLElement;
    summary.focus();

    // Act — Shift+Tab from the FIRST focusable element, which is where a backward wrap
    // happens.
    const back = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab', shiftKey: true });
    await interact(() => summary.dispatchEvent(back));

    // Assert — it lands on the scrollport, because the scrollport is LAST. Were it
    // missing from the list the wrap would land on the Exit button, so this
    // discriminates rather than merely reading the fixture's own attribute back.
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(region);

    await dialog.unmount();
  });

  it('leaves focus alone when the caller opts out of autofocus', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    const dialog = await mount(<Dialog open onClose={() => {}} autoFocus={false} />);

    expect(document.activeElement).toBe(opener);

    await dialog.unmount();
    opener.remove();
  });

  it('restores focus to whatever opened it', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    const dialog = await mount(<Dialog open onClose={() => {}} />);
    expect(document.activeElement).not.toBe(opener);

    await dialog.render(<Dialog open={false} onClose={() => {}} />);

    expect(document.activeElement).toBe(opener);
    await dialog.unmount();
    opener.remove();
  });

  it('restores the opener when a dialog stays mounted but becomes hidden', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const dialog = await mount(<Dialog open keepMounted onClose={() => {}} />);
    await dialog.render(<Dialog open={false} keepMounted onClose={() => {}} />);
    expect(document.activeElement).toBe(opener);
    await dialog.unmount();
    opener.remove();
  });

  it('does not pull focus back from another surface that took it as this one closed', async () => {
    const opener = document.createElement('button');
    const other = document.createElement('input');
    document.body.append(opener, other);
    opener.focus();

    const dialog = await mount(<Dialog open onClose={() => {}} />);
    other.focus();

    await dialog.render(<Dialog open={false} onClose={() => {}} />);

    expect(document.activeElement).toBe(other);
    await dialog.unmount();
    opener.remove();
    other.remove();
  });

  it('does not restore focus to an opener that has left the document', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    const dialog = await mount(<Dialog open onClose={() => {}} />);
    opener.remove();

    await dialog.render(<Dialog open={false} onClose={() => {}} />);

    expect(document.activeElement).not.toBe(opener);
    await dialog.unmount();
  });

  it('hands the opener on when one dialog closes in the commit another opens, so the last one gives the focus back', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    const dialog = await mount(
      <>
        <Dialog open label="One" onClose={() => {}} />
        <Dialog open={false} label="Two" onClose={() => {}} />
      </>,
    );
    await dialog.render(
      <>
        <Dialog open={false} label="One" onClose={() => {}} />
        <Dialog open label="Two" onClose={() => {}} />
      </>,
    );
    expect(document.activeElement).toBe(document.querySelector('[aria-label="Two"]'));

    await dialog.render(
      <>
        <Dialog open={false} label="One" onClose={() => {}} />
        <Dialog open={false} label="Two" onClose={() => {}} />
      </>,
    );
    expect(document.activeElement).toBe(opener);
    await dialog.unmount();
    opener.remove();
  });

  it('wraps Tab from the last control back to the first, and Shift+Tab the other way', async () => {
    const dialog = await mount(<Dialog open onClose={() => {}} />);
    const panel = dialog.container.querySelector<HTMLElement>('[role="dialog"]');
    const buttons = [...dialog.container.querySelectorAll('button')];
    const first = buttons[0] as HTMLElement;
    const last = buttons[1] as HTMLElement;

    await interact(() => {
      last.focus();
      pressKey(last, 'Tab');
    });
    expect(document.activeElement).toBe(first);

    await interact(() => {
      first.focus();
      pressKey(first, 'Tab', { shiftKey: true });
    });
    expect(document.activeElement).toBe(last);

    // From the container itself, Shift+Tab still lands on the last control.
    await interact(() => {
      panel?.focus();
      pressKey(panel as HTMLElement, 'Tab', { shiftKey: true });
    });
    expect(document.activeElement).toBe(last);

    await dialog.unmount();
  });

  it('leaves a Tab in the middle of the dialog to the browser', async () => {
    const dialog = await mount(<Dialog open onClose={() => {}} />);
    const first = dialog.container.querySelector('button') as HTMLElement;

    await interact(() => {
      first.focus();
      pressKey(first, 'Tab');
    });

    expect(document.activeElement).toBe(first);
    await dialog.unmount();
  });
});
