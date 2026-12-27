import { describe, expect, it } from 'bun:test';
import {
  type OpenedWindow,
  SignInLine,
  type SignInLineProps,
  type WindowOpener,
} from '../../../src/ui/sign-in-line.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const OLD = 'https://claude.example.test/authorize?state=old';
const NEW = 'https://claude.example.test/authorize?state=new';

interface Trace {
  readonly opened: Array<string | undefined>;
  readonly went: string[];
  readonly closed: number[];
  readonly copied: string[];
  told: number;
  renewed: number;
}

/** A browser that can be told to refuse a window or the clipboard. */
function stage(options: { refuseWindow?: boolean; refuseCopy?: boolean; renewTo?: string | undefined } = {}) {
  const trace: Trace = { opened: [], went: [], closed: [], copied: [], told: 0, renewed: 0 };
  const open: WindowOpener = url => {
    trace.opened.push(url);
    if (options.refuseWindow === true) return null;
    if (url !== undefined) trace.went.push(url);
    const window: OpenedWindow = { go: next => trace.went.push(next), close: () => trace.closed.push(1) };
    return window;
  };
  const props: SignInLineProps = {
    tool: 'Claude',
    words: 'Open Claude and press Authorize.',
    url: OLD,
    opened: false,
    renew: async () => {
      trace.renewed += 1;
      return 'renewTo' in options ? options.renewTo : NEW;
    },
    onOpened: () => {
      trace.told += 1;
    },
    copy: async text => {
      if (options.refuseCopy === true) throw new Error('refused');
      trace.copied.push(text);
    },
    open,
  };
  return { trace, props };
}

const named = (container: HTMLElement, label: string): HTMLElement =>
  must(
    [...container.querySelectorAll<HTMLElement>('button, a[data-sign-in-open]')].find(button =>
      button.textContent?.includes(label),
    ),
    `the button ${label}`,
  );

describe('SignInLine', () => {
  it('draws Open as a real link (href, new tab, no opener) and Copy link as a button, the link in no visible text', async () => {
    const { props } = stage();
    const view = await mount(<SignInLine {...props} />);
    const open = named(view.container, 'Open Claude');
    expect(open.tagName).toBe('A');
    expect(open.getAttribute('href')).toBe(OLD);
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');
    expect(named(view.container, 'Copy link').tagName).toBe('BUTTON');
    expect(view.container.textContent).not.toContain('state=old');
    await view.unmount();
  });

  it('keeps both buttons busy while the link is being prepared', async () => {
    const { props } = stage();
    const view = await mount(<SignInLine {...props} url={undefined} />);
    for (const mark of ['data-sign-in-open', 'data-sign-in-copy-link'])
      expect(must(view.container.querySelector(`[${mark}]`), mark).getAttribute('aria-disabled')).toBe('true');
    await view.unmount();
  });

  it('a live link is opened by the page link itself: no window is taken by script, and the press only says so', async () => {
    const { props, trace } = stage();
    const view = await mount(<SignInLine {...props} />);
    await interact(() => named(view.container, 'Open Claude').click());
    expect(trace.opened).toEqual([]);
    expect(trace.told).toBe(1);
    expect(trace.renewed).toBe(0);
    await view.unmount();
  });

  it('a link that ran out AT the press is stopped: nothing opens the old one, a new one is made and opened', async () => {
    const { props, trace } = stage();
    let clock = 0;
    const view = await mount(<SignInLine {...props} expiresAt={100} now={() => clock} />);
    const open = named(view.container, 'Open Claude');
    expect(open.tagName).toBe('A');
    clock = 200;
    const press = new window.MouseEvent('click', { bubbles: true, cancelable: true });
    await interact(() => {
      open.dispatchEvent(press);
    });
    expect(press.defaultPrevented).toBe(true);
    expect(trace.opened).toEqual([undefined]);
    expect(trace.renewed).toBe(1);
    expect(trace.went).toEqual([NEW]);
    expect(trace.went).not.toContain(OLD);
    await view.unmount();
  });

  it('says Open again after it was opened', async () => {
    const { props } = stage();
    const view = await mount(<SignInLine {...props} opened />);
    expect(named(view.container, 'Open again')).toBeDefined();
    await view.unmount();
  });

  it('puts the words and both buttons in one line; Open is the filled button until it is pressed, then the plain one', async () => {
    const { props } = stage();
    const first = await mount(<SignInLine {...props} />);
    const buttons = must(first.container.querySelector('[data-sign-in-line-buttons]'), 'the buttons');
    expect(buttons.parentElement?.contains(first.container.querySelector('p'))).toBe(true);
    expect(named(first.container, 'Open Claude').getAttribute('data-variant')).toBe('primary');
    expect(named(first.container, 'Copy link').getAttribute('data-variant')).toBeNull();
    await first.unmount();
    const again = await mount(<SignInLine {...props} opened />);
    expect(named(again.container, 'Open again').getAttribute('data-variant')).toBeNull();
    await again.unmount();
  });

  it('copies the whole link, says Copied, and counts a copy as opened', async () => {
    const { props, trace } = stage();
    const view = await mount(<SignInLine {...props} />);
    await interact(() => named(view.container, 'Copy link').click());
    expect(trace.copied).toEqual([OLD]);
    expect(named(view.container, 'Copied')).toBeDefined();
    expect(trace.told).toBe(1);
    await view.unmount();
  });

  it('shows the link so it can be selected when the browser refuses to copy', async () => {
    const { props, trace } = stage({ refuseCopy: true });
    const view = await mount(<SignInLine {...props} />);
    await interact(() => named(view.container, 'Copy link').click());
    const shown = must(view.container.querySelector('[data-sign-in-link-shown]'), 'the shown link');
    expect(shown.textContent).toBe(OLD);
    expect(shown.className).toContain('select-all');
    expect(trace.told).toBe(0);
    await view.unmount();
  });

  it('never opens a link that ran out: a new one is made at the press and opened in the window taken then', async () => {
    const { props, trace } = stage();
    const view = await mount(<SignInLine {...props} expired />);
    await interact(() => named(view.container, 'Open Claude').click());
    expect(trace.renewed).toBe(1);
    expect(trace.opened).toEqual([undefined]);
    expect(trace.went).toEqual([NEW]);
    expect(trace.went).not.toContain(OLD);
    expect(trace.told).toBe(1);
    await view.unmount();
  });

  it('says "Your browser did not open it. Use Copy link." when the browser gives no window after the wait', async () => {
    const { props, trace } = stage({ refuseWindow: true });
    const view = await mount(<SignInLine {...props} expired />);
    await interact(() => named(view.container, 'Open Claude').click());
    expect(view.container.textContent).toContain('Your browser did not open it. Use Copy link.');
    expect(trace.told).toBe(0);
    await view.unmount();
  });

  it('gives the window back when a new link could not be made', async () => {
    const { props, trace } = stage({ renewTo: undefined });
    const view = await mount(<SignInLine {...props} expired />);
    await interact(() => named(view.container, 'Open Claude').click());
    expect(trace.closed.length).toBe(1);
    expect(trace.told).toBe(0);
    await view.unmount();
  });

  it('copies a new link, never the old one, when it ran out', async () => {
    const { props, trace } = stage();
    const view = await mount(<SignInLine {...props} expired />);
    await interact(() => named(view.container, 'Copy link').click());
    expect(trace.copied).toEqual([NEW]);
    expect(trace.renewed).toBe(1);
    await view.unmount();
  });

  it('reads the end from the injected clock when the daemon gave an instant, and from nothing else', async () => {
    let clock = 1_000;
    const { props, trace } = stage();
    const view = await mount(<SignInLine {...props} expiresAt={5_000} now={() => clock} />);
    await interact(() => named(view.container, 'Copy link').click());
    expect(trace.copied).toEqual([OLD]);
    clock = 5_000;
    await interact(() => named(view.container, 'Copied').click());
    expect(trace.copied).toEqual([OLD, NEW]);
    await view.unmount();
  });

  it('treats a sign-in with no instant as alive until the daemon says it ended', async () => {
    const { props, trace } = stage();
    const view = await mount(<SignInLine {...props} now={() => Number.MAX_SAFE_INTEGER} />);
    await interact(() => named(view.container, 'Open Claude').click());
    expect(trace.renewed).toBe(0);
    await view.unmount();
  });

  it('says in one line that a link that ran out after it was opened no longer fits its code', async () => {
    const { props } = stage();
    const view = await mount(<SignInLine {...props} opened expired />);
    expect(view.container.textContent).toContain('This link ran out. A code from it no longer fits');
    await view.unmount();
  });

  it('puts a refused start in the line with Try again', async () => {
    const { props } = stage();
    let again = 0;
    const view = await mount(
      <SignInLine {...props} url={undefined} refusal="This device may not sign in." onRetry={() => (again += 1)} />,
    );
    expect(view.container.textContent).toContain('This device may not sign in.');
    await interact(() => named(view.container, 'Try again').click());
    expect(again).toBe(1);
    await view.unmount();
  });
});
