import { describe, expect, it } from 'bun:test';
import { useRef } from 'react';
import { findHeading, scrollToUpperThird, useHeadingLanding } from '../../../src/prose/heading-landing.ts';
import { interact, mount } from '../../support/dom.ts';

/**
 * A link to a heading of a Markdown file (`other.md#intro`) lands on it once the document is drawn, once per request, and a heading
 * the file does not have leaves it at the top and says nothing.
 */

const page = (...ids: string[]): HTMLDivElement => {
  const pane = document.createElement('div');
  for (const id of ids) {
    const heading = document.createElement('h2');
    heading.id = id;
    pane.appendChild(heading);
  }
  return pane;
};

describe('findHeading', () => {
  it('finds the heading with that id, by its exact slug first and by its case second, and nothing else', () => {
    const pane = page('dh-_r_0_-intro', 'dh-1a2b3c-Setup-Steps', 'plain-slug');
    expect(findHeading(pane, 'intro')?.id).toBe('dh-_r_0_-intro');
    expect(findHeading(pane, 'plain-slug')?.id).toBe('plain-slug');
    expect(findHeading(pane, 'setup-steps')?.id).toBe('dh-1a2b3c-Setup-Steps');
    expect(findHeading(pane, 'steps')).toBeNull();
    expect(findHeading(pane, 'missing')).toBeNull();
    const paragraph = document.createElement('p');
    paragraph.id = 'plain';
    pane.appendChild(paragraph);
    expect(findHeading(pane, 'plain')).toBeNull();
  });
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

describe('findHeading, by a heading’s words', () => {
  it('finds a heading whose id says nothing by its words, in any alphabet, and the nth of several alike', () => {
    const pane = page('a', 'b', 'c');
    const [first, second, third] = [...pane.children] as [HTMLElement, HTMLElement, HTMLElement];
    first.textContent = 'Why before sunrise?';
    second.textContent = 'Почему так';
    third.textContent = 'Why  before “sunrise”';
    expect(findHeading(pane, 'why-before-sunrise')).toBe(first);
    expect(findHeading(pane, 'Почему так')).toBe(second);
    expect(findHeading(pane, 'Why before sunrise', 1)).toBe(third);
    expect(findHeading(pane, 'Why before sunrise', 7)).toBe(first);
    expect(findHeading(pane, '???')).toBeNull();
  });

  it('finds the second “Why” of a text that is drawn in parts, each with slugs of its own', () => {
    const pane = page('dh-a-why', 'dh-b-why');
    for (const heading of pane.children) heading.textContent = 'Why';
    expect(findHeading(pane, 'why')).toBe(pane.children[0] as Element);
    expect(findHeading(pane, 'why-1')).toBe(pane.children[1] as Element);
    expect(findHeading(pane, 'why-2')).toBeNull();
    expect(findHeading(pane, '?-1')).toBeNull();
  });
});

describe('useHeadingLanding', () => {
  const rig = (waitMs = 60) => {
    const scrolled: string[] = [];
    const settledCount = { n: 0 };
    const settledWith: Array<{ id: string }> = [];
    let pane: HTMLDivElement | null = null;
    const Probe = ({ request, ready }: { request: { id: string } | undefined; ready: boolean }) => {
      const ref = useRef<HTMLDivElement>(null);
      useHeadingLanding({
        paneRef: ref,
        request,
        ready,
        onSettled: (settledRequest: { id: string }) => {
          settledWith.push(settledRequest);
          settledCount.n += 1;
        },
        scroll: (_pane, target) => void scrolled.push(target.id),
        waitMs,
      });
      return (
        <div
          ref={node => {
            ref.current = node;
            pane = node;
          }}
        />
      );
    };
    return { Probe, scrolled, settledCount, settledWith, pane: () => pane as HTMLDivElement };
  };

  it('scrolls to the heading when the document is already drawn, once for one request', async () => {
    const { Probe, scrolled, pane } = rig();
    const request = { id: 'intro' };
    const view = await mount(<Probe request={request} ready={false} />);
    pane().appendChild(page('dh-_r_0_-intro').firstElementChild as Element);
    await interact(() => view.render(<Probe request={request} ready />));
    await settle();
    expect(scrolled).toEqual(['dh-_r_0_-intro']);
    await interact(() => view.render(<Probe request={request} ready />));
    await settle();
    expect(scrolled).toEqual(['dh-_r_0_-intro']);
    // Asking again (a new request for the same heading) lands again.
    await interact(() => view.render(<Probe request={{ id: 'intro' }} ready />));
    await settle();
    expect(scrolled).toEqual(['dh-_r_0_-intro', 'dh-_r_0_-intro']);
    await view.unmount();
  });

  it('waits for a document that is still being drawn, and lands as soon as the heading appears', async () => {
    const { Probe, scrolled, pane } = rig();
    const view = await mount(<Probe request={{ id: 'later' }} ready />);
    await settle();
    expect(scrolled).toEqual([]);
    await interact(async () => pane().appendChild(page('dh-_r_0_-later').firstElementChild as Element));
    await settle();
    expect(scrolled).toEqual(['dh-_r_0_-later']);
    await view.unmount();
  });

  it('leaves a file whose heading never comes at its top, and stops looking', async () => {
    const { Probe, scrolled, pane } = rig(0);
    const view = await mount(<Probe request={{ id: 'nope' }} ready />);
    // The wait is over at once (0 ms), so nothing here waits: the heading that comes after is not looked for.
    await settle();
    await interact(async () => pane().appendChild(page('dh-_r_0_-nope').firstElementChild as Element));
    await settle();
    expect(scrolled).toEqual([]);
    await view.unmount();
  });

  it('tells its tab the request is over once it has landed, so the tab forgets it', async () => {
    const { Probe, scrolled, settledCount, settledWith, pane } = rig();
    const request = { id: 'later' };
    const view = await mount(<Probe request={request} ready />);
    await settle();
    expect(settledCount.n).toBe(0);
    await interact(async () => pane().appendChild(page('dh-_r_0_-later').firstElementChild as Element));
    await settle();
    expect(scrolled).toEqual(['dh-_r_0_-later']);
    expect(settledCount.n).toBe(1);
    expect(settledWith).toEqual([request]);
    await view.unmount();
  });

  it('drops a request the reader overtakes, and a heading drawn after that does not pull the pane', async () => {
    const { Probe, scrolled, settledCount, pane } = rig();
    const view = await mount(<Probe request={{ id: 'later' }} ready />);
    await interact(async () => void pane().dispatchEvent(new Event('wheel')));
    expect(settledCount.n).toBe(1);
    await interact(async () => pane().appendChild(page('dh-_r_0_-later').firstElementChild as Element));
    await settle();
    expect(scrolled).toEqual([]);
    await view.unmount();
  });

  it('tells its tab when the wait runs out, too', async () => {
    const { Probe, settledCount } = rig(0);
    const view = await mount(<Probe request={{ id: 'nope' }} ready />);
    await settle();
    expect(settledCount.n).toBe(1);
    await view.unmount();
  });

  it('does nothing while the text is not drawn as Markdown', async () => {
    const { Probe, scrolled, pane } = rig();
    const view = await mount(<Probe request={{ id: 'intro' }} ready={false} />);
    pane().appendChild(page('dh-_r_0_-intro').firstElementChild as Element);
    await settle();
    expect(scrolled).toEqual([]);
    await view.unmount();
  });
});

describe('scrollToUpperThird', () => {
  it('parks the target at the pane’s upper third without going negative', () => {
    const pane = {
      clientHeight: 300,
      scrollTop: 40,
      getBoundingClientRect: () => ({ top: 100 }) as DOMRect,
    };
    scrollToUpperThird(pane, { getBoundingClientRect: () => ({ top: 500 }) as DOMRect });
    // 40 + 500 - 100 = 440, minus a third of 300.
    expect(pane.scrollTop).toBe(340);

    const atTop = { clientHeight: 300, scrollTop: 0, getBoundingClientRect: () => ({ top: 100 }) as DOMRect };
    scrollToUpperThird(atTop, { getBoundingClientRect: () => ({ top: 120 }) as DOMRect });
    expect(atTop.scrollTop).toBe(0);
  });
});
