import { expect, it } from 'bun:test';
import { Window } from 'happy-dom';
import { SessionInput } from '../../../daemon/target/lib/session-input.ts';
import { IsolatedWorlds } from '../../../daemon/target/lib/input-worlds.ts';
import { observeInputFields } from '../../../daemon/target/lib/fields.ts';
import { FakeWorld } from '../../support/page-world.ts';

/**
 * The page half of a machine password change, run for real over fixture markup (the way session-evidence.test.ts runs the identity
 * reader): which button the browser's Enter would press, the stated method, what happens to a submit nobody handled, and the
 * account and focus proof. The submit branch only; real Chrome proves the write itself (password-change-chrome.test.ts).
 */
const ORIGIN = 'https://site.example';
const SESSION =
  '<nav aria-label="Account"><p>Signed in as <span id="who">octo</span></p><a href="/logout">Sign out</a></nav>';

interface Page {
  readonly result: string;
  /** Submit events the page's own handler saw, with the submitter's id and the form's method at that moment. */
  readonly seen: string[];
  readonly methodAfter: string | null;
  readonly navigations: number;
}

async function submit(
  body: string,
  options: { focus?: string; handler?: 'handle' | 'stop'; account?: string; field?: string } = {},
): Promise<Page> {
  const window = new Window({ url: `${ORIGIN}/account` });
  const world = new FakeWorld();
  world.element('#pw', 12, ['type', 'password']);
  const seenFields = await observeInputFields(world.subject, [
    { id: 'pw', target: { kind: 'selector', selector: '#pw' } },
  ]);
  if (!seenFields.ok) throw new Error('fixture not observed');
  const expected = { ...seenFields.facts, origin: ORIGIN, sessionAccount: options.account ?? 'octo' };
  const bound = await SessionInput.bind(world.subject, expected, new IsolatedWorlds());
  const trusted = await new IsolatedWorlds().resolve(world.session('page-target'), 12);
  const session = world.session('page-target');
  const seen: string[] = [];
  let navigations = 0;
  try {
    window.document.body.innerHTML = `${SESSION}${body}`;
    for (const element of window.document.querySelectorAll('*'))
      element.getBoundingClientRect = () => new window.DOMRect(0, 0, 10, 10);
    const form = window.document.querySelector('form')!;
    const field = window.document.querySelector<HTMLElement>(options.field ?? '#next')!;
    (field as unknown as { focus(): void }).focus();
    if (options.focus !== undefined)
      (window.document.querySelector(options.focus) as unknown as { focus(): void }).focus();
    if (options.handler !== undefined)
      form.addEventListener('submit', event => {
        seen.push(
          `${(event as unknown as { submitter?: { id: string } }).submitter?.id ?? ''}|${form.getAttribute('method')}`,
        );
        if (options.handler === 'handle') event.preventDefault();
        else event.stopPropagation();
      });
    // An unhandled submit would navigate: count it, as the browser's own submission is the leak this guards.
    window.addEventListener('submit', event => {
      if (!event.defaultPrevented) navigations += 1;
    });
    const send = session.send.bind(session);
    session.send = async (method, params = {}) => {
      if (method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('session-bound submit')) {
        const names = [
          'document',
          'location',
          'getComputedStyle',
          'window',
          'HTMLFormElement',
          'HTMLButtonElement',
          'HTMLInputElement',
          'ShadowRoot',
          'Document',
        ] as const;
        const scope = names.map(name =>
          name === 'getComputedStyle' ? window.getComputedStyle.bind(window) : (window as never)[name],
        );
        const run = new Function(...names, `return (${String(params.functionDeclaration)})`)(...scope);
        return { result: { value: run.call(field, window.document, ORIGIN) } };
      }
      return await send(method, params);
    };
    const result = await bound?.perform(session, trusted, undefined);
    return { result: String(result), seen, methodAfter: form.getAttribute('method'), navigations };
  } finally {
    void window.happyDOM.close();
  }
}

const form = (inner: string, attributes = '') =>
  `<form action="/change" ${attributes}><input id="next" name="next" type="password"><input id="other" name="other">${inner}</form>`;

it('submits through the first submit button Enter would press, whatever tag it is, and tells the page which', async () => {
  for (const [name, markup, submitter] of [
    ['a button with no type', form('<button id="go">Save</button>', 'method="post"'), 'go'],
    [
      'the first of two submit buttons',
      form('<button id="go">A</button><button id="two">B</button>', 'method="post"'),
      'go',
    ],
    ['an image input', form('<input type="image" id="go">', 'method="post"'), 'go'],
    [
      'a type=button before the real one',
      form('<button type="button" id="skip">x</button><input type="submit" id="go">', 'method="post"'),
      'go',
    ],
    [
      'a button outside the form that names it',
      `${form('', 'method="post" id="f"')}<button form="f" id="go">Save</button>`,
      'go',
    ],
  ] as const) {
    const page = await submit(markup, { handler: 'handle' });
    expect([name, page.result, page.seen]).toEqual([name, 'acted', [`${submitter}|post`]]);
  }
});

it('refuses where Enter would do nothing, so no submit event or navigation is made', async () => {
  for (const [name, markup] of [
    ['only a type=button', form('<button type="button" id="go">Save</button>', 'method="post"')],
    ['a disabled submit button', form('<button id="go" disabled>Save</button>', 'method="post"')],
    [
      'a disabled fieldset',
      `<form action="/change" method="post"><fieldset disabled><input id="next" name="next" type="password"><button id="go">Save</button></fieldset></form>`,
    ],
    ['no button', form('', 'method="post"')],
    ['a stated GET on the form', form('<button id="go">Save</button>', 'method="get"')],
    ['a stated GET on the button', form('<button id="go" formmethod="get">Save</button>', 'method="post"')],
  ] as const) {
    const page = await submit(markup, { handler: 'handle' });
    expect([name, page.result, page.seen, page.navigations]).toEqual([name, 'refused', [], 0]);
  }
});

it('refuses when the focus or the account is not the approved one', async () => {
  const markup = form('<button id="go">Save</button>', 'method="post"');
  expect((await submit(markup, { focus: '#other', handler: 'handle' })).result).toBe('refused');
  expect((await submit(markup, { account: 'someone-else', handler: 'handle' })).result).toBe('refused');
});

it('a method-less form only submits through the page handler: nobody handled it is refused with nothing sent, a stopped one goes as a POST and is restored', async () => {
  const markup = form('<button id="go">Save</button>');
  const handled = await submit(markup, { handler: 'handle' });
  expect([handled.result, handled.seen, handled.methodAfter, handled.navigations]).toEqual([
    'acted',
    ['go|post'],
    null,
    0,
  ]);
  const unhandled = await submit(markup);
  expect([unhandled.result, unhandled.methodAfter, unhandled.navigations]).toEqual(['uncertain', null, 0]);
  const stopped = await submit(markup, { handler: 'stop' });
  expect([stopped.result, stopped.seen, stopped.methodAfter]).toEqual(['acted', ['go|post'], null]);
});
