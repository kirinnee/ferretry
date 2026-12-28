/** What a visit of a page left is there again on Back, and nowhere else. */
import { afterEach, expect, test } from 'bun:test';
import { leaveFor, leftBy, useVisitState } from '../../../src/shell/visit-memory.ts';
import { RouterProvider } from '../../../src/testing/router.tsx';
import { interact, type Mounted, mount, registerDom } from '../../support/dom.ts';

registerDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  window.history.replaceState(null, '');
});

function Ticks({ name = 'ticks' }: { readonly name?: string }) {
  const [on, setOn] = useVisitState(name, () => false);
  return (
    <button onClick={() => setOn(held => !held)} type="button">
      {on ? 'on' : 'off'}
    </button>
  );
}
const draw = async (name?: string): Promise<HTMLButtonElement> => {
  await view?.unmount();
  view = await mount(
    <RouterProvider>
      <Ticks {...(name === undefined ? {} : { name })} />
    </RouterProvider>,
  );
  return view.container.querySelector('button') as HTMLButtonElement;
};

test('a page drawn anew on the same visit stands as it was left; a new visit, another name and a reload start as ever', async () => {
  const first = await draw();
  await interact(() => first.click());
  const visit = window.history.state;
  expect((await draw()).textContent).toBe('on');
  expect((await draw('other')).textContent).toBe('off');
  window.history.pushState(null, '', window.location.href);
  expect((await draw()).textContent).toBe('off');
  window.history.pushState(visit, '', window.location.href);
  const back = await draw();
  expect(back.textContent).toBe('on');
  await interact(() => back.click());
  expect((await draw()).textContent).toBe('off');
});

test('without a router it is a plain state', async () => {
  view = await mount(<Ticks />);
  const button = view.container.querySelector('button') as HTMLButtonElement;
  await interact(() => button.click());
  expect(button.textContent).toBe('on');
  await view.unmount();
  view = await mount(<Ticks />);
  expect(view.container.querySelector('button')?.textContent).toBe('off');
});

test('keeps the newest two hundred things, and nothing that was forgotten', () => {
  for (let n = 0; n < 201; n += 1) leaveFor(`visit-${n}`, 'tab', n);
  expect(leftBy('visit-0', 'tab')).toBeUndefined();
  expect(leftBy('visit-200', 'tab')).toBe(200);
  leaveFor('visit-200', 'tab', undefined);
  expect(leftBy('visit-200', 'tab')).toBeUndefined();
});
