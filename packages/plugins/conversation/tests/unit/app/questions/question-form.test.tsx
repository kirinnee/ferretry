import { describe, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { QuestionForm } from '../../../../app/questions/question-form.tsx';
import { QuestionDraftStore } from '../../../../app/questions/question-form-model.ts';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { render, run, runUntil } from '@ferretry/app/testing';

/**
 * The daemon's refusal as the shell's client throws it, with the refusal's own fields riding beside it (`detail`,
 * `answered`, `answeredWith`): the form reads them from the error's `body` when present.
 */
const httpError = (message: string, status: number, code: string, body?: Record<string, unknown>): DaemonCallError =>
  new DaemonCallError(status, code, message, body);

const daemonA = 'daemon-a';
const daemonB = 'daemon-b';

const eyebrow = (form: ReactTestRenderer): string =>
  form.root.findByProps({ className: 'fy-eyebrow' }).children.join('');
const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : textOf(child))).join('');
const button = (form: ReactTestRenderer, label: string) => {
  const found = form.root.findAllByType('button').filter(item => textOf(item) === label);
  if (found.length !== 1) throw new Error(`expected one "${label}" button, found ${found.length}`);
  return found[0] as (typeof found)[number];
};

describe('QuestionForm', () => {
  test('asks a multi-question form one question at a time and preserves every embedded multi-select label', async () => {
    const calls: unknown[][] = [];
    const form = render(
      <QuestionForm
        api={{ answer: async (...args) => calls.push(args) as never }}
        daemon={daemonA}
        drafts={new QuestionDraftStore()}
        question={{
          toolUseId: 'ask-1',
          questions: [
            { question: 'Pick a direction', options: [{ label: 'North' }, { label: 'South' }], multiSelect: true },
            { question: 'Explain the choice', options: [{ label: 'Ship now' }] },
          ],
        }}
        ferretId="same-ferret"
      />,
    );
    expect(form.root.findAllByType('fieldset')).toHaveLength(1);
    expect(eyebrow(form)).toBe('Question 1 of 2');
    expect(form.root.findAllByType('input').every(input => input.props.type === 'checkbox')).toBe(true);
    expect(button(form, 'Next').props.disabled).toBe(true);
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    run(() => button(form, 'Next').props.onClick());
    expect(eyebrow(form)).toBe('Question 2 of 2');
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    run(() => button(form, 'Review').props.onClick());
    expect(eyebrow(form)).toBe('Review · 2 questions');
    expect(form.root.findAllByType('fieldset')).toHaveLength(0);
    await runUntil(
      () => button(form, 'Submit answers').props.onClick(),
      () => calls.length === 1,
      'the answer to reach the daemon',
    );
    expect(calls).toEqual([
      [
        'same-ferret',
        'ask-1',
        [],
        undefined,
        ['North', 'Ship now'],
        [
          { kind: 'selection', labels: ['North', 'South'] },
          { kind: 'selection', labels: ['Ship now'] },
        ],
        expect.stringMatching(/^question:daemon-a:same-ferret:ask-1:[0-9a-f]{32}$/u),
      ],
    ]);
  });

  test('uses checkboxes only for a single multi-select question and keeps same ferret ids isolated by daemon', async () => {
    const calls: unknown[][] = [];
    const form = render(
      <QuestionForm
        api={{ answer: async (...args) => calls.push(args) as never }}
        daemon={daemonA}
        question={{
          toolUseId: 'ask-a',
          questions: [{ question: 'Select', options: [{ label: 'One' }, { label: 'Two' }], multiSelect: true }],
        }}
        ferretId="same-ferret"
      />,
    );
    expect(form.root.findAllByType('input').every(input => input.props.type === 'checkbox')).toBe(true);
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    run(() =>
      form.update(
        <QuestionForm
          api={{ answer: async (...args) => calls.push(args) as never }}
          daemon={daemonB}
          question={{ toolUseId: 'ask-b', questions: [{ question: 'Select', options: [{ label: 'One' }] }] }}
          ferretId="same-ferret"
        />,
      ),
    );
    expect(form.root.findByType('button').props.disabled).toBe(true);
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    await runUntil(
      () => form.root.findByType('button').props.onClick(),
      () => calls.length === 1,
      'the answer to reach the daemon',
    );
    expect(calls).toEqual([
      [
        'same-ferret',
        'ask-b',
        ['One'],
        undefined,
        undefined,
        [{ kind: 'selection', labels: ['One'] }],
        expect.stringMatching(/^question:daemon-b:same-ferret:ask-b:[0-9a-f]{32}$/u),
      ],
    ]);
  });

  // THE RETRY MUST CARRY THE SAME KEY, and that is not a cosmetic detail about this component: the
  // daemon joins a retried answer to the attempt already in flight, and replays a settled one, by
  // this exact string. A freshly minted id on the second submit would present the daemon with a
  // second, unrelated answer and drive the live form a second time. So the id is asserted here, at
  // the only place that decides it.
  test('keeps the form usable after a failed response and retries under the identical request id', async () => {
    let attempts = 0;
    const requestIds: unknown[] = [];
    const form = render(
      <QuestionForm
        api={{
          answer: async (_ferretId, _toolUseId, _labels, _other, _responses, _answers, requestId) => {
            attempts += 1;
            requestIds.push(requestId);
            if (attempts === 1) throw new Error('offline');
          },
        }}
        daemon={daemonA}
        question={{ toolUseId: 'retry', questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }] }}
        ferretId="retry-ferret"
      />,
    );
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    await runUntil(
      () => form.root.findByType('button').props.onClick(),
      () => form.root.findAllByProps({ role: 'alert' }).length > 0,
      'the refusal to be shown',
    );
    expect(form.root.findByProps({ role: 'alert' }).children).toContain('offline');
    await runUntil(
      () => form.root.findByType('button').props.onClick(),
      () => attempts === 2,
      'the retry to reach the daemon',
    );
    expect(attempts).toBe(2);
    expect(requestIds[0]).toMatch(/^question:daemon-a:retry-ferret:retry:[0-9a-f]{32}$/u);
    expect(requestIds[0]).toBe(requestIds[1]);
  });

  // THE KEY NAMES ONE ANSWER, NOT ONE QUESTION. The daemon refuses a key reused with a different body
  // for good, so a question-only key turned every second attempt with a changed choice into a
  // permanent error. The digest makes a repeat idempotent and a different answer a new attempt.
  test('mints a new request id for a changed answer and the same one for an identical retry', async () => {
    const requestIds: string[] = [];
    const form = render(
      <QuestionForm
        api={{
          answer: async (_ferretId, _toolUseId, _labels, _other, _responses, _answers, requestId) => {
            requestIds.push(requestId ?? '');
            throw new Error('offline');
          },
        }}
        daemon={daemonA}
        question={{
          toolUseId: 'changed',
          questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }],
        }}
        ferretId="changed-ferret"
      />,
    );
    const submit = async () => {
      const sent = requestIds.length;
      await runUntil(
        () => form.root.findByType('button').props.onClick(),
        () => requestIds.length > sent,
        'the answer to reach the daemon',
      );
    };
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    await submit();
    await submit();
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    await submit();
    run(() => form.root.findAllByType('input')[2]?.props.onChange());
    run(() => form.root.findByType('textarea').props.onChange({ currentTarget: { value: 'first words' } }));
    await submit();
    run(() => form.root.findByType('textarea').props.onChange({ currentTarget: { value: 'edited words' } }));
    await submit();

    expect(requestIds).toHaveLength(5);
    expect(requestIds[0]).toBe(requestIds[1]);
    expect(new Set(requestIds).size).toBe(4);
  });

  test('shows the daemon answered state read-only when the question was already answered', async () => {
    const form = render(
      <QuestionForm
        api={{
          answer: async () => {
            throw httpError('This question was already answered with «Yes».', 409, 'question_already_answered', {
              error: 'x',
              code: 'question_already_answered',
              answeredWith: 'Yes',
              detail: 'raw',
            });
          },
        }}
        daemon={daemonA}
        question={{
          toolUseId: 'done',
          questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }],
        }}
        ferretId="done-ferret"
      />,
    );
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    await runUntil(
      () => form.root.findByType('button').props.onClick(),
      () => form.root.findAllByProps({ 'data-question-answered': '' }).length > 0,
      'the answered state to be shown',
    );

    const status = form.root.findByProps({ 'data-question-answered': '' });
    expect(status.children.join('')).toBe('This question was already answered with «Yes».');
    expect(form.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(form.root.findAllByType('input').every(input => input.props.disabled === true)).toBe(true);
    expect(form.root.findByType('button').props.disabled).toBe(true);
  });

  test('keeps the technical explanation in Details, never in the sentence', async () => {
    const form = render(
      <QuestionForm
        api={{
          answer: async () => {
            throw httpError('A different answer was already sent for this question.', 409, 'answer_request_id_reused', {
              error: 'x',
              detail: 'request id "question:a" was already used for a different answer',
            });
          },
        }}
        daemon={daemonA}
        question={{ toolUseId: 'raw', questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }] }}
        ferretId="raw-ferret"
      />,
    );
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    await runUntil(
      () => form.root.findByType('button').props.onClick(),
      () => form.root.findAllByProps({ role: 'alert' }).length > 0,
      'the refusal to be shown',
    );

    expect(form.root.findByProps({ role: 'alert' }).children.join('')).toBe(
      'A different answer was already sent for this question.',
    );
    expect(form.root.findByType('summary').children.join('')).toBe('Details');
    expect(form.root.findByType('pre').children.join('')).toMatch(/already used for a different answer/u);
  });

  /** Submits "Yes" on a form whose answer is refused with `cause`, opening the Console through `opened`. */
  async function refusedWith(cause: unknown, opened?: string[]) {
    const form = render(
      <QuestionForm
        api={{
          answer: async () => {
            throw cause;
          },
        }}
        daemon={daemonA}
        {...(opened === undefined ? {} : { onOpenConsole: () => opened.push('console') })}
        question={{ toolUseId: 'stuck', questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }] }}
        ferretId="stuck-ferret"
      />,
    );
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    await runUntil(
      () => form.root.findByProps({ className: 'fy-question-submit' }).props.onClick(),
      () => form.root.findAllByProps({ role: 'alert' }).length > 0,
      'the refusal to be shown',
    );
    return form;
  }

  const DRIVER_TEXT =
    'the rendered form is not the exact pending question; no keys were sent\n\nAutomatic native cancellation was not confirmed';

  test("turns an older daemon's raw driver text into a sentence a person can act on, keeping the text in Details", async () => {
    const opened: string[] = [];
    const form = await refusedWith(httpError(DRIVER_TEXT, 409, 'answer_unconfirmed', { error: DRIVER_TEXT }), opened);

    expect(form.root.findByProps({ role: 'alert' }).children.join('')).toBe(
      "Couldn't answer automatically — answer in the Console tab or type your choice in chat.",
    );
    expect(form.root.findByType('pre').children.join('')).toBe(DRIVER_TEXT);
    run(() => form.root.findByProps({ className: 'fy-question-console' }).props.onClick());
    expect(opened).toEqual(['console']);
  });

  test.each([
    ['answer_unconfirmed', 409],
    ['answer_released', 409],
    ['answer_form_unreadable', 409],
    ['session_answer_failed', 500],
  ])('keeps a daemon-worded sentence for %s and still offers the Console', async (code, status) => {
    const form = await refusedWith(
      httpError("Couldn't answer automatically.", status, code, { error: 'x', detail: DRIVER_TEXT }),
      [],
    );

    expect(form.root.findByProps({ role: 'alert' }).children.join('')).toBe("Couldn't answer automatically.");
    expect(form.root.findByType('pre').children.join('')).toBe(DRIVER_TEXT);
    expect(form.root.findAllByProps({ className: 'fy-question-console' })).toHaveLength(1);
  });

  const UNREADABLE_SENTENCE =
    "Couldn't read this question's form safely, so nothing was sent. Answer it at the terminal (the Console tab).";

  test('says in words that the form could not be read safely and to answer it at the terminal, and opens the Console', async () => {
    const opened: string[] = [];
    const form = await refusedWith(
      httpError(UNREADABLE_SENTENCE, 409, 'answer_form_unreadable', {
        error: UNREADABLE_SENTENCE,
        detail: 'the form cursor is not visible exactly once; nothing further was typed',
      }),
      opened,
    );

    const shown = form.root.findByProps({ role: 'alert' }).children.join('');
    expect(shown).toBe(UNREADABLE_SENTENCE);
    expect(shown).not.toMatch(/answer_form_unreadable/u);
    expect(form.root.findByType('pre').children.join('')).toMatch(/cursor is not visible/u);
    run(() => form.root.findByProps({ className: 'fy-question-console' }).props.onClick());
    expect(opened).toEqual(['console']);
  });

  test('offers no Console button where the host has none, or for a refusal that is not about the pane', async () => {
    const hostless = await refusedWith(httpError(DRIVER_TEXT, 409, 'answer_unconfirmed'));
    const refused = await refusedWith(httpError('Reload the app.', 409, 'answer_request_id_reused'), []);
    const offline = await refusedWith(new Error('network down'), []);

    expect(hostless.root.findAllByProps({ className: 'fy-question-console' })).toHaveLength(0);
    expect(refused.root.findAllByProps({ className: 'fy-question-console' })).toHaveLength(0);
    expect(refused.root.findByProps({ role: 'alert' }).children.join('')).toBe('Reload the app.');
    expect(offline.root.findByProps({ role: 'alert' }).children.join('')).toBe('network down');
  });

  const PAUSED_SENTENCE =
    'Stopped at question 2 of 2 (1 of 2 answered). Nothing was sent yet and the form is still open: resume to answer the rest, or finish it in the Console tab.';

  test('shows which questions a paused drive left answered in the terminal, and resumes with the same answer', async () => {
    const calls: unknown[][] = [];
    const opened: string[] = [];
    let refuse = true;
    const form = render(
      <QuestionForm
        api={{
          answer: async (...args) => {
            calls.push(args);
            if (refuse)
              throw httpError(PAUSED_SENTENCE, 409, 'answer_paused', {
                error: PAUSED_SENTENCE,
                detail: 'stopped at question 2 of 2 (Extras): the answer keys were sent',
                stoppedAt: 1,
                answered: [true, false],
              });
            return undefined;
          },
        }}
        daemon={daemonA}
        onOpenConsole={() => opened.push('console')}
        question={{
          toolUseId: 'tabs',
          questions: [
            { header: 'Colour', question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] },
            { header: 'Extras', question: 'Which extras?', options: [{ label: 'Shadow' }] },
          ],
        }}
        ferretId="tabs-ferret"
      />,
    );
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    run(() => button(form, 'Next').props.onClick());
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    run(() => button(form, 'Review').props.onClick());
    await runUntil(
      () => form.root.findByProps({ className: 'fy-question-submit' }).props.onClick(),
      () => form.root.findAllByProps({ role: 'alert' }).length > 0,
      'the refusal to be shown',
    );

    expect(form.root.findByProps({ role: 'alert' }).children.join('')).toBe(PAUSED_SENTENCE);
    // The review page marks only the first question.
    const held = form.root.findAllByProps({ 'data-question-held': '' });
    expect(held).toHaveLength(0);
    expect(
      form.root.findAllByType('small').filter(item => item.children.join('') === 'Answered in the terminal'),
    ).toHaveLength(1);
    run(() => form.root.findByProps({ 'aria-label': 'Change answer to Colour' }).props.onClick());
    expect(form.root.findAllByProps({ 'data-question-held': '' })).toHaveLength(1);
    run(() => button(form, 'Next').props.onClick());
    expect(form.root.findAllByProps({ 'data-question-held': '' })).toHaveLength(0);
    run(() => button(form, 'Review').props.onClick());
    expect(form.root.findByType('pre').children.join('')).toMatch(/stopped at question 2 of 2 \(Extras\)/u);
    run(() => form.root.findByProps({ className: 'fy-question-console' }).props.onClick());
    expect(opened).toEqual(['console']);

    refuse = false;
    await runUntil(
      () => form.root.findByProps({ className: 'fy-question-resume' }).props.onClick(),
      () => calls.length === 2,
      'the resumed answer to reach the daemon',
    );

    // The same answer under the same request id: the daemon admits it again, because nothing was submitted.
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(form.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(form.root.findAllByProps({ 'data-question-held': '' })).toHaveLength(0);
  });

  test('still offers Resume and the Console when a paused refusal carries no usable progress', async () => {
    const form = await refusedWith(
      httpError(PAUSED_SENTENCE, 409, 'answer_paused', { error: PAUSED_SENTENCE, answered: ['yes'] }),
      [],
    );

    expect(form.root.findAllByProps({ 'data-question-held': '' })).toHaveLength(0);
    expect(form.root.findAllByProps({ className: 'fy-question-resume' })).toHaveLength(1);
    expect(form.root.findAllByProps({ className: 'fy-question-console' })).toHaveLength(1);
    expect(form.root.findAllByType('pre')).toHaveLength(0);
  });

  test('offers Resume but no Console when a paused refusal arrives on a host without one', async () => {
    const form = await refusedWith(httpError(PAUSED_SENTENCE, 409, 'answer_paused', undefined));

    expect(form.root.findAllByProps({ className: 'fy-question-resume' })).toHaveLength(1);
    expect(form.root.findAllByProps({ className: 'fy-question-console' })).toHaveLength(0);
    expect(form.root.findAllByProps({ 'data-question-held': '' })).toHaveLength(0);
  });

  test('sends a lone question’s Other text on Ctrl+Enter, and ignores a plain Enter', async () => {
    const calls: unknown[][] = [];
    const form = render(
      <QuestionForm
        api={{ answer: async (...args) => calls.push(args) as never }}
        daemon={daemonA}
        question={{ toolUseId: 'quick', questions: [{ question: 'What else?', options: [{ label: 'Known option' }] }] }}
        ferretId="quick-ferret"
      />,
    );
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    run(() => form.root.findByType('textarea').props.onChange({ currentTarget: { value: 'my own words' } }));
    const press = (key: string, ctrlKey: boolean) =>
      run(() =>
        form.root.findByType('textarea').props.onKeyDown({
          key,
          ctrlKey,
          metaKey: false,
          nativeEvent: { isComposing: false },
          preventDefault: () => undefined,
        }),
      );
    press('Enter', false);
    expect(calls).toHaveLength(0);
    await runUntil(
      () => press('Enter', true),
      () => calls.length === 1,
      'the answer to reach the daemon',
    );
    expect(calls[0]?.[3]).toBe('my own words');
  });

  test('makes Other exclusive, renders its text field, and submits its trimmed value', async () => {
    const calls: unknown[][] = [];
    const form = render(
      <QuestionForm
        api={{ answer: async (...args) => calls.push(args) as never }}
        daemon={daemonA}
        question={{ toolUseId: 'other', questions: [{ question: 'What else?', options: [{ label: 'Known option' }] }] }}
        ferretId="other-ferret"
      />,
    );
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    const field = form.root.findByType('textarea');
    run(() => field.props.onChange({ currentTarget: { value: '  A freeform response  ' } }));
    await runUntil(
      () => form.root.findByType('button').props.onClick(),
      () => calls.length === 1,
      'the answer to reach the daemon',
    );
    expect(calls).toEqual([
      [
        'other-ferret',
        'other',
        [],
        'A freeform response',
        undefined,
        [{ kind: 'other', text: 'A freeform response' }],
        expect.stringMatching(/^question:daemon-a:other-ferret:other:[0-9a-f]{32}$/u),
      ],
    ]);
  });

  test('reads the typed Other text while the event is live, because React clears currentTarget afterwards', () => {
    const form = render(
      <QuestionForm
        api={{ answer: async () => ({}) }}
        daemon={daemonA}
        question={{ toolUseId: 'live', questions: [{ question: 'What else?', options: [{ label: 'Known option' }] }] }}
        ferretId="live-ferret"
      />,
    );
    run(() => form.root.findAllByType('input')[1]?.props.onChange());
    let live = true;
    const event = {
      get currentTarget() {
        return live ? { value: 'typed' } : null;
      },
    };
    run(() => {
      form.root.findByType('textarea').props.onChange(event);
      live = false;
    });
    expect(form.root.findByType('textarea').props.value).toBe('typed');
  });
});

for (const fail of [false, true]) {
  test(`answer spins, sends once and clears on ${fail ? 'refusal' : 'success'}`, async () => {
    let release!: () => void;
    let calls = 0;
    const form = render(
      <QuestionForm
        daemon={daemonA}
        ferretId="busy-test"
        drafts={new QuestionDraftStore()}
        question={{ toolUseId: 'busy', questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }] }}
        api={{
          answer: async () => {
            calls += 1;
            await new Promise<void>(resolve => {
              release = resolve;
            });
            if (fail) throw new Error('Answer refused');
          },
        }}
      />,
    );
    run(() => form.root.findAllByType('input')[0]?.props.onChange());
    await runUntil(
      () => {
        const submit = button(form, 'Submit answer');
        submit.props.onClick();
        submit.props.onClick();
      },
      () => calls === 1,
      'one answer request',
    );
    const busy = button(form, 'Submitting…');
    expect(busy.props.disabled).toBe(true);
    expect(busy.props['aria-busy']).toBe(true);
    expect(busy.findAllByProps({ 'data-spinner': '' })).toHaveLength(1);
    await runUntil(
      () => release(),
      () => form.root.findAllByProps({ 'data-spinner': '' }).length === 0,
      'answer settled',
    );
    expect(calls).toBe(1);
    if (fail) expect(JSON.stringify(form.toJSON())).toContain('Answer refused');
    run(() => form.unmount());
  });
}

describe('QuestionForm, a choice pressed in the chat’s card', () => {
  const question = {
    toolUseId: 'ask-1',
    questions: [
      { question: 'Pick some', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true },
      { question: 'Pick one', options: [{ label: 'Yes' }, { label: 'No' }] },
    ],
  };
  test('is picked with the form’s own pick, kept apart from other questions and never sent; another question’s press is dropped', () => {
    const sent: unknown[][] = [];
    const taken: number[] = [];
    const api = { answer: async (...args: unknown[]) => sent.push(args) as never };
    const props = { api, daemon: daemonA, drafts: new QuestionDraftStore(), ferretId: 'f', question };
    const view = (pick: { seq: number; toolUseId: string; index: number; label: string }) => (
      <QuestionForm {...props} onPickTaken={seq => taken.push(seq)} pick={pick} />
    );
    const checked = (form: ReactTestRenderer) => form.root.findAllByType('input').map(input => input.props.checked);
    const form = render(view({ seq: 1, toolUseId: 'ask-1', index: 0, label: 'A' }));
    expect(checked(form)).toEqual([true, false, false]);
    run(() => form.update(view({ seq: 2, toolUseId: 'ask-1', index: 0, label: 'B' })));
    expect(checked(form)).toEqual([true, true, false]);
    // A press only ever picks: a choice already picked stays picked, however many times it is pressed.
    run(() => form.update(view({ seq: 3, toolUseId: 'ask-1', index: 0, label: 'A' })));
    expect(checked(form)).toEqual([true, true, false]);
    // A press for another question (or a choice this question does not hold) changes nothing, and is still taken.
    run(() => form.update(view({ seq: 4, toolUseId: 'ask-0', index: 1, label: 'Yes' })));
    run(() => form.update(view({ seq: 5, toolUseId: 'ask-1', index: 0, label: 'Z' })));
    // (The other question's press named a choice that is NOT picked: taken, it would have stepped the form to it.)
    expect(form.root.findByProps({ className: 'fy-eyebrow' }).children.join('')).toBe('Question 1 of 2');
    expect(checked(form)).toEqual([true, true, false]);
    // A press on the second question steps to it.
    run(() => form.update(view({ seq: 6, toolUseId: 'ask-1', index: 1, label: 'No' })));
    run(() => form.update(view({ seq: 7, toolUseId: 'ask-1', index: 1, label: 'No' })));
    expect(form.root.findByProps({ className: 'fy-eyebrow' }).children.join('')).toBe('Question 2 of 2');
    expect(checked(form)).toEqual([false, true, false]);
    expect(taken).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(sent).toEqual([]);
  });

  test('a held Enter on the picked choice never sends; a fresh Enter on it does', async () => {
    const sent: unknown[][] = [];
    const api = { answer: async (...args: unknown[]) => sent.push(args) as never };
    const single = {
      toolUseId: 'ask-2',
      questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    };
    const form = render(
      <QuestionForm
        api={api}
        daemon={daemonA}
        drafts={new QuestionDraftStore()}
        ferretId="f"
        pick={{ seq: 1, toolUseId: 'ask-2', index: 0, label: 'No' }}
        question={single}
      />,
    );
    const no = () => form.root.findAllByType('input')[1] as ReactTestInstance;
    expect(no().props.checked).toBe(true);
    const enter = (repeat: boolean) =>
      no().props.onKeyDown({ key: 'Enter', repeat, nativeEvent: { isComposing: false }, preventDefault() {} });
    await runUntil(
      () => {
        enter(true);
        enter(true);
      },
      () => true,
      'held Enter',
    );
    expect(sent).toEqual([]);
    await runUntil(
      () => enter(false),
      () => sent.length === 1,
      'a fresh Enter sends',
    );
  });
});
