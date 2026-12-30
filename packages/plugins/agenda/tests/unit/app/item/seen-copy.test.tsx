/**
 * THE PLAN'S APPROVE STANDS ONLY AFTER SIGHT (the item's own copy): the yes waits until the copy stands whole AND its first line and its end each stood in
 * sight; until then the held Approve says "See the request" and leads to the first line. Another text begins anew. Made-up words only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { STOOD_STILL, forgetStoodPress } from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
} from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { DockAnswers } from '../../../../app/features/agenda/dock-answers.tsx';
import { SeenCopy } from '../../../../app/features/agenda/item/seen-copy.tsx';
import { TooSoonLine } from '../../../../app/features/requests/allowed-text.tsx';

ensureDom();

type Part = 'first' | 'end';
let clock: ManualClock;
let mounted: Mounted | undefined;
let sights: ((part: Part, inSight: boolean) => void)[] = [];
let scrolled: string[] = [];
const realObserver = globalThis.IntersectionObserver;
let putScrollBack: (() => void) | undefined;

const fakeObserver = class {
  #part: Part | undefined;
  #off = false;
  constructor(tell: (seen: readonly unknown[]) => void) {
    sights.push((part, inSight) => {
      if (this.#off || this.#part !== part) return;
      tell([
        {
          isIntersecting: inSight,
          intersectionRatio: inSight ? 1 : 0,
          intersectionRect: { height: inSight ? 20 : 0 },
          rootBounds: { height: 800 },
        },
      ]);
    });
  }
  observe(element: Element): void {
    this.#part = element.hasAttribute('data-plan-copy-first')
      ? 'first'
      : element.hasAttribute('data-plan-copy-end')
        ? 'end'
        : undefined;
  }
  disconnect(): void {
    this.#off = true;
  }
};
const sees = (part: Part, inSight = true): void => {
  for (const tell of sights) tell(part, inSight);
};
const wait = (ms: number): Promise<void> =>
  interact(async () => {
    for (let spent = 0; spent < ms; spent += 1) {
      clock.advance(1);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  });

beforeEach(() => {
  clock = installManualClock();
  sights = [];
  scrolled = [];
  STOOD_STILL.ms = 500;
  forgetStoodPress();
  globalThis.IntersectionObserver = fakeObserver as unknown as typeof IntersectionObserver;
  putScrollBack = rememberOwn(Element.prototype, 'scrollIntoView');
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
    scrolled.push(this.hasAttribute('data-plan-copy-first') ? 'first' : 'end');
  };
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  globalThis.IntersectionObserver = realObserver;
  putScrollBack?.();
  putScrollBack = undefined;
  clock.restore();
});

const TEXT = 'The first line of the plan.\n\nA middle part.\n\nThe last line of the plan.';
/** What the page was told: whether the yes may stand, and whether a way to the text came with it. */
let told: { stands: boolean; look: (() => void) | undefined }[] = [];
const copy = (version: string, text = TEXT): ReactElement => (
  <SeenCopy
    onCopy={(stands, look) => told.push({ stands, look })}
    onWhole={() => undefined}
    version={version}
    written={text}
  >
    <p>{text}</p>
  </SeenCopy>
);
const last = () => told.at(-1);
const open = async (node: ReactElement): Promise<Mounted> => {
  told = [];
  mounted = await mount(node);
  return mounted;
};

describe('the plan’s own copy: Approve waits for the first line and the end of this very text', () => {
  it('nothing seen: the yes does not stand and a way to the first line is given', async () => {
    await open(copy('v1'));
    await wait(1_500);
    expect(last()?.stands).toBe(false);
    expect(last()?.look).toBeDefined();
  });

  it('only the first line in sight is not enough', async () => {
    await open(copy('v1'));
    await interact(() => sees('first'));
    await wait(1_500);
    expect(last()?.stands).toBe(false);
  });

  it('only the end in sight is not enough either', async () => {
    await open(copy('v1'));
    await interact(() => sees('end'));
    await wait(1_500);
    expect(last()?.stands).toBe(false);
  });

  it('the first line and then the end, each stood in sight, let the yes stand', async () => {
    await open(copy('v1'));
    await interact(() => sees('first'));
    await wait(700);
    await interact(() => sees('first', false));
    await interact(() => sees('end'));
    await wait(700);
    expect(last()?.stands).toBe(true);
  });

  it('a blink in sight is not a sight', async () => {
    await open(copy('v1'));
    await interact(() => sees('first'));
    await wait(150);
    await interact(() => sees('first', false));
    await interact(() => sees('end'));
    await wait(150);
    await interact(() => sees('end', false));
    await wait(1_500);
    expect(last()?.stands).toBe(false);
  });

  it('the way leads to the first line', async () => {
    await open(copy('v1'));
    await wait(100);
    await interact(() => must(last()?.look, 'look')());
    expect(scrolled).toEqual(['first']);
  });

  it('another version begins anew, the same one drawn again does not', async () => {
    const view = await open(copy('v1'));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(900);
    expect(last()?.stands).toBe(true);
    await view.render(copy('v1'));
    expect(last()?.stands).toBe(true);
    await view.render(copy('v2', `${TEXT}\n\nA new last line.`));
    await wait(100);
    expect(last()?.stands).toBe(false);
  });
});

describe('the held Approve in the dock says See the request and answers nothing', () => {
  it('leads to the text on a press, and the answer is not sent', async () => {
    const calls: string[] = [];
    await open(
      <DockAnswers
        choices={[
          {
            key: 'approve',
            label: 'Approve',
            held: true,
            look: () => calls.push('look'),
            onPress: () => calls.push('approve'),
          },
          { key: 'no', label: 'No', tone: 'calm', onPress: () => calls.push('no') },
        ]}
        disabled={false}
        pressed={null}
      />,
    );
    const button = must(document.querySelector<HTMLButtonElement>('[data-answer="approve"]'), 'Approve');
    expect(button.textContent).toContain('See the request');
    expect(button.disabled).toBe(false);
    await interact(() => button.click());
    expect(calls).toEqual(['look']);
  });
});

describe('the plan’s Approve rests after "See the request", as every yes does', () => {
  it('presses every 300, 500 and 900 ms after the look count none; one after a second of rest counts', async () => {
    const calls: string[] = [];
    const choices = (held: boolean) => [
      held
        ? {
            key: 'approve',
            label: 'Approve',
            held: true,
            look: () => calls.push('look'),
            onPress: () => calls.push('approve'),
          }
        : { key: 'approve', label: 'Approve', allows: true, onPress: () => calls.push('approve') },
      { key: 'no', label: 'No', tone: 'calm' as const, onPress: () => calls.push('no') },
    ];
    const dock = (held: boolean): ReactElement => (
      <DockAnswers choices={choices(held)} disabled={false} pressed={null} still="A1:4:held-or-yes" />
    );
    const view = await open(dock(true));
    const approve = (): HTMLButtonElement =>
      must(document.querySelector<HTMLButtonElement>('[data-answer="approve"]'), 'Approve');
    await wait(100);
    await interact(() => approve().click());
    expect(calls).toEqual(['look']);
    // Both marks counted half a second later: the very same place now holds the yes.
    await wait(500);
    await view.render(dock(false));
    for (const every of [300, 500, 900]) {
      await wait(every);
      await interact(() => approve().click());
    }
    expect(calls).toEqual(['look']);
    await wait(1_100);
    await interact(() => approve().click());
    expect(calls).toEqual(['look', 'approve']);
  });
});

describe('what was seen stays seen for that version when the page is left', () => {
  it('tells the page it was seen, and a page that comes back as known stands at once, with no way to give', async () => {
    let seenTold = 0;
    const view = await open(
      <SeenCopy
        onCopy={(stands, look) => told.push({ stands, look })}
        onSeen={() => {
          seenTold += 1;
        }}
        onWhole={() => undefined}
        version="v1"
        written={TEXT}
      >
        <p>{TEXT}</p>
      </SeenCopy>,
    );
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(900);
    expect(seenTold).toBeGreaterThan(0);
    await view.render(
      <SeenCopy
        known
        onCopy={(stands, look) => told.push({ stands, look })}
        onWhole={() => undefined}
        version="v1"
        written={TEXT}
      >
        <p>{TEXT}</p>
      </SeenCopy>,
    );
    expect(last()?.stands).toBe(true);
    expect(last()?.look).toBeUndefined();
    await view.unmount();
    mounted = undefined;
    expect(last()?.stands).toBe(true);
  });
});

describe('a plan’s press that came too soon says so, and says it for a while', () => {
  it('stays empty until a press came too soon, then says the words, then goes', async () => {
    const view = await open(<TooSoonLine soon={0} />);
    const line = (): string => document.querySelector('[data-plan-too-soon]')?.textContent ?? 'none';
    expect(line()).toBe('');
    await view.render(<TooSoonLine soon={1} />);
    expect(line()).toBe('Too soon, not sent. Press again.');
    await wait(4_100);
    expect(line()).toBe('');
    await view.render(<TooSoonLine soon={2} />);
    expect(line()).toBe('Too soon, not sent. Press again.');
  });
});
