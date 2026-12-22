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
  options: {
    focus?: string;
    handler?: 'handle';
    account?: string;
    field?: string;
    shadow?: string;
    insert?: string;
  } = {},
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
  const submitted: { defaultPrevented: boolean }[] = [];
  let release = (): void => undefined;
  try {
    window.document.body.innerHTML = `${SESSION}${body}`;
    for (const element of window.document.querySelectorAll('*'))
      element.getBoundingClientRect = () => new window.DOMRect(0, 0, 10, 10);
    const form = window.document.querySelector('form')!;
    // Read through the prototype: a control named getAttribute hides the form's own.
    const methodOf = () => window.Element.prototype.getAttribute.call(form, 'method');
    const field = window.document.querySelector<HTMLElement>(options.field ?? '#next')!;
    (field as unknown as { focus(): void }).focus();
    if (options.focus !== undefined)
      (window.document.querySelector(options.focus) as unknown as { focus(): void }).focus();
    // A browser answers a form's own property from a control of that name or id; own properties on the form stand in for that lookup.
    if (options.shadow !== undefined) {
      const name = options.shadow;
      Object.defineProperty(form, name, {
        value: form.querySelector(`[name="${name}"]`),
        configurable: true,
      });
      release = () => void Reflect.deleteProperty(form, name);
    }
    if (options.handler !== undefined)
      form.addEventListener('submit', event => {
        seen.push(`${(event as unknown as { submitter?: { id: string } }).submitter?.id ?? ''}|${methodOf()}`);
        event.preventDefault();
      });
    // An unhandled submit would navigate: count it, as the browser's own submission is the leak this guards.
    window.addEventListener('submit', event => submitted.push(event));
    const send = session.send.bind(session);
    session.send = async (method, params = {}) => {
      if (method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('session-bound ')) {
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
          'Element',
          'Node',
        ] as const;
        const scope = names.map(name =>
          name === 'getComputedStyle' ? window.getComputedStyle.bind(window) : (window as never)[name],
        );
        const run = new Function(...names, `return (${String(params.functionDeclaration)})`)(...scope);
        // The insert call needs a text write the fake page does not have: this one only records that it was reached.
        const proto = (window as never as { Document: { prototype: object } }).Document.prototype;
        const saved = ['execCommand', 'queryCommandSupported'].map(
          key => [key, Object.getOwnPropertyDescriptor(proto, key)] as const,
        );
        Object.defineProperty(proto, 'execCommand', { value: () => true, configurable: true, writable: true });
        Object.defineProperty(proto, 'queryCommandSupported', {
          value: () => true,
          configurable: true,
          writable: true,
        });
        try {
          return {
            result: {
              value: run.call(
                field,
                window.document,
                ORIGIN,
                ...(options.insert === undefined ? [] : [options.insert]),
              ),
            },
          };
        } finally {
          for (const [key, descriptor] of saved)
            if (descriptor !== undefined) Object.defineProperty(proto, key, descriptor);
            else Reflect.deleteProperty(proto, key);
        }
      }
      return await send(method, params);
    };
    const result = await bound?.perform(session, trusted, options.insert);
    return {
      result: String(result),
      seen,
      methodAfter: methodOf(),
      navigations: submitted.filter(event => !event.defaultPrevented).length,
    };
  } finally {
    release();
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

it('a method-less form only submits through the page handler: nobody handled it is refused with nothing sent (real Chrome proves the stopped one)', async () => {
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
});

const SHADOWABLE = [
  'method',
  'elements',
  'action',
  'target',
  'requestSubmit',
  'hasAttribute',
  'getAttribute',
  'setAttribute',
  'removeAttribute',
  'ownerDocument',
  'isConnected',
  'contains',
  'submit',
] as const;

it('a control named like a form property hides nothing the submit relies on: a stated GET is refused and an unhandled method-less form sends nothing', async () => {
  for (const name of SHADOWABLE) {
    const control = `<input name="${name}" value="x">`;
    const stated = await submit(form(`${control}<button id="go">Save</button>`, 'method="get"'), {
      handler: 'handle',
      shadow: name,
    });
    expect([name, 'stated GET', stated.result, stated.seen, stated.navigations]).toEqual([
      name,
      'stated GET',
      'refused',
      [],
      0,
    ]);
    const unhandled = await submit(form(`${control}<button id="go">Save</button>`), { shadow: name });
    // Nothing may go out. The page-side evidence read may itself stop on a hidden method (refused), which is fail-safe.
    expect([
      name,
      'unhandled',
      ['uncertain', 'refused'].includes(unhandled.result),
      unhandled.methodAfter,
      unhandled.navigations,
    ]).toEqual([name, 'unhandled', true, null, 0]);
  }
});

it('the disabled button is judged only in the submit call: the insert before it goes ahead (Save enabled once the boxes are filled)', async () => {
  const markup = form('<button id="go" disabled>Save</button>', 'method="post"');
  expect((await submit(markup, { insert: 'fixture-value', handler: 'handle' })).result).toBe('acted');
  expect((await submit(markup, { handler: 'handle' })).result).toBe('refused');
});
