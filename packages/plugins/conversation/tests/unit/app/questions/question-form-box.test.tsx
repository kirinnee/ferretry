import { afterEach, describe, expect, test } from 'bun:test';
import { type ComposerQuoteTarget, daemonFerretScope, registerComposerQuoteTarget } from '@ferretry/app';
import { render, run, runAsync, runUntil } from '@ferretry/app/testing';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { ConversationItemAtBox } from '../../../../contract/index.ts';
import { QuestionDraftStore } from '../../../../app/questions/question-form-model.ts';
import { QuestionForm } from '../../../../app/questions/question-form.tsx';

/**
 * THE MESSAGE BOX STAYS UNDER A PROGRAM'S QUESTION (the owner, 2026-12-29: replying in the box IS the send). The chat lends the form its box through
 * `itemAtBox`: one question with one choice is answered by a press on an option (the words of the box follow as a message) or, in own words, by the
 * arrow; several questions or picks are sent whole by the arrow. Where no box answers (an item's page), the form keeps its own buttons.
 */
const DAEMON = 'daemon-a';
const FERRET = 'f1';
const ONE = {
  toolUseId: 'ask-1',
  questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false }],
};
const TWO = {
  toolUseId: 'ask-2',
  questions: [
    { question: 'Which bed?', options: [{ label: 'Roses' }, { label: 'Ferns' }] },
    { question: 'Again tomorrow?', options: [{ label: 'Yes' }, { label: 'No' }] },
  ],
};

const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : textOf(child))).join('');
const hints = (form: ReactTestRenderer): string =>
  form.root
    .findAll(node => node.type === 'p' && node.props['data-question-box'] !== undefined)
    .map(textOf)
    .join('|');
const buttons = (form: ReactTestRenderer): string[] => form.root.findAllByType('button').map(textOf);

const boxes: (() => void)[] = [];
/** The forms a row drew: a form that stays mounted keeps looking at the box every half second, into the rows after it. */
const drawnForms: ReactTestRenderer[] = [];
/** The words the box was told to send as a message, by its own way, once an answer had gone. */
const handed: string[] = [];
afterEach(() => {
  handed.splice(0);
  for (const form of drawnForms.splice(0))
    try {
      run(() => form.unmount());
    } catch {
      // already unmounted by its own row
    }
  for (const off of boxes.splice(0)) off();
});
/** The chat's message box with these words in it; `over` adds what a real box may hold (a file). */
const inBox = (
  words: string,
  over: Partial<ComposerQuoteTarget> = {},
): { readonly draft: () => string; readonly replace: (next: string) => void } => {
  let draft = words;
  boxes.push(
    registerComposerQuoteTarget({
      ...daemonFerretScope({ daemonId: DAEMON }, FERRET),
      draft: () => draft,
      replaceDraft: next => {
        draft = next;
      },
      sendDraft: () => {
        handed.push(draft);
        draft = '';
      },
      ...over,
    }),
  );
  return {
    draft: () => draft,
    replace: next => {
      draft = next;
    },
  };
};

const drawn = (
  question: typeof ONE | typeof TWO,
  options: { readonly refuse?: Error; readonly noBox?: boolean } = {},
) => {
  const answers: unknown[][] = [];
  const atBox: (ConversationItemAtBox | undefined)[] = [];
  const form = render(
    <QuestionForm
      api={{
        answer: async (...args) => {
          answers.push(args);
          if (options.refuse !== undefined) throw options.refuse;
          return undefined as never;
        },
      }}
      daemon={DAEMON}
      drafts={new QuestionDraftStore()}
      ferretId={FERRET}
      {...(options.noBox === true
        ? {}
        : { itemAtBox: (item: ConversationItemAtBox | undefined) => void atBox.push(item) })}
      question={question}
    />,
  );
  drawnForms.push(form);
  return { form, answers, said: handed, atBox, lent: () => atBox.filter(item => item !== undefined).at(-1) };
};

describe('one question with one choice, the box answering', () => {
  test('no Submit and no Other of its own: the options and the box are all there is, and the box is told what it answers', () => {
    const { form, atBox, lent } = drawn(ONE);
    expect(buttons(form)).toEqual([]);
    expect(form.root.findAllByType('textarea')).toHaveLength(0);
    expect(form.root.findAllByType('input')).toHaveLength(2);
    expect(atBox.length).toBeGreaterThan(0);
    expect(lent()?.title).toBe('Ship it?');
    expect(lent()?.fields).toBe('empty');
    expect(lent()?.says).toBe('Or say it in your own words');
    expect(hints(form)).toBe('Press an option, or write your own answer in the box below.');
    run(() => form.unmount());
    expect(atBox.at(-1)).toBeUndefined();
  });

  test('a press on an option answers at once; words in the box are said before the press, and follow as a message once it went', async () => {
    const box = inBox('and please do it before lunch');
    const { form, answers, said } = drawn(ONE);
    expect(hints(form)).toBe('The arrow sends your words as your answer. An option sends them right after it.');
    run(() => form.root.findAllByType('input')[0]?.props.onClick());
    await runUntil(
      () => undefined,
      () => said.length === 1,
      'the words to follow',
    );
    expect(answers).toHaveLength(1);
    expect(answers[0]?.[2]).toEqual(['Yes']);
    expect(said).toEqual(['and please do it before lunch']);
    expect(box.draft()).toBe('');
  });

  test('arrow keys only move and pick: Tab to the options and ArrowDown sends nothing; a pointer press, Space or Enter sends', async () => {
    const { form, answers } = drawn(ONE);
    const key = (name: string) => ({
      key: name,
      repeat: false,
      nativeEvent: { isComposing: false },
      preventDefault() {},
    });
    const options = () => form.root.findAllByType('input');
    // ArrowDown lands on the second option: the browser changes AND clicks it, and neither is an answer.
    run(() => options()[0]?.props.onKeyDown(key('ArrowDown')));
    // The focus has moved on before the click comes (a real browser: key down, blur, change, click, key up).
    run(() => options()[0]?.props.onBlur?.());
    run(() => options()[1]?.props.onChange());
    run(() => options()[1]?.props.onClick());
    run(() => options()[1]?.props.onKeyUp());
    await runAsync(async () => undefined);
    expect(answers).toHaveLength(0);
    expect(options()[1]?.props.checked).toBe(true);
    // Space (a click with no arrow key down) sends the picked one.
    run(() => options()[1]?.props.onKeyDown(key(' ')));
    await runUntil(
      () => options()[1]?.props.onClick(),
      () => answers.length === 1,
      'the answer to reach the daemon',
    );
    expect(answers[0]?.[2]).toEqual(['No']);
  });

  test('a pointer press is never an arrow key: a key left down by a lost key-up is let go, and the press sends', async () => {
    const { form, answers } = drawn(ONE);
    const options = () => form.root.findAllByType('input');
    const key = { key: 'ArrowDown', repeat: false, nativeEvent: { isComposing: false }, preventDefault() {} };
    // An arrow key went down and its key-up never came; then the person presses an option with the pointer.
    run(() => options()[0]?.props.onKeyDown(key));
    run(() => options()[1]?.props.onPointerDown());
    run(() => options()[1]?.props.onChange());
    await runUntil(
      () => options()[1]?.props.onClick(),
      () => answers.length === 1,
      'the answer to reach the daemon',
    );
    expect(answers[0]?.[2]).toEqual(['No']);
  });

  test('Enter on a picked option sends it, an arrow key does not', async () => {
    const { form, answers } = drawn(ONE);
    const key = (name: string) => ({
      key: name,
      repeat: false,
      nativeEvent: { isComposing: false },
      preventDefault() {},
    });
    const options = () => form.root.findAllByType('input');
    run(() => options()[0]?.props.onKeyDown(key('ArrowDown')));
    run(() => options()[1]?.props.onChange());
    run(() => options()[1]?.props.onKeyUp());
    expect(answers).toHaveLength(0);
    await runUntil(
      () => options()[1]?.props.onKeyDown(key('Enter')),
      () => answers.length === 1,
      'the answer to reach the daemon',
    );
    expect(answers[0]?.[2]).toEqual(['No']);
  });

  test('the arrow answers in own words, the Other path: nothing is sent without words, and the box is emptied once it went', async () => {
    const box = inBox('');
    const { form, answers, lent } = drawn(ONE);
    expect(() => lent()?.send()).toThrow('Press an option, or write your answer first.');
    expect(answers).toHaveLength(0);
    // Written now, in the box that stands there: the arrow reads it when it is pressed.
    box.replace('Only if the rain stops');
    run(() => lent()?.send());
    await runUntil(
      () => undefined,
      () => answers.length === 1,
      'the answer to reach the daemon',
    );
    expect(answers[0]?.[2]).toEqual([]);
    expect(answers[0]?.[3]).toBe('Only if the rain stops');
    expect(box.draft()).toBe('');
    run(() => form.unmount());
  });

  test('a file in the box cannot follow an answer: said before the press, the answer goes alone, the box keeps everything', async () => {
    const box = inBox('see the attached list', { holdsMore: () => true });
    const { form, answers, said, lent } = drawn(ONE);
    expect(hints(form)).toContain('holds a file');
    expect(() => lent()?.send()).toThrow('holds a file');
    run(() => form.root.findAllByType('input')[1]?.props.onClick());
    await runUntil(
      () => undefined,
      () => answers.length === 1,
      'the answer',
    );
    expect(answers[0]?.[2]).toEqual(['No']);
    expect(said).toEqual([]);
    expect(box.draft()).toBe('see the attached list');
  });

  test('the answer is refused: nothing is handed to the box, and the words stay in it', async () => {
    const box = inBox('and one more thing');
    const { form, answers } = drawn(ONE, { refuse: new Error('the machine said no') });
    run(() => form.root.findAllByType('input')[0]?.props.onClick());
    await runUntil(
      () => undefined,
      () => form.root.findAll(node => node.type === 'p' && node.props.role === 'alert').length > 0,
      'the line',
    );
    expect(answers).toHaveLength(1);
    expect(handed).toEqual([]);
    expect(box.draft()).toBe('and one more thing');
  });

  test('the form sends no message itself: the words are handed to the box once, a second press of the option is no second hand-over', async () => {
    const box = inBox('and one more thing');
    const { form, answers } = drawn(ONE);
    const option = form.root.findAllByType('input')[0];
    run(() => option?.props.onClick());
    run(() => option?.props.onClick());
    await runUntil(
      () => undefined,
      () => handed.length >= 1,
      'the hand-over',
    );
    await runUntil(
      () => undefined,
      () => true,
      'a second press to settle',
    );
    expect(answers).toHaveLength(1);
    expect(handed).toEqual(['and one more thing']);
    // The box's own send empties it: the form does not touch the words itself.
    expect(box.draft()).toBe('');
  });
});

describe('several questions, the box answering', () => {
  test('each question keeps its own Other field, the review has no Submit, and the arrow sends the whole form once every question is answered', async () => {
    const { form, answers, lent } = drawn(TWO);
    expect(lent()?.says).toBe('Sends your 2 answers');
    // The arrow is grey with an empty box until every answer stands; then the form says it is filled and the arrow is live with nothing typed.
    expect(lent()?.fields).toBe('empty');
    expect(form.root.findAllByType('input').some(input => input.props.type === 'radio')).toBe(true);
    // The Other of the question is still its own: a third radio, and a text field once it is picked.
    expect(form.root.findAllByType('input')).toHaveLength(3);
    expect(() => lent()?.send()).toThrow('Answer every question first.');
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    run(() => form.root.findByProps({ children: 'Next' }).props.onClick());
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    run(() => form.root.findByProps({ children: 'Review' }).props.onClick());
    expect(buttons(form).some(label => label.startsWith('Submit'))).toBe(false);
    expect(hints(form)).toBe('Press the arrow in the box to send your answers.');
    expect(lent()?.fields).toBe('filled');
    run(() => lent()?.send());
    await runUntil(
      () => undefined,
      () => answers.length === 1,
      'the form to reach the daemon',
    );
    expect(answers[0]?.[4]).toEqual(['Ferns', 'Yes']);
  });
});

describe('several questions with words already in the box', () => {
  test('the form says the arrow sends the answers and the words right after them', () => {
    inBox('and one more thing');
    const { form } = drawn(TWO);
    expect(hints(form)).toBe('The arrow sends your answers, and your words right after them.');
  });
});

describe('no box answers (an item’s page)', () => {
  test('the form keeps its own Submit and its Other, and tells the box nothing', () => {
    const { form, atBox } = drawn(ONE, { noBox: true });
    expect(buttons(form)).toEqual(['Submit answer']);
    expect(form.root.findAllByType('input')).toHaveLength(3);
    expect(atBox).toEqual([]);
    expect(hints(form)).toBe('');
  });
});
