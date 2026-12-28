import { runAsync, render } from '@ferretry/app/testing';
import { describe, expect, test } from 'bun:test';
import type { ComponentProps } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { NotStartedNotice } from '../../../../app/chat/not-started-notice.tsx';

/** What the page of a ferret that could not start says. Made-up words only. */
const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : textOf(child))).join('');

const asked: unknown[] = [];
const answering = (answer: () => Promise<unknown>) => ({
  call: async (route: string, init: unknown) => {
    asked.push([route, init]);
    return await answer();
  },
});

const drawn = async (
  answer: () => Promise<unknown>,
  props: Partial<ComponentProps<typeof NotStartedNotice>> = {},
): Promise<string> => {
  const notice = render(
    <NotStartedNotice canResume client={answering(answer) as never} ferret="f1" why="the shed is locked" {...props} />,
  );
  await runAsync(async () => undefined);
  const said = textOf(notice.root);
  await runAsync(async () => notice.unmount());
  return said;
};
const KEPT = async () => ({ messageKept: true });

describe('NotStartedNotice', () => {
  test('says that it did not start, why, and that Resume sends the message that is kept', async () => {
    asked.length = 0;
    expect(await drawn(KEPT)).toBe('It did not start.The shed is locked.Your message is kept: Resume sends it.');
    expect(asked).toEqual([['GET /v1/ferrets/:ferretId/start-wait', { params: { ferretId: 'f1' } }]]);
    expect(await drawn(KEPT, { helper: true })).toContain('Its first message is kept: Resume sends it.');
  });

  test('says that the files are gone when only the words are kept', async () => {
    expect(await drawn(async () => ({ messageKept: true, filesLost: true }))).toBe(
      'It did not start.The shed is locked.Your message is kept, but its files could not be: Resume sends it without them.',
    );
  });

  test('promises nothing it was not told: no message, an older machine, a refusal, a reader who may not press Resume', async () => {
    const plain = 'It did not start.The shed is locked.';
    for (const answer of [
      async () => ({}),
      async () => ({ note: 'waits' }),
      async () => 'odd',
      async () => {
        throw new Error('404');
      },
    ])
      expect(await drawn(answer)).toBe(plain);
    expect(await drawn(KEPT, { canResume: false })).toBe(plain);
  });

  test('a sentence of the machine reads as one: a big first letter and a stop, a path left as it is, none at all is none', async () => {
    const none = async () => ({});
    expect(await drawn(none, { why: "the ferret's pane ended…" })).toBe("It did not start.The ferret's pane ended…");
    expect(await drawn(none, { why: '/work/a/settings.json is odd.' })).toBe(
      'It did not start./work/a/settings.json is odd.',
    );
    expect(await drawn(none, { why: undefined })).toBe('It did not start.');
  });

  test('an answer that comes after the page went away changes nothing', async () => {
    let tell: (answer: unknown) => void = () => undefined;
    const late = new Promise<unknown>(resolve => (tell = resolve));
    const notice = render(<NotStartedNotice canResume client={answering(() => late) as never} ferret="f1" />);
    await runAsync(async () => notice.unmount());
    await runAsync(async () => tell({ messageKept: true }));
    expect(notice.toJSON()).toBeNull();
  });
});
