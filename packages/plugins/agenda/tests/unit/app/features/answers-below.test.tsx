/** happy-dom lays nothing out, so the sheet and its answers are given their places here; the picture walk shows them in Chrome. */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { AnswersBelow } from '../../../../app/features/agenda/answers-below.tsx';

let mounted: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const at = (node: Element, top: number, height: number): void => {
  (node as HTMLElement).getBoundingClientRect = () => new DOMRect(0, top, 300, height);
};
/** A sheet 600 tall with two answers in their box, and the page told that it was slid. */
const world = async () => {
  mounted = await mount(
    <article className="fy-ask-sheet">
      <AnswersBelow />
      <div className="fy-ask-parts">
        <section data-ask-answer="">
          <button className="fy-ask-choice" type="button">
            The school hall
          </button>
          <button className="fy-ask-choice" type="button">
            A week later
          </button>
        </section>
      </div>
    </article>,
  );
  const root = mounted.container;
  const sheet = root.querySelector('.fy-ask-sheet') as HTMLElement;
  const answers = [...root.querySelectorAll('.fy-ask-choice')] as HTMLElement[];
  at(sheet, 0, 600);
  const put = async (...tops: number[]): Promise<void> => {
    for (const [index, top] of tops.entries()) at(answers[index] as HTMLElement, top, 80);
    await interact(() => void sheet.dispatchEvent(new Event('scroll')));
  };
  const moved: Element[] = [];
  for (const node of [root.querySelector('[data-ask-answer]') as HTMLElement, ...answers])
    node.scrollIntoView = () => void moved.push(node);
  return { root, answers, put, moved, line: () => root.querySelector<HTMLElement>('[data-ask-below]') };
};

describe('the jump to the answers', () => {
  it('stands while they are below the screen, counts them, and is gone once they are seen', async () => {
    const w = await world();
    expect(w.line()).toBeNull();
    await w.put(900, 990);
    expect(w.line()?.textContent).toBe('2 answers below');
    // A sliver of the first is not seen yet; half of it is.
    await w.put(580, 670);
    expect(w.line()?.textContent).toBe('2 answers below');
    await w.put(500, 590);
    expect(w.line()?.textContent).toBe('1 more below');
    await w.put(400, 490);
    expect(w.line()).toBeNull();
  });

  it('brings the whole question up, or only the rest, and leaves the keyboard at the answers but on none of them', async () => {
    const w = await world();
    const box = w.root.querySelector('[data-ask-answer]') as HTMLElement;
    await w.put(900, 990);
    await interact(() => w.line()?.click());
    expect(w.moved).toEqual([box]);
    expect(document.activeElement).toBe(box);
    await w.put(500, 590);
    await interact(() => w.line()?.click());
    expect(w.moved).toEqual([box, w.answers[1] as HTMLElement]);
    expect(document.activeElement).toBe(box);
  });
});
