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

describe('speaking, an attachment and a chosen answer count as typing, a pressed toggle does not', () => {
  const chatWith = (html: string): HTMLElement => {
    const box = document.createElement('div');
    box.innerHTML = html;
    document.body.appendChild(box);
    return box;
  };
  test('a voice mode that is not idle, and one that is', () => {
    const busy = chatWith('<div data-voice-mode-controls=""><span data-voice-phase="listening"></span></div>');
    expect(isTyping(busy, null)).toBe(true);
    busy.remove();
    const idle = chatWith('<div data-voice-mode-controls=""><span data-voice-phase="idle"></span></div>');
    expect(isTyping(idle, null)).toBe(false);
    idle.remove();
  });
  test('a dictation that records or an attachment says so with data-fy-busy', () => {
    const busy = chatWith('<form class="fy-composer"><button data-fy-busy="">Dictate</button></form>');
    expect(isTyping(busy, null)).toBe(true);
    busy.remove();
    const attached = chatWith('<form class="fy-composer" data-fy-busy=""></form>');
    expect(isTyping(attached, null)).toBe(true);
    attached.remove();
    const chosen = chatWith('<section class="fy-question-form" data-fy-busy=""></section>');
    expect(isTyping(chosen, null)).toBe(true);
    chosen.remove();
    // The same attribute in a message a ferret wrote is nothing.
    const hostile = chatWith('<p data-fy-busy="">a ferret\'s words</p>');
    expect(isTyping(hostile, null)).toBe(false);
    hostile.remove();
  });
  test('a chart legend, a chip or a default radio, pressed from the start, is not typing', () => {
    const chart = chatWith(
      '<button aria-pressed="true">Series A</button><input type="radio" checked /><input type="checkbox" checked disabled />',
    );
    expect(isTyping(chart, null)).toBe(false);
    chart.remove();
  });
});
