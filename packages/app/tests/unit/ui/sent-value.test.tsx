import { afterEach, describe, expect, it, jest } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { SENT_VALUE_LATE_MS, SentValue } from '../../../src/ui/sent-value.tsx';
import { interact, mount } from '../../support/dom.ts';

afterEach(() => jest.useRealTimers());

const words = (container: HTMLElement): string =>
  container.querySelector('[role="status"][data-sent-value-words]')?.textContent ?? '';

describe('SentValue', () => {
  it('stands filled and ticked where the field was, and says it was taken, at once', async () => {
    const view = await mount(<SentValue label="Paste it here" words="Got it." late="Still waiting." />);
    expect(view.container.textContent).toContain('Paste it here');
    expect(words(view.container)).toBe('Got it.');
    const row = view.container.querySelector('[data-sent-value-row]');
    expect(row?.textContent).toBe('•'.repeat(12));
    expect(row?.getAttribute('aria-hidden')).toBe('true');
    expect(row?.querySelectorAll('svg')).toHaveLength(2);
    expect(view.container.querySelector('input')).toBeNull();
    await view.unmount();
  });

  it('brings itself into sight once, and goes without a fault where the browser answers with a promise', async () => {
    // As Chrome does it today. An effect that gave that answer back took the whole page down as the row went.
    const moved: string[] = [];
    const putBack = rememberOwn(Element.prototype, 'scrollIntoView');
    const answering = function (this: Element, how?: boolean | ScrollIntoViewOptions): Promise<void> {
      moved.push(`${this.getAttribute('data-sent-value')} ${typeof how === 'object' ? String(how.block) : ''}`);
      return Promise.resolve();
    };
    Element.prototype.scrollIntoView = answering as unknown as Element['scrollIntoView'];
    const view = await mount(<SentValue words="Got it." late="Still waiting." />);
    await view.render(<SentValue words="Got it, still." late="Still waiting." />);
    await view.render(<p>Signed in.</p>);
    putBack();
    expect(moved).toEqual(['sent nearest']);
    expect(view.container.textContent).toBe('Signed in.');
    await view.unmount();
  });

  it('needs no label where the page around it says what was sent', async () => {
    const view = await mount(<SentValue words="Got it." late="Still waiting." />);
    expect(view.container.textContent).toBe(`${'•'.repeat(12)}Got it.`);
    await view.unmount();
  });

  it('says what it still waits for once the answer is late, and not before', async () => {
    jest.useFakeTimers();
    const view = await mount(<SentValue words="Got it." late="Still waiting." />);
    await interact(() => jest.advanceTimersByTime(SENT_VALUE_LATE_MS - 1));
    expect(words(view.container)).toBe('Got it.');
    await interact(() => jest.advanceTimersByTime(1));
    expect(words(view.container)).toBe('Still waiting.');
    await view.unmount();
  });
});
