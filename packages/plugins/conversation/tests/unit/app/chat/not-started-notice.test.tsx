import { render } from '@ferretry/app/testing';
import { expect, test } from 'bun:test';
import type { ReactTestInstance } from 'react-test-renderer';
import { NotStartedNotice } from '../../../../app/chat/not-started-notice.tsx';

/** What the page of a ferret that could not start says of why. Made-up words only. */
const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : textOf(child))).join('');
const said = (why?: string): string => textOf(render(<NotStartedNotice why={why} />).root);

test('a sentence of the machine reads as one: a big first letter and a stop, a path left as it is, none at all is none', () => {
  expect(said('the shed is locked')).toBe('It did not start.The shed is locked.');
  expect(said("the ferret's pane ended…")).toBe("It did not start.The ferret's pane ended…");
  expect(said('/work/a/settings.json is odd.')).toBe('It did not start./work/a/settings.json is odd.');
  expect(said()).toBe('It did not start.');
});
