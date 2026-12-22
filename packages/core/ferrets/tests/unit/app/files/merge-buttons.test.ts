import { describe, expect, it } from 'bun:test';
import { blockButton } from '../../../../app/features/files/merge-buttons.ts';
import '../support/dom.ts';

/** The phone merge's two buttons: Enter and Space press them, once; a mouse press runs them once; Tab reaches them. */

const press = (type: 'accept' | 'reject') => {
  const calls: Event[] = [];
  const button = blockButton(type, event => void calls.push(event)) as HTMLButtonElement;
  document.body.append(button);
  return { button, calls };
};
const key = (button: HTMLElement, name: string, type = 'keydown', init: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...init });
  button.dispatchEvent(event);
  return event;
};

describe.each([
  ['Keep mine', 'accept'],
  ['Use theirs', 'reject'],
] as const)('the merge button "%s"', (words, type) => {
  it('says so and is in the Tab order', () => {
    const { button } = press(type);
    expect(button.textContent).toBe(words);
    expect(button.tabIndex).toBe(0);
    expect(button.disabled).toBe(false);
  });

  it('runs once on Enter, and stops the browser clicking as well', () => {
    const { button, calls } = press(type);
    const event = key(button, 'Enter');
    expect(calls).toHaveLength(1);
    expect(event.defaultPrevented).toBe(true);
    key(button, 'Enter', 'keyup');
    expect(calls).toHaveLength(1);
  });

  it('runs once on Space', () => {
    const { button, calls } = press(type);
    key(button, ' ');
    key(button, ' ', 'keyup');
    expect(calls).toHaveLength(1);
  });

  it('does not run again while the key is held', () => {
    const { button, calls } = press(type);
    key(button, 'Enter');
    key(button, 'Enter', 'keydown', { repeat: true });
    expect(calls).toHaveLength(1);
  });

  it('ignores every other key', () => {
    const { button, calls } = press(type);
    key(button, 'a');
    key(button, 'Tab');
    expect(calls).toHaveLength(0);
  });

  it('runs once for a mouse press, the click after it included', () => {
    const { button, calls } = press(type);
    button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(calls).toHaveLength(1);
  });

  it('runs once for an assistive technology’s own click, and once when a key press is followed by its click', () => {
    const own = press(type);
    own.button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    expect(own.calls).toHaveLength(1);
    const keyed = press(type);
    key(keyed.button, 'Enter');
    keyed.button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    expect(keyed.calls).toHaveLength(1);
  });
});

/** A pressed block takes its buttons with it: the focus must not fall to the page. */
describe('where the focus goes after a press', () => {
  const editorOf = (blocks: number) => {
    const editor = document.createElement('div');
    editor.className = 'cm-editor';
    const content = document.createElement('div');
    content.className = 'cm-content';
    content.tabIndex = 0;
    editor.append(content);
    const groups: HTMLElement[] = [];
    for (let index = 0; index < blocks; index += 1) {
      const group = document.createElement('div');
      group.className = 'cm-chunkButtons';
      // What the library does on a press: the block, and its buttons, are gone.
      const remove = (event: Event): void => {
        event.preventDefault();
        group.remove();
      };
      group.append(blockButton('accept', remove), blockButton('reject', remove));
      groups.push(group);
      editor.append(group);
    }
    document.body.append(editor);
    return { editor, content, groups };
  };
  const buttonOf = (group: HTMLElement, name: string) =>
    group.querySelector<HTMLElement>(`button[name="${name}"]`) as HTMLElement;

  it.each(['accept', 'reject'])('Enter on the first "%s" lands on the next block’s button of the same kind', name => {
    const { groups } = editorOf(3);
    const first = buttonOf(groups[0] as HTMLElement, name);
    first.focus();
    key(first, 'Enter');
    expect(document.activeElement).toBe(buttonOf(groups[1] as HTMLElement, name));
  });

  it('Space on the last block lands in the editor', () => {
    const { groups, content } = editorOf(2);
    (groups[0] as HTMLElement).remove();
    const last = buttonOf(groups[1] as HTMLElement, 'reject');
    last.focus();
    key(last, ' ');
    expect(document.activeElement).toBe(content);
  });

  it('a mouse or finger press moves on to the next button, but never raises the keyboard by focusing the editor', () => {
    const { groups, content } = editorOf(2);
    buttonOf(groups[0] as HTMLElement, 'accept').dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(buttonOf(groups[1] as HTMLElement, 'accept'));
    buttonOf(groups[1] as HTMLElement, 'accept').dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).not.toBe(content);
  });
});

describe('a key held down on the last block', () => {
  it('types nothing into the editor: its repeats are swallowed until the key comes up', () => {
    const editor = document.createElement('div');
    editor.className = 'cm-editor';
    const content = document.createElement('div');
    content.className = 'cm-content';
    content.tabIndex = 0;
    const group = document.createElement('div');
    group.className = 'cm-chunkButtons';
    const accept = blockButton('accept', event => {
      event.preventDefault();
      group.remove();
    });
    group.append(accept);
    editor.append(content, group);
    document.body.append(editor);
    accept.focus();
    accept.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(content);
    const repeat = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    content.dispatchEvent(repeat);
    expect(repeat.defaultPrevented).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    const typed = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    content.dispatchEvent(typed);
    expect(typed.defaultPrevented).toBe(false);
    editor.remove();
  });
});
