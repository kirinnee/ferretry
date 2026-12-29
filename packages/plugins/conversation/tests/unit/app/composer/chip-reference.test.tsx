import { afterEach, expect, it } from 'bun:test';
import { parseReferenceToken } from '@ferretry/app';
import { ensureDom, mount, type Mounted, must } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { ChipReference, endOfReference } from '../../../../app/composer/chip-reference.tsx';

/** THE END OF A REFERENCE STAYS IN SIGHT: the lines a quote is from are its last signs, and a narrow chip took just those. */
const endOf = (raw: string): string => endOfReference(must(parseReferenceToken(raw), raw), raw);

let view: Mounted | null = null;
const put: (() => void)[] = [];
afterEach(async () => {
  await view?.unmount();
  view = null;
  for (const back of put.splice(0)) back();
});

it('knows the file name and the lines, and nothing of a reference without them', () => {
  expect(endOf('%pull:octo/demo#7:src/part12/tide-12.ts:13-14')).toBe('tide-12.ts:13-14');
  expect(endOf('@src/deep/a.ts:12')).toBe('a.ts:12');
  expect(endOf('%pull:octo/demo#7')).toBe('');
  expect(endOf('^A12')).toBe('');
  // A very long name keeps its own end.
  expect(endOf(`@src/${'long'.repeat(20)}.ts:7`)).toHaveLength(26);
});

/** Both widths on `HTMLElement`: the test DOM keeps `clientWidth` there, so a stand-in on `Element` is never read. */
const drawn = async (raw: string, whole: number, room: number) => {
  ensureDom();
  put.push(rememberOwn(HTMLElement.prototype, 'scrollWidth'), rememberOwn(HTMLElement.prototype, 'clientWidth'));
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => whole });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => room });
  view = await mount(<ChipReference raw={raw} reference={must(parseReferenceToken(raw), raw)} surface={{}} />);
  return view.container;
};

it('lays the end over a reference that does not fit, for the eye alone', async () => {
  const chip = await drawn('%pull:octo/demo#7:src/part12/tide-12.ts:13-14', 400, 200);
  const end = must(chip.querySelector('[data-chip-end]'), 'the end');
  expect(end.textContent).toBe('…tide-12.ts:13-14');
  expect(end.getAttribute('aria-hidden')).toBe('true');
  expect(chip.textContent).toStartWith('%pull:octo/demo#7:src/part12/tide-12.ts:13-14');
});

it('adds nothing where it fits, or where there is no file in it', async () => {
  expect((await drawn('@src/a.ts:12', 200, 200)).querySelector('[data-chip-end]')).toBeNull();
  await view?.unmount();
  expect((await drawn('^A12', 400, 200)).querySelector('[data-chip-end]')).toBeNull();
});
