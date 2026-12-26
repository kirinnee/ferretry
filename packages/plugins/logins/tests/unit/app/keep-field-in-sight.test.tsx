import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { useRef } from 'react';
import { useKeepFieldInSight } from '../../../app/lib/keep-field-in-sight.ts';
import { interact, mount, type Mounted, must } from '../support/dom.ts';

let putScrollBack: () => void = () => {};
beforeEach(() => {
  putScrollBack = rememberOwn(Element.prototype, 'scrollIntoView');
});
afterEach(() => {
  putScrollBack();
});

const watch = (): string[] => {
  const moved: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element, how?: boolean | ScrollIntoViewOptions) {
    moved.push(`${this.id} ${typeof how === 'object' ? String(how.block) : ''}`);
  };
  return moved;
};
const frame = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setTimeout(resolve, 40)));
};

function Box() {
  const box = useRef<HTMLDivElement>(null);
  useKeepFieldInSight(box);
  return (
    <>
      <input id="message" />
      <div ref={box}>
        <form>
          <input id="code" />
          <button id="finish" type="submit">
            Finish
          </button>
        </form>
        <input id="alone" />
        <button id="other" type="button">
          Other
        </button>
      </div>
    </>
  );
}
const focus = async (view: Mounted, id: string): Promise<void> => {
  await interact(() => (must(view.container.ownerDocument.getElementById(id), id) as HTMLElement).focus());
  await frame();
};

describe('the paste field of a card that scrolls in itself', () => {
  it('is brought into sight with its button, on focus and again when the keyboard makes the card short', async () => {
    const view = await mount(<Box />);
    document.body.append(view.container);
    const moved = watch();
    await focus(view, 'code');
    expect(moved).toEqual(['finish nearest', 'code nearest']);
    moved.length = 0;
    await interact(() => globalThis.dispatchEvent(new Event('resize')));
    await frame();
    expect(moved).toEqual(['finish nearest', 'code nearest']);
    await view.unmount();
  });

  it('moves nothing for a field outside, for a button, or after the card is gone; a field with no form comes alone', async () => {
    const view = await mount(<Box />);
    document.body.append(view.container);
    const moved = watch();
    await focus(view, 'message');
    await focus(view, 'other');
    expect(moved).toEqual([]);
    await focus(view, 'alone');
    expect(moved).toEqual(['alone nearest']);
    await view.unmount();
    moved.length = 0;
    await interact(() => globalThis.dispatchEvent(new Event('resize')));
    await frame();
    expect(moved).toEqual([]);
  });
});
