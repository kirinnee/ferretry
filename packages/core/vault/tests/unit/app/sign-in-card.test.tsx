/**
 * The owner's sign-in card (docs/input-requests.md, "A sign-in is one request"), driven through the real card over a recording
 * client. Every address, name and value here is made up (`example.com`, `fake-secret-000`). The rules it holds are the card rules,
 * part 1: the address in full, a lock only at https, one amber box with two sentences when a step goes wrong, a phone's number,
 * Stop that asks nothing and says what was typed, and a Save question that never needs an answer to the code's source.
 */
import { describe, expect, it } from 'bun:test';
import { InputCard } from '../../../app/features/input/input-card.tsx';
import { InputRequestSchema, unpadInputValue } from '../../../contract/index.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { interact, mount, must } from '../../support/app/dom.ts';
import { FAKE_VALUE, recordingClient, REQUEST_ID, terminalRequest } from '../../support/app/input-fixtures.ts';

const NOW = Date.parse('2026-12-27T00:00:00.000Z');
const SOON = '2026-12-27T00:10:00.000Z';
const START = 'https://login.example.com';
const SITE = 'https://app.example.com';
const SAVE_ROUTE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/save';

type Step = {
  origin: string;
  kind: string;
  state: 'done' | 'now' | 'next';
  problem?: 'refused' | 'too_old' | 'saved_unusable';
};

const FIELDS = {
  username: { id: 'username', label: 'Username', sensitivity: 'plain' },
  password: { id: 'password', label: 'Password', sensitivity: 'secret' },
  code: { id: 'code', label: 'Code', sensitivity: 'secret' },
} as const;

function signIn(
  card: Record<string, unknown>,
  asked: readonly (keyof typeof FIELDS)[] = [],
  patch: Record<string, unknown> = {},
) {
  return InputRequestSchema.parse({
    ...terminalRequest(),
    target: { kind: 'sign-in', key: 'run' },
    prompt: 'Sign in',
    observed: undefined,
    fields: asked.length === 0 ? [FIELDS.password] : asked.map(id => FIELDS[id]),
    signIn: { start: START, mode: 'steps', phase: 'ask', steps: [], ...card },
    ...patch,
  });
}

const asking = (kind: 'username' | 'password' | 'code', steps?: Step[], extra: Record<string, unknown> = {}) =>
  signIn(
    {
      phase: 'ask',
      steps: steps ?? [{ origin: START, kind, state: 'now' }],
      ...extra,
    },
    [kind],
  );

const q = <T extends Element>(root: ParentNode, selector: string): T => must(root.querySelector<T>(selector), selector);
const text = (root: ParentNode, selector: string): string => (q(root, selector).textContent ?? '').trim();
const has = (root: ParentNode, selector: string): boolean => root.querySelector(selector) !== null;

async function card(request = asking('password'), options: { answer?: (route: string) => unknown; now?: number } = {}) {
  const rig = recordingClient(async route => {
    const custom = options.answer?.(route);
    if (custom !== undefined) return custom;
    if (route.endsWith('/deliver'))
      return { id: REQUEST_ID, deliveryId: '123e4567-e89b-42d3-a456-426614174000', state: 'pending', submitted: false };
    if (route.endsWith('/save')) return { saved: true, sentence: 'Saved as "Example".' };
    return {};
  });
  const done: string[] = [];
  let refreshes = 0;
  const held: { holding: boolean; settled?: string }[] = [];
  const element = (next: typeof request) => (
    <InputCard
      client={rig.client}
      now={options.now ?? NOW}
      onDone={() => done.push('done')}
      onRefresh={() => {
        refreshes += 1;
      }}
      onHold={(holding, settled) => held.push(settled === undefined ? { holding } : { holding, settled })}
      request={next}
    />
  );
  const mounted = await mount(element(request));
  await settle();
  const again = async (next: typeof request) => {
    await mounted.render(element(next));
    await settle();
  };
  return { ...rig, mounted, root: mounted.container, done, held, again, refreshed: () => refreshes };
}

describe('the sign-in card: the address', () => {
  it('should show a long address in full, in the head and at the field, never cut and never with dots', async () => {
    const long = 'https://a-very-long-name-for-a-single-sign-in-host-that-goes-on.accounts.example.com';
    const { root } = await card(
      asking('password', [{ origin: long, kind: 'password', state: 'now' }], { start: long }),
    );
    const full = 'a-very-long-name-for-a-single-sign-in-host-that-goes-on.accounts.example.com';

    const heads = root.querySelectorAll(`[data-sign-in-address-text="${full}"]`);
    expect(heads.length).toBe(2);
    for (const each of heads) {
      expect((each.textContent ?? '').replaceAll(' ', '')).toBe(full);
      expect(each.textContent).not.toContain('…');
      expect(each.textContent).not.toContain('...');
    }
    // A part longer than a line may break; the whole address then stands once more, below, in one piece.
    // An address stands ONCE: no grey copy of it, however long a part is (a grey line is only the xn-- form).
    expect(has(root, '[data-sign-in-address-again]')).toBe(false);
    expect(has(root, '[data-sign-in-ascii]')).toBe(false);
    expect(root.textContent?.split(full).length).toBe(3);
    // A part is a part: the break points are after a dot, so the parts are the labels with their dot.
    const parts = [...q(root, '[data-sign-in-address-text]').children].map(part => part.textContent);
    expect(parts.at(-1)).toBe('com');
    expect(parts.at(-2)).toBe('example.');
  });

  it('should show a lock only at https, and "not encrypted" in amber for http on this computer, with its port', async () => {
    const secure = await card();
    expect(has(secure.root, '[data-sign-in-lock]')).toBe(true);
    expect(has(secure.root, '[data-sign-in-not-encrypted]')).toBe(false);

    const local = 'http://localhost:3000';
    const plain = await card(asking('password', [{ origin: local, kind: 'password', state: 'now' }], { start: local }));
    expect(has(plain.root, '[data-sign-in-lock]')).toBe(false);
    expect(text(plain.root, '[data-sign-in-not-encrypted]')).toBe('not encrypted');
    expect(q(plain.root, '[data-sign-in-not-encrypted]').className).toContain('text-warn');
    // A port that is not the usual one belongs to the address.
    expect(q(plain.root, '[data-sign-in-address-text]').getAttribute('data-sign-in-address-text')).toBe(
      'localhost:3000',
    );
  });

  it('should show a name with foreign letters, and its xn-- form on a line of its own', async () => {
    const idn = 'https://xn--bcher-kva.example.com';
    const { root } = await card(asking('password', [{ origin: idn, kind: 'password', state: 'now' }], { start: idn }));
    expect(q(root, '[data-sign-in-address-text]').getAttribute('data-sign-in-address-text')).toBe('bücher.example.com');
    expect(text(root, '[data-sign-in-ascii]')).toBe('xn--bcher-kva.example.com');
    // The only sign of a look-alike address stands CLEAR, never grey.
    expect(q(root, '[data-sign-in-ascii]').className).toContain('text-fg');
    expect(q(root, '[data-sign-in-ascii]').className).not.toContain('text-muted');
  });
});

describe('the sign-in card: the words under a field', () => {
  it('should say the ferret never sees a password or a code, and say nothing under a username', async () => {
    const user = await card(asking('username'));
    expect(has(user.root, '[data-sign-in-never-sees]')).toBe(false);

    const pass = await card(asking('password'), { now: NOW });
    expect(text(pass.root, '[data-sign-in-never-sees]')).toBe('The ferret never sees your password.');

    const code = await card(asking('code'));
    expect(text(code.root, '[data-sign-in-never-sees]')).toBe('The ferret never sees your code.');
  });

  it("should name the ferret in those lines when the page names it, and keep the head's step line", async () => {
    const rig = recordingClient(async () => ({}));
    const mounted = await mount(
      <InputCard
        agentName="Hadi"
        client={rig.client}
        now={NOW}
        onDone={() => undefined}
        request={asking('password')}
      />,
    );
    await settle();
    expect(text(mounted.container, '[data-sign-in-never-sees]')).toBe('Hadi never sees your password.');
    expect(text(mounted.container, '[data-sign-in-step]')).toBe('Step 1: password');
  });
});

describe('the sign-in card: a step that goes wrong', () => {
  it('should say two sentences in one amber box when the site did not take the password', async () => {
    const request = asking('password', [{ origin: START, kind: 'password', state: 'now', problem: 'refused' }]);
    const { root } = await card(request);
    expect(text(root, '[data-sign-in-wrong]')).toBe('The site did not take the password. Type it again.');
    expect(root.querySelectorAll('[data-sign-in-wrong]').length).toBe(1);
    expect(q(root, '[data-sign-in-wrong]').className).toContain('bg-warn-bg');
  });

  it('should say a code was too old, and ask for a new one', async () => {
    const request = asking('code', [{ origin: START, kind: 'code', state: 'now', problem: 'too_old' }]);
    const { root } = await card(request);
    expect(text(root, '[data-sign-in-wrong]')).toBe('This code was too old. Type a new one.');
  });

  it('should say the site has changed and that nothing more was typed, when the kept way no longer fits', async () => {
    const { root } = await card(asking('username', undefined, { changed: true }));
    expect(text(root, '[data-sign-in-wrong]')).toBe(
      'The site has changed. Ferretry asks step by step now. Nothing more was typed.',
    );
  });

  it('should show no box when nothing went wrong', async () => {
    const { root } = await card();
    expect(has(root, '[data-sign-in-wrong]')).toBe(false);
  });
});

describe("the sign-in card: the phone and a person's step", () => {
  const phone = (extra: Record<string, unknown> = {}) =>
    signIn({
      phase: 'person',
      steps: [
        { origin: START, kind: 'password', state: 'done' },
        { origin: START, kind: 'phone', state: 'now' },
      ],
      ...extra,
    });

  it('should show the number large and where to pick it, and no box to type in', async () => {
    const { root } = await card(phone({ number: '47' }));
    expect(text(root, '[data-sign-in-phone]')).toContain('Approve on your phone');
    expect(text(root, '[data-sign-in-number]')).toBe('47');
    expect(q(root, '[data-sign-in-number]').className).toContain('text-[44px]');
    expect(text(root, '[data-sign-in-phone]')).toContain('Pick this number there.');
    expect(has(root, 'input')).toBe(false);
    expect(has(root, '[data-input-send]')).toBe(false);
    expect(has(root, '[data-input-cancel]')).toBe(true);
  });

  it('should show no number when the site showed none, and say what to do', async () => {
    const { root } = await card(phone());
    expect(has(root, '[data-sign-in-number]')).toBe(false);
    expect(text(root, '[data-sign-in-phone]')).toContain('Approve on your phone');
    expect(text(root, '[data-sign-in-phone]')).toContain('Open the notice on your phone and approve it.');
    expect(text(root, '[data-sign-in-phone]')).not.toContain('Pick this number');
  });

  it("should say a person's step is theirs, with nothing to type and nothing to send", async () => {
    const request = signIn({
      phase: 'person',
      steps: [
        { origin: START, kind: 'password', state: 'done' },
        { origin: START, kind: 'person', state: 'now' },
      ],
    });
    const { root } = await card(request);
    expect(text(root, '[data-sign-in-person]')).toContain('This step is yours');
    expect(has(root, 'input')).toBe(false);
    expect(has(root, '[data-input-send]')).toBe(false);
    expect(has(root, '[data-sign-in-phone]')).toBe(false);
  });
});

describe('the sign-in card: the steps', () => {
  it('should say a sent step "sent, the site went on", keep the head, and show the next step asleep', async () => {
    const request = signIn(
      {
        steps: [
          { origin: START, kind: 'username', state: 'done' },
          { origin: START, kind: 'password', state: 'now' },
          { origin: SITE, kind: 'code', state: 'next' },
        ],
      },
      ['password'],
    );
    const { root } = await card(request);
    expect(text(root, '[data-sign-in-row="done"] [data-sign-in-row-state]')).toBe('sent, the site went on');
    expect(root.textContent).not.toContain('taken');
    expect(text(root, '[data-sign-in-row="next"]')).toBe('Code: the site sends it after your password.');
    // A step that was sent needs no address, and the one that sleeps names none until it wakes.
    expect(has(q(root, '[data-sign-in-row="done"]'), '[data-sign-in-address]')).toBe(false);
    expect(has(q(root, '[data-sign-in-row="next"]'), '[data-sign-in-address]')).toBe(false);
    expect(text(root, '[data-sign-in-step]')).toBe('Step 2: password');
    expect(text(root, '[data-sign-in-head]')).toContain('Sign in to');
  });
});

describe('the sign-in card: what stands where', () => {
  const steps = [
    { origin: START, kind: 'username', state: 'done' },
    { origin: START, kind: 'password', state: 'now' },
    { origin: SITE, kind: 'code', state: 'next' },
  ];
  const asked = () => signIn({ steps }, ['password']);

  it('should put the sleeping code as ONE quiet line under Send, with the sentence of the box and Send together above it', async () => {
    const { root } = await card(asked());
    const sleeps = q(root, '[data-sign-in-row="next"]');
    const send = q(root, '[data-input-send]');
    const sees = q(root, '[data-sign-in-never-sees]');
    expect(root.querySelectorAll('[data-sign-in-row="next"]').length).toBe(1);
    // document order: the box's sentence, then Send, then the sleeping line
    expect(sees.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(send.compareDocumentPosition(sleeps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sleeps.textContent).toBe('Code: the site sends it after your password.');
  });

  it('should draw no address on a step that was done, one at the head and one at the box one types into', async () => {
    const { root } = await card(asked());
    expect(root.querySelectorAll('[data-sign-in-address-text]').length).toBe(2);
    expect(has(q(root, '[data-sign-in-row="done"]'), '[data-sign-in-address-text]')).toBe(false);
  });

  it('should show the shared spinner on the step that runs, and draw no turning ring of its own', async () => {
    const { root } = await card(
      signIn({ phase: 'typing', steps: [{ origin: START, kind: 'password', state: 'now' }] }, []),
    );
    expect(has(q(root, '[data-sign-in-row="now"]'), '[data-spinner]')).toBe(true);
    expect(root.innerHTML).not.toContain('animate-spin');
  });

  it('should put the address under BOTH rows of the Save question, so both stand in one place', async () => {
    const { root } = await card(saving({}));
    const rows = [...root.querySelectorAll('[data-sign-in-use]')].filter(row =>
      row.querySelector('[data-sign-in-address]'),
    );
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (const row of rows) expect(row.className).toContain('flex-col');
  });

  it('should write the head in the size of the field when one part of the address is long, and bigger when none is', async () => {
    const long = 'https://a-very-long-name-for-a-made-up-service-host.example.com';
    const wide = await card(asking('password', [{ origin: long, kind: 'password', state: 'now' }], { start: long }));
    const head = wide.root.querySelectorAll('[data-sign-in-address]')[0] as HTMLElement;
    expect(head.firstElementChild?.className).toContain('text-meta');
    const ordinary = await card(asked());
    const small = ordinary.root.querySelectorAll('[data-sign-in-address]')[0] as HTMLElement;
    expect(small.firstElementChild?.className).toContain('text-ui');
  });

  it('should write the three quiet lines of the Save question in one size, six pixels apart, in one block', async () => {
    const { root } = await card(saving({ pressed: 'Not now', landed: SITE }));
    const block = q(root, '[data-sign-in-save-lines]');
    expect(block.className).toContain('gap-[6px]');
    const lines = [...block.children];
    expect(lines.length).toBe(3);
    for (const line of lines) expect(line.className).toContain('text-[14px]');
    for (const line of lines) expect(line.className).toContain('lg:text-[13px]');
  });

  it('should show the amber box only while the question is asked, and not while the new value is being typed', async () => {
    const refused = [{ origin: START, kind: 'password', state: 'now', problem: 'refused' }];
    const asked = await card(signIn({ phase: 'ask', steps: refused }, ['password']));
    expect(has(asked.root, '[data-sign-in-wrong]')).toBe(true);
    const typing = await card(signIn({ phase: 'typing', steps: refused }, []));
    expect(has(typing.root, '[data-sign-in-wrong]')).toBe(false);
  });

  it('should keep Stop and Send (Not now and Save) at the foot of the scrolling part, on the card ground', async () => {
    const ask = await card(asked());
    const pair = q(ask.root, '[data-input-cancel]').parentElement as HTMLElement;
    for (const word of ['sticky', 'bottom-0', 'bg-surface']) expect(pair.className).toContain(word);
    const save = await card(saving({}));
    const saved = q(save.root, '[data-sign-in-not-now]').parentElement as HTMLElement;
    for (const word of ['sticky', 'bottom-0', 'bg-surface']) expect(saved.className).toContain(word);
  });

  it('should put a real space between the address and "not encrypted"', async () => {
    const plain = 'http://localhost:3000';
    const { root } = await card(
      asking('password', [{ origin: plain, kind: 'password', state: 'now' }], { start: plain }),
    );
    expect(text(root, '[data-sign-in-address]')).toContain('localhost:3000 not encrypted');
  });

  it('should keep the lock in the first part of the address, in front of the first letter', async () => {
    const { root } = await card(asked());
    const first = q(root, '[data-sign-in-address-text]').firstElementChild;
    expect(first?.querySelector('[data-sign-in-lock]')).not.toBeNull();
    expect(first?.textContent).toBe('login.');
  });

  it('should draw its own ground and border when it is not inside an ask, and none when it is', async () => {
    const { root } = await card(asked());
    expect(q(root, '[data-sign-in-card]').className).toContain('kt-panel');
    const rig = recordingClient(async () => ({}));
    const inside = await mount(
      <InputCard client={rig.client} embedded now={NOW} onDone={() => undefined} request={asked()} />,
    );
    await settle();
    expect(q(inside.container, '[data-sign-in-card]').className).not.toContain('kt-panel');
  });

  it('should give Stop and Send half the width each on a phone, and the same to Not now and Save', async () => {
    const { root } = await card(asked());
    const row = q(root, '[data-input-cancel]').parentElement;
    expect(row?.className).toContain('grid-cols-2');
    expect(q(root, '[data-input-cancel]').className).toContain('w-full');
    expect(q(root, '[data-input-send]').className).toContain('w-full');
    const save = await card(saving({}));
    expect(q(save.root, '[data-sign-in-not-now]').parentElement?.className).toContain('grid-cols-2');
    expect(q(save.root, '[data-sign-in-save-button]').className).toContain('w-full');
  });

  it('should write the first sentence of the amber box stronger, with the warning sign in front', async () => {
    const wrongRequest = signIn({ steps: [{ origin: START, kind: 'password', state: 'now', problem: 'refused' }] }, [
      'password',
    ]);
    const { root } = await card(wrongRequest);
    const box = q(root, '[data-sign-in-wrong]');
    expect(box.firstElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(text(box, 'strong')).toBe('The site did not take the password.');
    expect(q(box, 'strong').className).toContain('650');
  });

  it('should write "A ferret pressed" and "You landed on" quiet, directly under the line of the addresses', async () => {
    const { root } = await card(saving({ pressed: 'Not now', landed: SITE }));
    const only = q(root, '[data-sign-in-save-only]');
    const pressed = q(root, '[data-sign-in-pressed]');
    const landed = q(root, '[data-sign-in-landed]');
    expect(only.nextElementSibling).toBe(pressed);
    expect(pressed.nextElementSibling).toBe(landed);
    for (const line of [pressed, landed]) expect(line.className).toContain('text-[14px]');
  });
});

describe('the sign-in card: Send keeps the value where it is typed', () => {
  it('should send the typed value padded, tied to the card seen, then empty the box', async () => {
    const request = asking('password');
    const { root, calls } = await card(request);
    const box = q<HTMLInputElement>(root, 'input[data-input-field="password"]');
    expect(box.type).toBe('password');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(true);

    await typeInto(box, FAKE_VALUE);
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(false);
    await click(q(root, '[data-input-send]'));
    await settle();

    const deliver = calls.find(call => call.route.endsWith('/deliver'));
    const body = deliver?.init?.body as {
      deliveryId: string;
      observedDigest: string;
      submit: boolean;
      fields: { field: string; padded: string }[];
    };
    expect(body.observedDigest).toBe(request.observedDigest ?? '');
    expect(body.submit).toBe(false);
    expect(body.fields.map(f => f.field)).toEqual(['password']);
    expect(unpadInputValue(body.fields[0]?.padded ?? '')).toBe(FAKE_VALUE);
    expect(box.value).toBe('');
    expect(root.textContent).not.toContain(FAKE_VALUE);
  });

  it('should keep a half typed value of the same field when the card is drawn again for a new step', async () => {
    const { root, again } = await card(asking('username'));
    const before = q<HTMLInputElement>(root, 'input[data-input-field="username"]');
    await typeInto(before, 'half-typed');

    // The daemon moved on: a new digest, one more row, the same box still asked.
    const next = asking(
      'username',
      [
        { origin: START, kind: 'username', state: 'now' },
        { origin: SITE, kind: 'password', state: 'next' },
      ],
      {},
    );
    await again(InputRequestSchema.parse({ ...next, observedDigest: 'd'.repeat(64) }));

    const after = q<HTMLInputElement>(root, 'input[data-input-field="username"]');
    expect(after).toBe(before);
    expect(after.value).toBe('half-typed');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(false);
  });

  it('should put what was typed back into its box when the daemon refused the send', async () => {
    const { root, held } = await card(asking('password'), {
      answer: route => {
        if (route.endsWith('/deliver'))
          throw Object.assign(new Error('the daemon refused'), { status: 409, code: 'target_changed' });
        return undefined;
      },
    });
    const box = q<HTMLInputElement>(root, 'input[data-input-field="password"]');
    await typeInto(box, FAKE_VALUE);
    await click(q(root, '[data-input-send]'));
    await settle();

    expect(box.value).toBe(FAKE_VALUE);
    expect(has(root, '[data-input-failure]')).toBe(true);
    expect(root.textContent).not.toContain(FAKE_VALUE);
    expect(held.at(-1)?.holding).toBe(false);
  });

  it('should empty what was typed when the page goes to the background, and say so', async () => {
    const { root } = await card(asking('password'));
    const box = q<HTMLInputElement>(root, 'input[data-input-field="password"]');
    await typeInto(box, FAKE_VALUE);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    try {
      await interact(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
    }
    expect(box.value).toBe('');
    expect(has(root, '[data-sign-in-emptied]')).toBe(true);
  });

  it('should show and hide a password with the eye, and give the code box a one-time-code hint', async () => {
    const { root } = await card(asking('password'));
    const box = q<HTMLInputElement>(root, 'input[data-input-field="password"]');
    await click(q(root, 'button[aria-label="Show the password"]'));
    expect(box.type).toBe('text');
    await click(q(root, 'button[aria-label="Hide the password"]'));
    expect(box.type).toBe('password');

    const code = await card(asking('code'));
    const field = q<HTMLInputElement>(code.root, 'input[data-input-field="code"]');
    expect(field.getAttribute('autocomplete')).toBe('one-time-code');
    expect(field.getAttribute('inputmode')).toBe('numeric');
  });
});

describe('the sign-in card: Stop', () => {
  it('should ask nothing, call cancel once and say what was already typed', async () => {
    const request = signIn(
      {
        steps: [
          { origin: START, kind: 'username', state: 'done' },
          { origin: START, kind: 'password', state: 'now' },
        ],
      },
      ['password'],
    );
    const { root, calls, held, done } = await card(request);
    const box = q<HTMLInputElement>(root, 'input[data-input-field="password"]');
    await typeInto(box, FAKE_VALUE);
    await click(q(root, '[data-input-cancel]'));
    await settle();

    expect(calls.filter(call => call.route.endsWith('/cancel')).length).toBe(1);
    expect(held.at(-1)).toEqual({
      holding: false,
      settled: 'Stopped. Your username was typed there; the password was not.',
    });
    expect(done).toEqual(['done']);
    expect(box.value).toBe('');
  });

  it('should say nothing was typed when Stop comes at the first step', async () => {
    const { root, held } = await card(asking('username'));
    await click(q(root, '[data-input-cancel]'));
    await settle();
    expect(held.at(-1)?.settled).toBe('Stopped. Nothing was typed.');
  });
});

const SAVE = {
  uses: [
    { role: 'username', origin: START },
    { role: 'password', origin: START },
  ],
  name: 'Example',
  username: 'sam@example.com',
  askCodeFrom: false,
  until: SOON,
};

const saving = (save: Record<string, unknown>, steps?: Step[]) =>
  signIn(
    {
      phase: 'save',
      steps: steps ?? [{ origin: START, kind: 'login', state: 'done' }],
      save: { ...SAVE, ...save },
    },
    ['password'],
  );

describe('the sign-in card: what did not work is said', () => {
  it('should say that the save failed and offer only Close, which keeps nothing', async () => {
    const { root, calls } = await card(saving({ failed: true }));
    expect(text(root, '[data-sign-in-save-failed]')).toContain(
      'You are signed in, but Ferretry could not save the account. Nothing was saved.',
    );
    expect(has(root, '[data-sign-in-save-button]')).toBe(false);
    expect(has(root, '[data-sign-in-save-name]')).toBe(false);
    expect(q(root, '[data-sign-in-not-now]').textContent).toBe('Close');
    await click(q(root, '[data-sign-in-not-now]'));
    await settle();
    expect(calls.find(call => call.route === SAVE_ROUTE)?.init?.body).toEqual({ choice: 'not_now' });
  });

  it('should say why the boxes stand there when the saved account could not be used', async () => {
    const step: Step = { origin: START, kind: 'password', state: 'now', problem: 'saved_unusable' };
    const { root } = await card(signIn({ steps: [step] }, ['password']));
    expect(text(root, '[data-sign-in-wrong]')).toBe('The saved account could not be used here. Type it yourself.');
    expect(has(root, 'input[data-input-field="password"]')).toBe(true);
  });
});

describe('the sign-in card: the Save question', () => {
  it('should sit on the same card, ask the question, and name each address in full with its check mark', async () => {
    const { root } = await card(saving({}));
    expect(has(root, '[data-sign-in-card]')).toBe(true);
    expect(root.querySelectorAll('[data-sign-in-card]').length).toBe(1);
    expect(text(root, '[data-sign-in-save]')).toContain('Save this account to sign in faster next time?');
    expect(q<HTMLInputElement>(root, '[data-sign-in-save-name]').value).toBe('Example');
    expect(has(root, 'input[data-input-field]')).toBe(false);
    const rows = [...root.querySelectorAll('[data-sign-in-use]')];
    expect(rows.map(row => row.getAttribute('data-sign-in-use'))).toEqual(['username', 'password']);
    for (const row of rows) {
      expect(row.textContent).toContain('✓');
      expect(row.querySelector('[data-sign-in-address-text="login.example.com"]')).not.toBeNull();
    }
    expect(text(root, '[data-sign-in-save-only]')).toBe('Only used at these addresses, and only after your press.');
    expect(text(root, '[data-sign-in-save-quiet]')).toBe(
      'Ferretry remembers the steps of this site, never what you typed.',
    );
    expect(text(root, '[data-sign-in-step]')).toBe('Signed in');
    expect(root.textContent).not.toContain('Code: ');
    // The steps that were done are gone at the question: "Signed in", then the question.
    expect(has(root, '[data-sign-in-row]')).toBe(false);
  });

  it('should name two different addresses when the site asked for the username and the password on two', async () => {
    const second = 'https://auth.example.com';
    const { root } = await card(
      saving({
        uses: [
          { role: 'username', origin: START },
          { role: 'password', origin: second },
        ],
      }),
    );
    expect(has(q(root, '[data-sign-in-use="username"]'), '[data-sign-in-address-text="login.example.com"]')).toBe(true);
    expect(has(q(root, '[data-sign-in-use="password"]'), '[data-sign-in-address-text="auth.example.com"]')).toBe(true);
  });

  it("should draw what stands in the uses when the sign-in was not one site: the password's address for both values", async () => {
    const second = 'https://auth.other.example.net';
    const { root } = await card(
      saving({
        uses: [
          { role: 'username', origin: second },
          { role: 'password', origin: second },
        ],
      }),
    );
    for (const role of ['username', 'password'])
      expect(has(q(root, `[data-sign-in-use="${role}"]`), '[data-sign-in-address-text="auth.other.example.net"]')).toBe(
        true,
      );
    expect(root.querySelector('[data-sign-in-use] [data-sign-in-address-text="login.example.com"]')).toBeNull();
  });

  it('should show every sentence the Save answer comes with, as it comes', async () => {
    for (const sentence of ['The password of Example was changed.', 'Saved, but only for shop.example.']) {
      const { root, held } = await card(saving({}), {
        answer: route => (route === SAVE_ROUTE ? { saved: true, sentence } : undefined),
      });
      await click(q(root, '[data-sign-in-save-button]'));
      await settle();
      expect(held.at(-1)).toEqual({ holding: false, settled: sentence });
    }
  });

  it('should show one line for one address, and a code only when there was one', async () => {
    const oneUse = await card(saving({ uses: [{ role: 'password', origin: START }], username: undefined }));
    expect(oneUse.root.querySelectorAll('[data-sign-in-use]').length).toBe(1);

    const withCode = await card(
      saving({}, [
        { origin: START, kind: 'login', state: 'done' },
        { origin: SITE, kind: 'code', state: 'done' },
      ]),
    );
    expect(text(withCode.root, '[data-sign-in-use="code"]')).toBe('Code: asked each time');
  });

  it('should say a pressed button as plain text with its own words, and as "a button" when it had none', async () => {
    const named = await card(saving({ pressed: 'Not now' }));
    expect(text(named.root, '[data-sign-in-pressed]')).toBe('A ferret pressed "Not now" after your password.');
    expect(has(named.root, '[data-sign-in-pressed] *')).toBe(false);

    const bare = await card(saving({ pressed: true }));
    expect(text(bare.root, '[data-sign-in-pressed]')).toBe('A ferret pressed a button after your password.');

    const none = await card(saving({}));
    expect(has(none.root, '[data-sign-in-pressed]')).toBe(false);
  });

  it('should say where the person landed only when it is not where the sign-in began', async () => {
    const landed = await card(saving({ landed: SITE }));
    expect(text(landed.root, '[data-sign-in-landed]')).toBe('You landed on app.example.com.');
    const stayed = await card(saving({}));
    expect(has(stayed.root, '[data-sign-in-landed]')).toBe(false);
  });

  it('should ask where the code came from with nothing chosen, and save all the same when the owner did not answer', async () => {
    const { root, calls, held } = await card(saving({ askCodeFrom: true }));
    expect(text(root, '[data-sign-in-code-from]')).toContain('Where did the code come from?');
    const choices = [...root.querySelectorAll('[data-sign-in-code-from-choice]')];
    expect(choices.map(choice => choice.textContent)).toEqual(['App', 'Email', 'SMS']);
    for (const choice of choices) expect(choice.getAttribute('aria-checked')).toBe('false');

    await click(q(root, '[data-sign-in-save-button]'));
    await settle();

    const save = calls.find(call => call.route === SAVE_ROUTE);
    expect(save?.init?.body).toEqual({ choice: 'save', name: 'Example' });
    expect(held.at(-1)).toEqual({ holding: false, settled: 'Saved as "Example".' });
  });

  it('should send the source the owner picked, and the name the owner changed', async () => {
    const { root, calls } = await card(saving({ askCodeFrom: true }));
    await click(q(root, '[data-sign-in-code-from-choice="email"]'));
    expect(q(root, '[data-sign-in-code-from-choice="email"]').getAttribute('aria-checked')).toBe('true');
    await typeInto(q(root, '[data-sign-in-save-name]'), 'Work account');
    await click(q(root, '[data-sign-in-save-button]'));
    await settle();
    expect(calls.find(call => call.route === SAVE_ROUTE)?.init?.body).toEqual({
      choice: 'save',
      name: 'Work account',
      codeFrom: 'email',
    });
  });

  it('should not ask where the code came from when nobody has to say', async () => {
    const { root } = await card(saving({ askCodeFrom: false }));
    expect(has(root, '[data-sign-in-code-from]')).toBe(false);
  });

  it('should save nothing on "Not now", and say so', async () => {
    const { root, calls, held } = await card(saving({}), {
      answer: route => (route === SAVE_ROUTE ? { saved: false, sentence: 'Nothing was saved.' } : undefined),
    });
    await click(q(root, '[data-sign-in-not-now]'));
    await settle();
    expect(calls.find(call => call.route === SAVE_ROUTE)?.init?.body).toEqual({ choice: 'not_now' });
    expect(held.at(-1)?.settled).toBe('Nothing was saved.');
  });

  for (const [button, choice] of [
    ['[data-sign-in-not-now]', 'not_now'],
    ['[data-sign-in-save-button]', 'save'],
  ] as const)
    it(`should take the question and both buttons away the moment the answer ("${choice}") is taken, and keep only what came of it`, async () => {
      const { root, calls, done } = await card(saving({}), {
        answer: route =>
          route === SAVE_ROUTE ? { saved: choice === 'save', sentence: 'What came of it.' } : undefined,
      });
      await click(q(root, button));
      await settle();
      expect(calls.some(call => call.route === SAVE_ROUTE)).toBe(true);
      expect(done).toEqual(['done']);
      expect(has(root, '[data-sign-in-save]')).toBe(false);
      expect(has(root, '[data-sign-in-save-button]')).toBe(false);
      expect(has(root, '[data-sign-in-not-now]')).toBe(false);
      expect(text(root, '[data-sign-in-save-answered]')).toBe('What came of it.');
    });

  it('should keep the window on a Save that did not go through: nothing answered, the card read again', async () => {
    const { root, done, refreshed } = await card(saving({}), {
      answer: route => (route === SAVE_ROUTE ? { saved: false, sentence: 'It was not saved.' } : undefined),
    });
    await click(q(root, '[data-sign-in-save-button]'));
    await settle();
    expect(done).toEqual([]);
    expect(refreshed()).toBe(1);
    expect(has(root, '[data-sign-in-save-answered]')).toBe(false);
  });

  it('should mark the name it brought itself, and not the one the owner typed', async () => {
    const { root } = await card(saving({}));
    expect(has(root, '[data-sign-in-save-name][data-request-prefilled]')).toBe(true);
    await typeInto(q(root, '[data-sign-in-save-name]'), 'Work account');
    expect(has(root, '[data-sign-in-save-name][data-request-prefilled]')).toBe(false);
  });

  it('should say it is too late when the time of the question is over, and offer no Save', async () => {
    const { root } = await card(saving({}), { now: Date.parse(SOON) + 1_000 });
    expect(text(root, '[data-sign-in-too-late]')).toBe('Too late: nothing was saved.');
    expect(has(root, '[data-sign-in-save-button]')).toBe(false);
    expect(has(root, '[data-sign-in-not-now]')).toBe(false);
  });

  it('should keep the Save question free of the Send and Stop buttons', async () => {
    const { root } = await card(saving({}));
    expect(has(root, '[data-input-send]')).toBe(false);
    expect(has(root, '[data-input-cancel]')).toBe(false);
  });
});

describe('the sign-in card: one card walked from the first step to the Save question', () => {
  const digest = (n: number) => String(n).repeat(64).slice(0, 64);
  const step = (
    kind: string,
    state: 'done' | 'now' | 'next',
    problem?: 'refused' | 'too_old' | 'saved_unusable',
  ): Step => ({
    origin: START,
    kind,
    state,
    ...(problem === undefined ? {} : { problem }),
  });
  const at = (n: number, card: Record<string, unknown>, asked: readonly ('username' | 'password' | 'code')[] = []) =>
    signIn(card, asked, { observedDigest: digest(n) });
  const focused = () => (document.activeElement as HTMLElement | null)?.getAttribute('data-input-field') ?? null;
  const boxes = (root: ParentNode) =>
    [...root.querySelectorAll('input[data-input-field]')].map(box => box.getAttribute('data-input-field'));
  /** The owner puts the cursor in a box of the card: from then on the card is theirs and a box that wakes up takes the focus. */
  const enter = async (box: Element | null): Promise<void> => {
    const target = must(box, 'a box') as HTMLElement;
    await interact(() => target.focus());
  };

  it('should hold one mounted card over every change the daemon makes, with nothing left over from the step before', async () => {
    let failNext = false;
    const { root, calls, again, held } = await card(
      at(1, { phase: 'ask', steps: [step('username', 'now')] }, ['username']),
      {
        answer: route => {
          if (route.endsWith('/deliver') && failNext) {
            failNext = false;
            throw Object.assign(new Error('the daemon refused'), { status: 409, code: 'target_changed' });
          }
          return undefined;
        },
      },
    );
    const user = q<HTMLInputElement>(root, 'input[data-input-field="username"]');
    expect(boxes(root)).toEqual(['username']);
    // The owner has not been in the card yet: nothing is taken from wherever they were.
    expect(focused()).toBe(null);
    await enter(user);
    expect(focused()).toBe('username');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(true);

    // 1. the username goes in; the daemon types it and the box is gone while it does.
    await typeInto(user, 'ada@example.com');
    await click(q(root, '[data-input-send]'));
    await settle();
    await again(at(2, { phase: 'typing', steps: [step('username', 'now')] }, ['username']));
    expect(boxes(root)).toEqual([]);
    expect(has(root, '[data-input-send]')).toBe(false);

    // 2. the password is asked; its box has the focus, the username box is gone; the owner shows it and types a wrong one.
    await again(at(3, { phase: 'ask', steps: [step('username', 'done'), step('password', 'now')] }, ['password']));
    expect(boxes(root)).toEqual(['password']);
    expect(focused()).toBe('password');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(true);
    await click(q(root, 'button[aria-label="Show the password"]'));
    expect(q<HTMLInputElement>(root, 'input[data-input-field="password"]').type).toBe('text');
    await typeInto(q(root, 'input[data-input-field="password"]'), 'wrong-one');
    await click(q(root, '[data-input-send]'));
    await settle();
    await again(at(4, { phase: 'typing', steps: [step('username', 'done'), step('password', 'now')] }, ['password']));

    // 3. refused: the same box again, empty, hidden again, focused, with the amber box; Send waits for a new value.
    await again(
      at(5, { phase: 'ask', steps: [step('username', 'done'), step('password', 'now', 'refused')] }, ['password']),
    );
    expect(text(root, '[data-sign-in-wrong]')).toBe('The site did not take the password. Type it again.');
    const again1 = q<HTMLInputElement>(root, 'input[data-input-field="password"]');
    expect(again1.value).toBe('');
    expect(again1.type).toBe('password');
    expect(focused()).toBe('password');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(true);
    await typeInto(again1, 'right-one');
    await click(q(root, '[data-input-send]'));
    await settle();
    await again(at(6, { phase: 'typing', steps: [step('username', 'done'), step('password', 'now')] }, ['password']));

    // 4. the code: the amber box of the step before is gone; the daemon refuses the first Send, and what was typed is put back.
    await again(at(7, { phase: 'ask', steps: [step('login', 'done'), step('code', 'now')] }, ['code']));
    expect(boxes(root)).toEqual(['code']);
    expect(has(root, '[data-sign-in-wrong]')).toBe(false);
    expect(focused()).toBe('code');
    failNext = true;
    await typeInto(q(root, 'input[data-input-field="code"]'), '123456');
    await click(q(root, '[data-input-send]'));
    await settle();
    expect(has(root, '[data-input-failure]')).toBe(true);
    expect(q<HTMLInputElement>(root, 'input[data-input-field="code"]').value).toBe('123456');
    expect(focused()).toBe('code');

    // 5. a person's step: no boxes, and nothing of the refusal stays on the card.
    await again(at(8, { phase: 'person', steps: [step('login', 'done'), step('person', 'now')] }));
    expect(boxes(root)).toEqual([]);
    expect(has(root, '[data-input-failure]')).toBe(false);
    expect(has(root, '[data-sign-in-emptied]')).toBe(false);

    // 6. back to the code: an empty box with the focus, not the value of a step that was left.
    await again(at(9, { phase: 'ask', steps: [step('login', 'done'), step('code', 'now')] }, ['code']));
    expect(q<HTMLInputElement>(root, 'input[data-input-field="code"]').value).toBe('');
    expect(focused()).toBe('code');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(true);

    // 7. the end: the Save question, with the name the daemon brings (the card was open since the first step), pressable at once.
    await again(
      at(10, {
        phase: 'save',
        steps: [step('login', 'done'), step('code', 'done')],
        save: { ...SAVE, askCodeFrom: true },
      }),
    );
    expect(boxes(root)).toEqual([]);
    expect(q<HTMLInputElement>(root, '[data-sign-in-save-name]').value).toBe('Example');
    expect(q<HTMLButtonElement>(root, '[data-sign-in-save-button]').disabled).toBe(false);
    for (const choice of root.querySelectorAll('[data-sign-in-code-from-choice]'))
      expect(choice.getAttribute('aria-checked')).toBe('false');
    await click(q(root, '[data-sign-in-save-button]'));
    await settle();
    expect(calls.find(call => call.route === SAVE_ROUTE)?.init?.body).toEqual({ choice: 'save', name: 'Example' });
    expect(held.at(-1)?.settled).toBe('Saved as "Example".');
  });

  it('should take the focus back to the box when the focus was lost and the same box is asked again', async () => {
    const { root, again } = await card(at(1, { phase: 'ask', steps: [step('password', 'now')] }, ['password']));
    await enter(q(root, 'input[data-input-field="password"]'));
    expect(focused()).toBe('password');
    // A browser drops the focus of a box that was disabled while its value was on its way.
    (document.activeElement as HTMLElement).blur();
    expect(focused()).toBe(null);
    await again(at(2, { phase: 'ask', steps: [step('password', 'now', 'refused')] }, ['password']));
    expect(boxes(root)).toEqual(['password']);
    expect(focused()).toBe('password');
  });

  it('should leave its box empty and take no focus when a window opens over an input the owner is typing in', async () => {
    // An editor of another kind than a plain input (a chat composer, a code editor): the owner is typing in it.
    const elsewhere = document.createElement('div');
    elsewhere.setAttribute('contenteditable', 'true');
    elsewhere.setAttribute('tabindex', '0');
    elsewhere.setAttribute('data-elsewhere', '');
    document.body.append(elsewhere);
    try {
      await interact(() => elsewhere.focus());
      const { root, again } = await card(at(1, { phase: 'ask', steps: [step('password', 'now')] }, ['password']));
      expect(document.activeElement).toBe(elsewhere);
      expect(q<HTMLInputElement>(root, 'input[data-input-field="password"]').value).toBe('');
      // The card is drawn again (a read, a refusal): still not the owner's, so still no focus.
      await again(at(2, { phase: 'ask', steps: [step('password', 'now', 'refused')] }, ['password']));
      expect(document.activeElement).toBe(elsewhere);
      expect(q<HTMLInputElement>(root, 'input[data-input-field="password"]').value).toBe('');
    } finally {
      elsewhere.remove();
    }
  });

  it('should take no focus when one sign-in ends and another takes its place in the same window', async () => {
    const { root, again } = await card(at(1, { phase: 'ask', steps: [step('password', 'now')] }, ['password']));
    await enter(q(root, 'input[data-input-field="password"]'));
    expect(focused()).toBe('password');
    // The first request ends; the next one is another request in the same place, asking for a box of its own.
    await interact(() => (document.activeElement as HTMLElement | null)?.blur());
    await again(
      signIn({ phase: 'ask', steps: [step('username', 'now')] }, ['username'], {
        observedDigest: digest(2),
        id: 'b'.repeat(32),
      }),
    );
    expect(boxes(root)).toEqual(['username']);
    expect(focused()).toBe(null);
    // The owner goes into it: the steps after that still take the focus.
    await enter(q(root, 'input[data-input-field="username"]'));
    await again(
      signIn({ phase: 'ask', steps: [step('username', 'done'), step('password', 'now')] }, ['password'], {
        observedDigest: digest(3),
        id: 'b'.repeat(32),
      }),
    );
    expect(focused()).toBe('password');
  });

  it('should empty a password typed but not sent when the sign-in moves on to a password at another address', async () => {
    const other = (origin: string) => ({ origin, kind: 'password', state: 'now' as const });
    const { root, again } = await card(at(1, { phase: 'ask', steps: [other(START)] }, ['password']));
    await typeInto(q(root, 'input[data-input-field="password"]'), 'half-typed');
    await again(at(2, { phase: 'ask', steps: [other(SITE)] }, ['password']));
    expect(q<HTMLInputElement>(root, 'input[data-input-field="password"]').value).toBe('');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(true);
  });

  it('should not put a refused password back into the box when the card already stands at another address', async () => {
    const other = (origin: string) => ({ origin, kind: 'password', state: 'now' as const });
    let refuse: () => void = () => undefined;
    const { root, again } = await card(at(1, { phase: 'ask', steps: [other(START)] }, ['password']), {
      answer: route =>
        route.endsWith('/deliver')
          ? new Promise((_resolve, reject) => {
              refuse = () =>
                reject(Object.assign(new Error('the site moved on'), { status: 409, code: 'target_changed' }));
            })
          : undefined,
    });
    await typeInto(q(root, 'input[data-input-field="password"]'), 'typed-for-the-first');
    await click(q(root, '[data-input-send]'));
    // While the press is on its way the site moves on to a password at another address.
    await again(at(2, { phase: 'ask', steps: [other(SITE)] }, ['password']));
    await interact(() => refuse());
    await settle();
    expect(q<HTMLInputElement>(root, 'input[data-input-field="password"]').value).toBe('');
  });

  it('should not keep "Emptied because" over to the next step', async () => {
    const { root, again } = await card(at(1, { phase: 'ask', steps: [step('username', 'now')] }, ['username']));
    await typeInto(q(root, 'input[data-input-field="username"]'), 'ada@example.com');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    try {
      await interact(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
    }
    expect(has(root, '[data-sign-in-emptied]')).toBe(true);
    await again(at(2, { phase: 'ask', steps: [step('username', 'done'), step('password', 'now')] }, ['password']));
    expect(has(root, '[data-sign-in-emptied]')).toBe(false);
  });

  it('should send where the code came from with "Not now" too, when one is chosen', async () => {
    const { root, calls } = await card(saving({ askCodeFrom: true }), {
      answer: route => (route === SAVE_ROUTE ? { saved: false, sentence: 'Nothing was saved.' } : undefined),
    });
    await click(q(root, '[data-sign-in-code-from-choice="sms"]'));
    await click(q(root, '[data-sign-in-not-now]'));
    await settle();
    expect(calls.find(call => call.route === SAVE_ROUTE)?.init?.body).toEqual({ choice: 'not_now', codeFrom: 'sms' });
  });

  it('should draw the boxes and buttons of another sign-in in the same place, and none of the words of the answered one', async () => {
    const { root, again } = await card(saving({}));
    await click(q(root, '[data-sign-in-not-now]'));
    await settle();
    expect(has(root, '[data-sign-in-save-answered]')).toBe(true);
    await again(InputRequestSchema.parse({ ...saving({ name: 'Second' }), id: 'b'.repeat(32) }));
    expect(has(root, '[data-sign-in-save-answered]')).toBe(false);
    expect(q<HTMLInputElement>(root, '[data-sign-in-save-name]').value).toBe('Second');
    expect(has(root, '[data-sign-in-not-now]')).toBe(true);
    expect(has(root, '[data-sign-in-save-button]')).toBe(true);
  });

  it('should keep the name the owner typed over a later draw of the Save question, and start clean for another sign-in', async () => {
    const { root, again } = await card(saving({}));
    await typeInto(q(root, '[data-sign-in-save-name]'), 'Work account');
    await again(InputRequestSchema.parse({ ...saving({}), observedDigest: 'f'.repeat(64) }));
    expect(q<HTMLInputElement>(root, '[data-sign-in-save-name]').value).toBe('Work account');
    // Another request in the same place: its own name, not the typed one of the one before.
    await again(InputRequestSchema.parse({ ...saving({ name: 'Second' }), id: 'b'.repeat(32) }));
    expect(q<HTMLInputElement>(root, '[data-sign-in-save-name]').value).toBe('Second');
  });
});

/** What the last press on the request sent. */
const sent = (calls: readonly { readonly route: string; readonly init?: unknown }[]) =>
  (
    must(
      calls.findLast(call => call.route.endsWith('/deliver')),
      'a deliver',
    ).init as { body: unknown }
  ).body as {
    readonly fields?: readonly { readonly field: string; readonly padded: string }[];
    readonly entry?: string;
    readonly keepIfWorked?: true;
  };

describe('the sign-in card: every field at once', () => {
  const ID = 'https://id.example.net';
  const steps: Step[] = [
    { origin: START, kind: 'username', state: 'now' },
    { origin: ID, kind: 'password', state: 'next' },
    { origin: ID, kind: 'code', state: 'next' },
  ];
  const all = (asked: readonly (keyof typeof FIELDS)[] = ['username', 'password', 'code']) =>
    signIn({ mode: 'all', steps }, asked);
  const fill = async (root: ParentNode) => {
    for (const id of ['username', 'password', 'code']) {
      const box = root.querySelector(`[data-input-field="${id}"]`);
      if (box !== null) await typeInto(box, `${FAKE_VALUE}-${id}`);
    }
  };

  it('should draw one box for each value, each with the address of ITS step, and no line that it comes next', async () => {
    const { root } = await card(all());
    const at = (id: string) =>
      q(q(root, `[data-sign-in-field="${id}"]`), '[data-sign-in-address-text]').getAttribute(
        'data-sign-in-address-text',
      );
    expect([at('username'), at('password'), at('code')]).toEqual([
      'login.example.com',
      'id.example.net',
      'id.example.net',
    ]);
    expect(has(root, '[data-sign-in-row="next"]')).toBe(false);
    expect(text(root, '[data-sign-in-step]')).toBe('All steps at once');
    expect(text(root, '[data-sign-in-code-last]')).toContain('Type it last');
  });

  it('should keep a code that is not asked yet as one sleeping line', async () => {
    const { root } = await card(all(['username', 'password']));
    expect(root.querySelectorAll('[data-sign-in-row="next"]').length).toBe(1);
    expect(q(root, '[data-sign-in-row="next"]').getAttribute('data-sign-in-row-kind')).toBe('code');
  });

  it('should send every value in one press, and the mark to save only when the owner ticked it', async () => {
    for (const ticked of [false, true]) {
      const { root, calls } = await card(all());
      const mark = q<HTMLInputElement>(root, '[data-sign-in-keep] input');
      expect(mark.checked).toBe(false);
      await fill(root);
      if (ticked) await click(mark);
      await click(q(root, '[data-input-send]'));
      await settle();
      const body = sent(calls);
      expect(body.fields?.map(each => [each.field, unpadInputValue(each.padded)])).toEqual([
        ['username', `${FAKE_VALUE}-username`],
        ['password', `${FAKE_VALUE}-password`],
        ['code', `${FAKE_VALUE}-code`],
      ]);
      expect(body.keepIfWorked).toBe(ticked ? true : undefined);
      expect(body.entry).toBeUndefined();
    }
  });

  it('should offer no mark while a sign-in is asked step by step', async () => {
    const { root } = await card(asking('password'));
    expect(has(root, '[data-sign-in-keep]')).toBe(false);
  });
});

describe('the sign-in card: a saved account', () => {
  const ID = 'https://id.example.net';
  const saved = { entry: 'EXAMPLE', label: 'Example', username: 'sam@example.com', makesCode: false };
  const offered = (patch: Record<string, unknown> = {}) =>
    signIn(
      {
        mode: 'all',
        saved: { ...saved, ...patch },
        steps: [
          { origin: START, kind: 'username', state: 'now' },
          { origin: ID, kind: 'password', state: 'next' },
          { origin: ID, kind: 'code', state: 'next' },
        ],
      },
      ['username'],
    );

  it('should name the account and every step it covers with its address, and draw no box', async () => {
    const { root } = await card(offered());
    expect(text(root, '[data-sign-in-saved]')).toContain('Example');
    expect(text(root, '[data-sign-in-saved-username]')).toBe('sam@example.com');
    const covers = [...root.querySelectorAll('[data-sign-in-covers]')].map(row => [
      row.getAttribute('data-sign-in-covers'),
      q(row, '[data-sign-in-address-text]').getAttribute('data-sign-in-address-text'),
    ]);
    expect(covers).toEqual([
      ['username', 'login.example.com'],
      ['password', 'id.example.net'],
      ['code', 'id.example.net'],
    ]);
    expect(has(root, 'input')).toBe(false);
    expect(has(root, '[data-sign-in-row="next"]')).toBe(false);
    expect(text(root, '[data-sign-in-covers="code"]')).toContain('asked when the site wants it');
    expect(text((await card(offered({ makesCode: true }))).root, '[data-sign-in-covers="code"]')).toContain('made by');
  });

  it("should send the account's handle on one press, and no value", async () => {
    const { root, calls } = await card(offered());
    await click(q(root, '[data-sign-in-with-saved]'));
    await settle();
    const body = sent(calls);
    expect(body.entry).toBe('EXAMPLE');
    expect(body.fields).toBeUndefined();
    expect(body.keepIfWorked).toBeUndefined();
    expect(calls.filter(call => call.route.endsWith('/deliver')).length).toBe(1);
  });

  it('should let the owner type instead, and then send no account', async () => {
    const { root, calls } = await card(offered());
    await click(q(root, '[data-sign-in-type-instead]'));
    expect(has(root, '[data-sign-in-with-saved]')).toBe(false);
    await typeInto(q(root, '[data-input-field="username"]'), FAKE_VALUE);
    await click(q(root, '[data-input-send]'));
    await settle();
    expect(sent(calls).entry).toBeUndefined();
    expect(sent(calls).fields?.length).toBe(1);
  });
});
