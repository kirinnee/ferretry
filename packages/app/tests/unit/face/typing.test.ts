import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { isTyping } from '../../../src/face/app/typing.ts';
import { registerDom } from '../../support/dom.ts';

/** "While he types, nothing moves": the chat is read for a caret in a box, or words in a box not yet sent. */

beforeAll(registerDom);
afterEach(() => {
  document.body.innerHTML = '';
});

const chat = (html: string): HTMLElement => {
  const box = document.createElement('div');
  box.innerHTML = html;
  document.body.appendChild(box);
  return box;
};

describe('isTyping', () => {
  test('an empty chat is not typing', () => {
    expect(isTyping(chat('<p>hello</p><textarea></textarea><button>Send</button>'))).toBe(false);
  });

  test('no chat at all is not typing', () => {
    expect(isTyping(null)).toBe(false);
  });

  test('the caret in the box counts, even with no word yet', () => {
    const box = chat('<textarea id="m"></textarea>');
    const area = box.querySelector<HTMLTextAreaElement>('#m');
    area?.focus();
    expect(isTyping(box, area)).toBe(true);
  });

  test('unsent words count after the caret has left', () => {
    const box = chat('<textarea id="m"></textarea><button>Send</button>');
    const area = box.querySelector<HTMLTextAreaElement>('#m');
    if (area !== null) area.value = 'half a thought';
    expect(isTyping(box, null)).toBe(true);
  });

  test('white space alone is not a word', () => {
    const box = chat('<textarea id="m"></textarea>');
    const area = box.querySelector<HTMLTextAreaElement>('#m');
    if (area !== null) area.value = '  \n ';
    expect(isTyping(box, null)).toBe(false);
  });

  test('a text input and a contenteditable count too', () => {
    expect(isTyping(chat('<input type="text" value="abc">'), null)).toBe(true);
    expect(isTyping(chat('<div contenteditable="true">words</div>'), null)).toBe(true);
  });

  test('a checkbox with focus is not typing', () => {
    const box = chat('<input type="checkbox" id="c">');
    expect(isTyping(box, box.querySelector('#c'))).toBe(false);
  });

  test('a box outside the chat is not its typing', () => {
    const outside = document.createElement('textarea');
    document.body.appendChild(outside);
    outside.value = 'elsewhere';
    expect(isTyping(chat('<p>x</p>'), outside)).toBe(false);
  });
});

describe('speaking, an attachment and a chosen answer count as typing', () => {
  const chatWith = (html: string): HTMLElement => {
    const box = document.createElement('div');
    box.innerHTML = html;
    document.body.appendChild(box);
    return box;
  };
  test('a dictation that records', () => {
    const box = chatWith('<button aria-pressed="true">Dictate</button>');
    expect(isTyping(box, null)).toBe(true);
    box.remove();
  });
  test('a voice mode that is not idle, and one that is', () => {
    const busy = chatWith('<span data-voice-phase="listening"></span>');
    expect(isTyping(busy, null)).toBe(true);
    busy.remove();
    const idle = chatWith('<span data-voice-phase="idle"></span><button aria-pressed="false">Dictate</button>');
    expect(isTyping(idle, null)).toBe(false);
    idle.remove();
  });
  test('an attachment or a chosen answer that says so', () => {
    const attached = chatWith('<div data-fy-busy=""></div>');
    expect(isTyping(attached, null)).toBe(true);
    attached.remove();
    const chosen = chatWith('<input type="checkbox" checked />');
    expect(isTyping(chosen, null)).toBe(true);
    chosen.remove();
  });
});
