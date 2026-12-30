import { describe, expect, it } from 'bun:test';
import { PASTE_END, PASTE_START, TypedBox } from '../../support/typed-box.ts';

const world = () => {
  const sent: string[] = [];
  let screen = '';
  const box = new TypedBox(
    text => (screen += text),
    () => (screen = ''),
    message => sent.push(message),
  );
  return { box, sent, screen: () => screen };
};
const paste = (text: string): string => `${PASTE_START}${text}${PASTE_END}`;

describe('the box of the stand-in claude', () => {
  it('should keep a pasted text of several lines whole and unsent, drawn as Claude draws it', () => {
    const { box, sent, screen } = world();
    box.type(paste('Note nine.\n\nNote ten.'));
    expect(sent).toEqual([]);
    expect(screen()).toBe('Note nine.\n  \n  Note ten.');
    expect(box.drawn()).toBe(screen());
  });

  it.each([
    ['Enter', '\n'],
    ['the send-now chord', '\u0018\u0013'],
  ])('should send all of it as one message with %s, and stand empty after', (_key, keys) => {
    const { box, sent, screen } = world();
    box.type(paste('Note nine.\r\rNote ten.'));
    box.type(keys);
    expect(sent).toEqual(['Note nine.\n\nNote ten.']);
    expect([box.held, screen()]).toEqual(['', '']);
  });

  it('should read a paste and its marks that come in pieces', () => {
    const { box, sent } = world();
    for (const letter of `${paste('one\ntwo')}\n`) box.type(letter);
    expect(sent).toEqual(['one\ntwo']);
  });

  it('should send two typed one after the other as two, and nothing for a key on an empty box', () => {
    const { box, sent } = world();
    box.type('one\n\ntwo\n\u0018\u0013');
    expect(sent).toEqual(['one', 'two']);
  });

  it('should empty the box with Ctrl+U, and hear what is typed after an Escape', () => {
    const { box, sent } = world();
    box.type('gone\u0015');
    expect(box.held).toBe('');
    box.type('\u001B');
    box.type('kept\n');
    expect(sent).toEqual(['kept']);
  });
});
