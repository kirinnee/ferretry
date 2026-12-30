/** Express as the person meets it: the pages, the one field, and what a press leaves on the machine. */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, RouterProvider } from '@ferretry/app/testing';
import { ExpressFlow } from '../../../app/features/express/express-flow.tsx';
import { readSetupScanAhead } from '../../../app/features/setup-flow/machine-scan.ts';
import { expressMachine, foundScan, helloMachine, KEY } from '../../fixtures/express-machine.ts';

ensureDom();

/** Where the tab keeps the place (this made-up client has no machine id), and the page a DeepSeek key leads to. */
const PLACE = 'fy:onboarding:express:';
const READY = { at: 'ready', have: 'deepseek', tool: 'claude-code', login: 'deepseek', secret: 'DEEPSEEK_API_KEY' };

let view: Mounted | undefined;
beforeEach(() => sessionStorage.clear());
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const AT = '2026-12-22T19:00:00.000Z';
const signInFlow = (state: string, more: object = {}) => ({
  harness: 'claude-code',
  flowId: 'f1',
  loginId: 'claude',
  identity: 'claude-code:claude',
  startedAt: AT,
  expiresAt: '2999-01-01T00:00:00.000Z',
  state,
  ...(state === 'complete' ? {} : { verificationUrl: 'https://claude.example.test/oauth' }),
  ...more,
});

const find = (selector: string): HTMLElement | null => view?.container.querySelector<HTMLElement>(selector) ?? null;
const press = (selector: string) =>
  interact(() => {
    const target = find(selector);
    if (target === null) throw new Error(`nothing at ${selector}: ${view?.container.textContent}`);
    target.click();
  });
const turns = (count = 12) =>
  interact(async () => {
    for (let turn = 0; turn < count; turn += 1) await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
const text = (): string => view?.container.textContent ?? '';

const TRIES = `${PLACE}:tries`;
type Call = ReturnType<typeof expressMachine>['client'];
/** The same machine with some routes answered another way. */
const routed = (
  client: Call,
  answer: (route: string, next: () => Promise<unknown>, init: { params?: object }) => Promise<unknown>,
): Call => ({
  ...client,
  call: ((route: string, init: { params?: object } = {}) =>
    answer(route, () => client.call(route as never, init as never), init)) as unknown as Call['call'],
});
const gate = () => {
  let release = (): void => {};
  const open = new Promise<void>(resolve => {
    release = resolve;
  });
  return { open, release };
};
/** The same machine on a line that can go down. */
const cut = (client: Call) => {
  const line = { down: false, client };
  line.client = routed(client, async (_route, next) => {
    if (line.down) throw new Error('The connection was lost.');
    return next();
  });
  return line;
};

async function draw(
  fake: { readonly client: ReturnType<typeof expressMachine>['client'] },
  onAdvanced = () => {},
  onDone: (href: string, ferret: string) => void = () => {},
  onSkip = () => {},
  walked?: readonly string[],
  scanned = false,
) {
  const client = { ...fake.client, subscribe: fake.client.subscribe ?? (() => () => undefined) };
  // The setup flow reads the machine's scan as it opens; Express only looks at that read.
  if (scanned) readSetupScanAhead(client);
  view = await mount(
    <RouterProvider>
      <ExpressFlow
        client={client}
        machine="Studio"
        onAdvanced={onAdvanced}
        onSkip={onSkip}
        onDone={onDone}
        {...(walked === undefined ? {} : { walked })}
      />
    </RouterProvider>,
  );
  await turns();
}
/** Puts the key in the field as a paste does: the value, then the event. */
const paste = async (key: string) => {
  await interact(() => {
    const field = find('[data-express-key]') as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, key);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('paste', { bubbles: true }));
  });
  await turns();
};
const toKeyPage = async () => {
  await press('[data-express-go="express"]');
  await press('[data-express-go="deepseek"]');
  await turns();
};

const barText = (): string => find('[role=progressbar]')?.getAttribute('aria-valuetext') ?? '';
const STEPPER = ['Computer', 'Install', 'Pair'];

describe('the bar of Express after the /start stepper', () => {
  it('the Google and Kiro tiles lead to the Advanced way with that agent, and press nothing of Express', async () => {
    const asked: (string | undefined)[] = [];
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'have' }));
    await draw(expressMachine('ok'), ((agent?: string) => void asked.push(agent)) as () => void);
    await press('[data-express-go="google"]');
    await press('[data-express-go="kiro"]');
    expect(asked).toEqual(['antigravity', 'kiro']);
    expect(JSON.parse(sessionStorage.getItem(PLACE) ?? '{}')).toEqual({ at: 'have' });
  });

  it('counts the steps walked in front of its own three: 4 of 6 on its first page, 5 of 6 on the key page', async () => {
    await draw(expressMachine('ok'), undefined, undefined, undefined, STEPPER);
    await press('[data-express-go="express"]');
    expect(text()).toContain('What do you have?');
    expect(barText()).toBe('Step 4 of 6 · What you have — next: Connect');
    await press('[data-express-go="deepseek"]');
    await turns();
    expect(barText()).toBe('Step 5 of 6 · Connect — next: First answer');
  });

  it('ends at 6 of 6 on the first answer', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    await draw(helloMachine(), undefined, undefined, undefined, STEPPER);
    await turns(40);
    expect(find('[data-express-answer]')).not.toBeNull();
    expect(barText()).toBe('Step 6 of 6 · First answer');
  });

  it('opened any other way it is 1 of 3, as it always was', async () => {
    await draw(expressMachine('ok'));
    await press('[data-express-go="express"]');
    expect(barText()).toBe('Step 1 of 3 · What you have — next: Connect');
  });
});

describe('Express, as the person meets it', () => {
  it('asks one thing, and "Something else" and "Advanced" both lead to the setup with every choice', async () => {
    let asked = 0;
    await draw(expressMachine('ok'), () => {
      asked += 1;
    });
    await press('[data-express-go="advanced"]');
    await press('[data-express-go="express"]');
    expect(text()).toContain('What do you have?');
    await press('[data-express-go="else"]');
    expect(asked).toBe(2);
  });

  it('can be put off on its first page only: after that, Back is the way out', async () => {
    let skipped = 0;
    const fake = expressMachine('ok');
    await draw(fake, undefined, undefined, () => {
      skipped += 1;
    });
    expect(find('[data-step-later]')?.textContent).toBe('Skip for now');
    expect(text()).toContain('You can do this later in Settings.');
    await press('[data-step-later]');
    expect(skipped).toBe(1);
    expect([...fake.logins]).toEqual([]);
    await press('[data-express-go="express"]');
    expect(find('[data-step-later]')).toBeNull();
    expect(find('[data-step-back]')).not.toBeNull();
  });

  it('takes a paste with no press, says it works, and keeps the key out of the page and the tab', async () => {
    const fake = expressMachine('ok');
    await draw(fake);
    await toKeyPage();
    expect(find('[data-express-key-page]')).not.toBeNull();
    await paste(KEY);
    expect(text()).toContain('Your key works');
    expect(find('[data-express-key-page]')).toBeNull();
    expect((find('[data-step-next]') as HTMLButtonElement).disabled).toBe(false);
    expect([...fake.logins]).toEqual(['deepseek']);
    expect(view?.container.innerHTML).not.toContain(KEY);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(KEY);
  });

  it('a refused key is one plain sentence, and the field keeps it for a correction', async () => {
    const fake = expressMachine('rejected');
    await draw(fake);
    await toKeyPage();
    await paste(KEY);
    expect(find('[data-express-problem]')?.textContent).toContain('DeepSeek does not accept this key.');
    expect((find('[data-express-key]') as HTMLInputElement).value).toBe(KEY);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([[], []]);
  });

  it('Change on a key that works stops the page from going on, and another tool leaves ONE login and ONE key', async () => {
    const fake = expressMachine('ok');
    await draw(fake);
    await toKeyPage();
    await paste(KEY);
    await press('[data-express-change]');
    await press('[data-express-tool-pick="codex"]');
    await turns();
    expect(text()).toContain('will run in Codex');
    expect([[...fake.logins], [...fake.secrets]]).toEqual([['deepseek'], ['DEEPSEEK_API_KEY']]);
    const added = fake.calls.filter(call => (call.body as { kind?: string } | undefined)?.kind === 'login.add');
    expect(added.map(call => (call.body as { harness: string }).harness)).toEqual(['claude-code', 'codex']);
  });

  it('Back from a key that works leaves nothing behind', async () => {
    const fake = expressMachine('ok');
    await draw(fake);
    await toKeyPage();
    await paste(KEY);
    await press('[data-step-back]');
    await turns();
    expect(text()).toContain('What do you have?');
    expect([[...fake.logins], [...fake.secrets]]).toEqual([[], []]);
  });

  it('a reload while the company was still asked takes away what that try made', async () => {
    const fake = expressMachine('ok', ['DEEPSEEK_API_KEY']);
    fake.logins.add('deepseek');
    sessionStorage.setItem(
      `${PLACE}:tries`,
      JSON.stringify([{ id: 't1', login: 'deepseek', secret: 'DEEPSEEK_API_KEY' }]),
    );
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'key', have: 'deepseek', tool: 'claude-code' }));
    await draw(fake);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([[], []]);
    expect(sessionStorage.getItem(`${PLACE}:tries`)).toBeNull();
  });

  it('a reload after "It works" goes on with that key', async () => {
    const fake = expressMachine('ok');
    await draw(fake);
    await toKeyPage();
    await paste(KEY);
    expect(JSON.parse(sessionStorage.getItem(PLACE) ?? '')).toEqual(READY);
    expect(sessionStorage.getItem(`${PLACE}:tries`)).toBeNull();
  });

  it('a company with no free check is never said to work: the first answer is the check', async () => {
    await draw(expressMachine('not_testable'));
    await toKeyPage();
    await paste(KEY);
    expect(text()).not.toContain('Your key works');
    expect(JSON.parse(sessionStorage.getItem(PLACE) ?? '')).toEqual(READY);
  });

  it('Back from a first ferret that did not answer ends it and takes the login and its key away', async () => {
    const fake = helloMachine({ hello: 'reported' });
    fake.logins.add('deepseek');
    fake.secrets.add('DEEPSEEK_API_KEY');
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    await draw(fake);
    await turns(40);
    expect(find('[data-express-problem]')?.textContent).toContain('There is no money left on your DeepSeek account.');
    // Try again asks for a new ferret, and the one that failed is ended.
    await press('[data-express-retry]');
    await turns(40);
    expect(fake.stops).toEqual(['f1']);
    expect(new Set(fake.starts.map(start => start.requestId)).size).toBe(2);
    await press('[data-step-back]');
    await turns();
    expect(text()).toContain('What do you have?');
    expect(fake.stops).toEqual(['f1', 'f2']);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([[], []]);
    expect(sessionStorage.getItem(`${PLACE}:hello:deepseek`)).toBeNull();
  });

  it('shows the first real answer, and Start opens that ferret and ends Express for this tab', async () => {
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    const opened: string[] = [];
    await draw(helloMachine(), undefined, (href, ferret) => opened.push(ferret, href));
    await turns(40);
    expect(find('[data-express-answer]')?.textContent).toBe('Hello! What should we build?');
    expect(text()).toContain('Juniper, your first ferret, just answered.');
    await press('[data-step-next]');
    expect(opened[0]).toBe('f1');
    expect(opened[1]).toContain('f1');
    expect(sessionStorage.getItem(PLACE)).toBe('{"at":"start"}');
  });

  /** A plan whose tool is here: the sign-in starts as the page opens (after the one press that installed the tool). */
  const planWorld = (refuseFirst = false) => {
    const machine = helloMachine();
    const codes: (string | undefined)[] = [];
    const starts: unknown[] = [];
    const ended: unknown[] = [];
    const posted: number[] = [];
    const pages: string[] = [];
    const { call } = machine.client;
    const client = {
      ...machine.client,
      call: (async (route: string, init: { body?: { code?: string }; params?: object } = {}) => {
        if (route === 'POST /v1/logins/sign-in') {
          starts.push(init.body);
          return signInFlow('awaiting-code');
        }
        if (route === 'DELETE /v1/logins/sign-in/:flowId') return ended.push(init.params);
        if (route === 'POST /v1/logins/sign-in/:flowId') {
          codes.push(init.body?.code);
          posted.push(codes.length);
          // The daemon refuses the first one in words and the sign-in goes on waiting (as it does for an address that is not right).
          if (refuseFirst && codes.length === 1)
            return { outcome: 'refused', reason: 'That is not the address this sign-in ends on.' };
          return {
            outcome: 'accepted',
            flow:
              codes.length === 1 && !refuseFirst
                ? signInFlow('awaiting-code', { lastCode: 'rejected' })
                : signInFlow('complete'),
          };
        }
        return call(route as never, init as never);
      }) as unknown as typeof call,
    };
    const real = window.open;
    window.open = ((url: string) => {
      pages.push(url);
      return { closed: false, location: { href: '' }, close: () => undefined };
    }) as unknown as typeof window.open;
    return { machine, client, codes, starts, ended, pages, restore: () => (window.open = real) };
  };

  it('a code the machine refuses in words keeps the field, the link and the login: nothing ends, and a right one after it signs in', async () => {
    const world = planWorld(true);
    try {
      await draw({ client: world.client });
      await press('[data-express-go="express"]');
      await press('[data-express-go="claude"]');
      await turns();
      await press('[data-express-sign-in]');
      await turns(40);
      await press('[data-sign-in-open]');
      await turns();
      await paste('wrong#x');
      // The sentence stands once, under the field; the link is still there; the sign-in was not ended and no login was taken away.
      expect(text().split('That is not the address this sign-in ends on.').length - 1).toBe(1);
      expect(find('[data-sign-in-open]')).not.toBeNull();
      expect(find('[data-express-key]')).not.toBeNull();
      expect(world.ended).toEqual([]);
      expect(world.starts).toHaveLength(1);
      await paste('right#x');
      await turns(40);
      expect(world.codes).toEqual(['wrong#x', 'right#x']);
      expect(find('[data-express-signed-in]')?.textContent).toBe('Signed in.');
    } finally {
      world.restore();
    }
  });

  it('a plan: nothing starts until the tool is here; then the sign-in is ready by itself, Next is dark until a code is accepted, and Next only goes on', async () => {
    const world = planWorld();
    try {
      await draw({ client: world.client });
      await press('[data-express-go="express"]');
      await press('[data-express-go="claude"]');
      await turns();
      // THE TOOL IS NOT HERE: the first line asks for it, and nothing installs or starts without the press.
      expect(text()).toContain('Claude Code is needed first.');
      expect(world.starts).toEqual([]);
      expect((find('[data-step-next]') as HTMLButtonElement).disabled).toBe(true);
      await press('[data-express-sign-in]');
      await turns(40);
      expect(world.starts).toHaveLength(1);
      // The link is two buttons in the line, never text; nothing opened by itself.
      expect(find('[data-sign-in-open]')).not.toBeNull();
      expect(find('[data-sign-in-copy-link]')).not.toBeNull();
      expect(text()).not.toContain('claude.example.test');
      expect(world.pages).toEqual([]);
      expect((find('[data-step-next]') as HTMLButtonElement).disabled).toBe(true);
      expect(find('[data-express-missing]')?.textContent).toBe('Open Claude first.');
      await press('[data-sign-in-open]');
      await turns();
      expect(find('[data-express-missing]')?.textContent).toBe('Paste the code first.');
      // A live link is opened by the page's own link (href), not by a window the script takes: nothing here took one.
      expect(world.pages).toEqual([]);
      // A refused code: the sentence at the field, the sign-in still there; the new paste is a new request.
      await paste('wrong#x');
      expect(find('[data-express-problem]')?.textContent).toContain('Claude did not accept that.');
      await paste('right#x');
      expect(world.codes).toEqual(['wrong#x', 'right#x']);
      await turns(40);
      // ACCEPTED: both lines ticked, the account said as it is known, and the page does not jump.
      expect(find('[data-express-signed-in]')?.textContent).toBe('Signed in.');
      expect((find('[data-step-next]') as HTMLButtonElement).disabled).toBe(false);
      expect(JSON.stringify({ ...sessionStorage })).not.toContain('right');
      expect(view?.container.innerHTML).not.toContain('right#x');
      await press('[data-step-next]');
      await turns(40);
      // Next only goes on: no code is sent from the bottom button, and no second sign-in starts.
      expect(world.codes).toEqual(['wrong#x', 'right#x']);
      expect(world.starts).toHaveLength(1);
      expect(sessionStorage.getItem(PLACE)).toContain('"login":"claude"');
    } finally {
      world.restore();
    }
  });

  it('a plan: a page loaded anew after the login was saved goes on from it, and starts no second sign-in', async () => {
    const world = planWorld();
    try {
      sessionStorage.setItem(PLACE, JSON.stringify({ at: 'plan', have: 'claude' }));
      sessionStorage.setItem(TRIES, JSON.stringify([{ id: 't', login: 'claude', flow: 'f1', tool: 'claude-code' }]));
      world.machine.logins.add('claude');
      await draw({ client: world.client });
      await turns(40);
      expect(world.ended).toEqual([{ flowId: 'f1' }]);
      expect(JSON.parse(sessionStorage.getItem(PLACE) ?? '{}')).toMatchObject({ at: 'ready', login: 'claude' });
      expect([...world.machine.logins]).toContain('claude');
      expect(world.starts).toEqual([]);
      expect(sessionStorage.getItem(TRIES)).toBeNull();
    } finally {
      world.restore();
    }
  });

  /** A tab loaded anew on a company's page, with one sign-in written down that the reload cut off. */
  const cutOffAt = (have: string, tried: object): void => {
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'plan', have }));
    sessionStorage.setItem(TRIES, JSON.stringify([{ id: 't', flow: 'f1', ...tried }]));
  };
  const place = (): { at?: string; login?: string } => JSON.parse(sessionStorage.getItem(PLACE) ?? '{}');

  it.each([
    ['of another company', { login: 'claude', tool: 'claude-code' }],
    ['the person had left', { login: 'claude', tool: 'codex', left: true }],
  ])('a plan: loaded anew, the page never goes on with a sign-in %s; it is taken away', async (_which, tried) => {
    const world = planWorld();
    try {
      cutOffAt('chatgpt', tried);
      world.machine.logins.add('claude');
      await draw({ client: world.client });
      await turns(40);
      expect(place().at).toBe('plan');
      expect([...world.machine.logins]).toEqual([]);
    } finally {
      world.restore();
    }
  });

  it('a plan: loaded anew while the machine does not answer, the saved login is not taken away, and Sign in looks again', async () => {
    const world = planWorld();
    let down = true;
    const flaky = routed(world.client as never, async (route, next) => {
      if (route === 'GET /v1/logins' && down) throw new Error('The connection was lost.');
      return next();
    });
    try {
      cutOffAt('claude', { login: 'claude', tool: 'claude-code' });
      world.machine.logins.add('claude');
      await draw({ client: flaky });
      await turns(40);
      expect(place().at).toBe('plan');
      expect([...world.machine.logins]).toEqual(['claude']);
      // Still no answer at the press: it says so, and starts no second sign-in beside the saved one.
      await press('[data-express-sign-in]');
      await turns(40);
      expect(text()).toContain('The connection was lost.');
      expect(world.starts).toEqual([]);
      down = false;
      await press('[data-express-sign-in]');
      await turns(40);
      expect(place()).toMatchObject({ at: 'ready', login: 'claude' });
      expect(world.starts).toEqual([]);
      expect([...world.machine.logins]).toEqual(['claude']);
    } finally {
      world.restore();
    }
  });

  /** The machine's own list, with every login on it just being checked, as it is right after a sign-in. */
  const checking = (answer: unknown): unknown => {
    const list = answer as { readonly logins: readonly { readonly status: object }[] };
    return {
      ...list,
      logins: list.logins.map(one => ({
        ...one,
        status: { ...one.status, word: 'checking', reason: 'check_in_flight' },
      })),
    };
  };

  it('a plan: loaded anew while the machine is just checking the saved login, it stays, and the page goes on once that is over', async () => {
    const world = planWorld();
    let busy = true;
    const slow = routed(world.client as never, async (route, next) =>
      route === 'GET /v1/logins' && busy ? checking(await next()) : next(),
    );
    try {
      cutOffAt('claude', { login: 'claude', tool: 'claude-code' });
      world.machine.logins.add('claude');
      await draw({ client: slow });
      await turns(40);
      expect(place().at).toBe('plan');
      expect([...world.machine.logins]).toEqual(['claude']);
      await press('[data-express-sign-in]');
      await turns(40);
      expect(text()).toContain('This computer is still checking that login. Try again in a moment.');
      expect(world.starts).toEqual([]);
      busy = false;
      await press('[data-express-sign-in]');
      await turns(40);
      expect(place()).toMatchObject({ at: 'ready', login: 'claude' });
      expect([...world.machine.logins]).toEqual(['claude']);
      expect(world.starts).toEqual([]);
    } finally {
      world.restore();
    }
  });

  it('a plan: Sign in pressed while the look for the saved login is still out starts nothing beside it', async () => {
    const world = planWorld();
    const look = gate();
    const slow = routed(world.client as never, async (route, next) => {
      if (route === 'GET /v1/logins') await look.open;
      return next();
    });
    try {
      cutOffAt('claude', { login: 'claude', tool: 'claude-code' });
      world.machine.logins.add('claude');
      await draw({ client: slow });
      await press('[data-express-sign-in]');
      await turns();
      expect(place().at).toBe('plan');
      look.release();
      await turns(40);
      expect(place()).toMatchObject({ at: 'ready', login: 'claude' });
      expect(world.starts).toEqual([]);
      expect([...world.machine.logins]).toEqual(['claude']);
      expect(sessionStorage.getItem(TRIES)).toBeNull();
    } finally {
      look.release();
      world.restore();
    }
  });

  it('a plan: loaded anew, the page looks again by itself after three seconds; Back before that takes it away', async () => {
    for (const leaves of [false, true]) {
      const world = planWorld();
      let down = true;
      const flaky = routed(world.client as never, async (route, next) => {
        if (route === 'GET /v1/logins' && down) throw new Error('The connection was lost.');
        return next();
      });
      const armed = spyOn(globalThis, 'setTimeout');
      try {
        cutOffAt('claude', { login: 'claude', tool: 'claude-code' });
        world.machine.logins.add('claude');
        await draw({ client: flaky });
        await turns(40);
        down = false;
        if (leaves) await press('[data-step-back]');
        const again = armed.mock.calls.findLast(([, ms]) => ms === 3_000)?.[0] as (() => void) | undefined;
        expect(again).toBeDefined();
        await interact(() => again?.());
        await turns(40);
        expect(place()).toMatchObject(leaves ? { at: 'have' } : { at: 'ready', login: 'claude' });
        expect([...world.machine.logins]).toEqual(leaves ? [] : ['claude']);
        expect(world.starts).toEqual([]);
      } finally {
        armed.mockRestore();
        world.restore();
      }
      await view?.unmount();
      view = undefined;
      sessionStorage.clear();
    }
  });

  it('a plan: a login that was there before and is signed in now is gone on with after a reload, not made a second time', async () => {
    const world = planWorld();
    try {
      cutOffAt('claude', { into: 'claude', tool: 'claude-code' });
      world.machine.logins.add('claude');
      await draw({ client: world.client });
      await turns(40);
      expect(place()).toMatchObject({ at: 'ready', login: 'claude' });
      expect([...world.machine.logins]).toEqual(['claude']);
      expect(world.starts).toEqual([]);
    } finally {
      world.restore();
    }
  });

  it('a plan: while the code is asked about it shows as taken, and Back is a way out', async () => {
    const world = planWorld();
    const held = gate();
    const slow = routed(world.client as never, async (route, next) => {
      if (route === 'POST /v1/logins/sign-in/:flowId') await held.open;
      return next();
    });
    try {
      await draw({ client: slow });
      await press('[data-express-go="express"]');
      await press('[data-express-go="claude"]');
      await press('[data-express-sign-in]');
      await turns(40);
      await paste('right#x');
      expect(find('[data-sent-value]')?.textContent).toContain('Got it. Asking Claude');
      expect(find('[data-express-key]')).toBeNull();
      expect((find('[data-step-next]') as HTMLButtonElement).disabled).toBe(true);
      await press('[data-step-back]');
      await turns(40);
      expect(find('[data-express-go="claude"]')).not.toBeNull();
      expect(world.ended).toEqual([{ flowId: 'f1' }]);
      // The late answer moves nothing: the person has left this sign-in.
      held.release();
      await turns(40);
      expect(find('[data-express-go="claude"]')).not.toBeNull();
      expect([...world.machine.logins]).toEqual([]);
    } finally {
      held.release();
      world.restore();
    }
  });

  it('a plan: one code is one request however many presses reach it (paste, Check, a double press)', async () => {
    const world = planWorld();
    try {
      await draw({ client: world.client });
      await press('[data-express-go="express"]');
      await press('[data-express-go="claude"]');
      await press('[data-express-sign-in]');
      await turns(40);
      await paste('right#x');
      await press('[data-express-check]').catch(() => undefined);
      await press('[data-express-check]').catch(() => undefined);
      await turns(40);
      expect(world.codes.filter(code => code === 'right#x')).toHaveLength(1);
    } finally {
      world.restore();
    }
  });

  it('another way in the middle of a plan’s sign-in ends it and takes its empty login away', async () => {
    const world = planWorld();
    try {
      await draw({ client: world.client });
      await press('[data-express-go="express"]');
      await press('[data-express-go="claude"]');
      await press('[data-express-sign-in]');
      await turns(40);
      expect([...world.machine.logins]).toEqual(['claude']);
      await press('[data-step-back]');
      await turns();
      expect(world.ended).toEqual([{ flowId: 'f1' }]);
      expect([...world.machine.logins]).toEqual([]);
    } finally {
      world.restore();
    }
  });

  it('what could not be taken away now is taken away the next time, never forgotten', async () => {
    const fake = expressMachine('ok');
    const line = cut(fake.client);
    await draw({ client: line.client });
    await toKeyPage();
    await paste(KEY);
    line.down = true;
    await press('[data-step-back]');
    await turns();
    expect([[...fake.logins], [...fake.secrets]]).toEqual([['deepseek'], ['DEEPSEEK_API_KEY']]);
    expect(sessionStorage.getItem(TRIES)).toContain('DEEPSEEK_API_KEY');
    line.down = false;
    await press('[data-express-go="deepseek"]');
    await paste(KEY);
    // The old one is gone, so the new one has its plain name.
    expect([[...fake.logins], [...fake.secrets]]).toEqual([['deepseek'], ['DEEPSEEK_API_KEY']]);
    expect(sessionStorage.getItem(TRIES)).toBeNull();
  });

  it('a first ferret whose start was never answered is ended with its login, and nobody else’s ferret is', async () => {
    const fake = helloMachine();
    fake.logins.add('deepseek');
    fake.secrets.add('DEEPSEEK_API_KEY');
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    await draw({
      client: routed(fake.client, async (route, next) => {
        const answer = await next();
        if (route === 'POST /v1/ferrets') throw new Error('The connection was lost.');
        return answer;
      }),
    });
    await turns(40);
    expect(text()).toContain('The connection was lost.');
    await press('[data-step-back]');
    await turns(40);
    expect(fake.stops).toEqual(['f1']);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([[], []]);
  });

  it('Back never ends a ferret somebody else started on that login, and leaves them the login', async () => {
    const fake = helloMachine({ hello: 'reported', busy: true });
    fake.logins.add('deepseek');
    fake.secrets.add('DEEPSEEK_API_KEY');
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    await draw(fake);
    await turns(40);
    await press('[data-step-back]');
    await turns(40);
    expect(fake.stops).toEqual(['f1']);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([['deepseek'], ['DEEPSEEK_API_KEY']]);
    expect(sessionStorage.getItem(TRIES)).toBeNull();
  });

  it('Back during a slow install blocks nothing: a key tried next still goes through', async () => {
    const machine = helloMachine();
    const install = gate();
    await draw({
      client: routed(machine.client, async (route, next) => {
        if (route === 'POST /v1/runtimes/machine/tools/install') await install.open;
        return next();
      }),
    });
    await press('[data-express-go="express"]');
    await press('[data-express-go="claude"]');
    await press('[data-step-next]');
    await turns();
    await press('[data-step-back]');
    install.release();
    await turns();
    await press('[data-express-go="deepseek"]');
    await turns();
    await paste(KEY);
    await turns(40);
    expect(text()).toContain('Your key works');
    expect([[...machine.logins], [...machine.secrets]]).toEqual([['deepseek'], ['DEEPSEEK_API_KEY']]);
  });

  it('Try again waits until the ferret that failed has really stopped, and starts none while it cannot', async () => {
    const fake = helloMachine({ hello: 'reported' });
    fake.logins.add('deepseek');
    fake.secrets.add('DEEPSEEK_API_KEY');
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    let stop = gate();
    let refuses = true;
    await draw({
      client: routed(fake.client, async (route, next) => {
        if (route !== 'POST /v1/ferrets/:ferretId/stop') return next();
        await stop.open;
        if (refuses) throw new Error('not now');
        return next();
      }),
    });
    await turns(40);
    await press('[data-express-retry]');
    await turns(40);
    expect(fake.starts).toHaveLength(1);
    stop.release();
    await turns(40);
    // It could not be ended: the page says so, and no second one runs beside it.
    expect(fake.starts).toHaveLength(1);
    expect(find('[data-express-problem]')?.textContent).toContain('could not be stopped');
    refuses = false;
    stop = gate();
    stop.release();
    await press('[data-express-retry]');
    await turns(40);
    expect(fake.stops).toEqual(['f1']);
    expect(fake.starts).toHaveLength(2);
  });

  it('a login whose own ferret cannot be stopped yet is not taken for somebody else’s', async () => {
    const fake = helloMachine({ hello: 'reported' });
    fake.logins.add('deepseek');
    fake.secrets.add('DEEPSEEK_API_KEY');
    sessionStorage.setItem(PLACE, JSON.stringify(READY));
    let refuses = true;
    await draw({
      client: routed(fake.client, async (route, next) => {
        if (route === 'POST /v1/ferrets/:ferretId/stop' && refuses) throw new Error('not now');
        return next();
      }),
    });
    await turns(40);
    await press('[data-express-retry]');
    await turns(40);
    await press('[data-step-back]');
    await turns(40);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([['deepseek'], ['DEEPSEEK_API_KEY']]);
    expect(sessionStorage.getItem(TRIES)).toContain('DEEPSEEK_API_KEY');
    refuses = false;
    await press('[data-express-go="deepseek"]');
    await turns();
    await paste('sk-made-up-second-key');
    await turns(40);
    expect(fake.stops).toEqual(['f1']);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([['deepseek'], ['DEEPSEEK_API_KEY']]);
    expect(sessionStorage.getItem(TRIES)).toBeNull();
  });

  it('Back while a sign-in is still starting ends it when it comes', async () => {
    const machine = helloMachine();
    const ended: unknown[] = [];
    let answer = (): void => {};
    const slow = new Promise<void>(resolve => {
      answer = resolve;
    });
    await draw({
      client: routed(machine.client, async (route, next, init) => {
        if (route === 'POST /v1/logins/sign-in') return slow.then(() => signInFlow('awaiting-code'));
        if (route === 'DELETE /v1/logins/sign-in/:flowId') return ended.push(init.params);
        return next();
      }),
    });
    await press('[data-express-go="express"]');
    await press('[data-express-go="claude"]');
    await press('[data-express-sign-in]');
    await turns();
    await press('[data-step-back]');
    await turns();
    expect(ended).toEqual([]);
    answer();
    await turns();
    expect([[...machine.logins], ended]).toEqual([[], [{ flowId: 'f1' }]]);
    expect(sessionStorage.getItem(TRIES)).toBeNull();
  });

  it('another account of the same tool that already works does not end this sign-in', async () => {
    const machine = helloMachine();
    machine.logins.add('work');
    let changed = (): void => {};
    await draw({
      client: {
        ...routed(machine.client, async (route, next) =>
          route === 'POST /v1/logins/sign-in' ? signInFlow('awaiting-code') : next(),
        ),
        subscribe: ((_event: unknown, hear: () => void) => {
          changed = hear;
          return () => undefined;
        }) as never,
      },
    });
    await press('[data-express-go="express"]');
    await press('[data-express-go="claude"]');
    await press('[data-step-next]');
    await turns();
    machine.logins.delete('claude');
    await interact(() => changed());
    await turns();
    expect(JSON.parse(sessionStorage.getItem(PLACE) ?? '')).toEqual({ at: 'plan', have: 'claude' });
  });

  it('a key that plainly belongs to another company is asked there, and the page says so', async () => {
    const fake = expressMachine('ok');
    await draw(fake);
    await toKeyPage();
    await paste('sk-or-v1-made-up-000');
    expect(find('[data-express-switched]')?.textContent).toContain('OpenRouter');
    expect([...fake.logins]).toEqual(['openrouter']);
  });
});

describe('a Claude Code that already runs somewhere', () => {
  const BEDROCK = { preset: 'amazon-bedrock', name: 'Amazon Bedrock', detail: 'profile acme' };
  const LOGIN = 'claude-amazon-bedrock';
  /** The hello machine whose scan found it; an import makes its login, and that login has a runtime. */
  const taking = (runsOn: object = BEDROCK, refuse?: string, hello: 'ok' | 'reported' = 'ok') => {
    const machine = helloMachine({ hello, others: [{ name: LOGIN, available: true }] });
    const imports: unknown[] = [];
    const client = routed(machine.client, async (route, next, init) => {
      const body = (init as { body?: { change?: { kind?: string } } }).body;
      if (route === 'GET /v1/runtimes/setup/scan')
        return foundScan(runsOn, [{ harness: 'claude-code', label: 'Claude Code', installed: true }]);
      if (route !== 'POST /v1/runtimes/proposals' || body?.change?.kind !== 'setup.import') return next();
      imports.push(body.change);
      if (refuse !== undefined) throw new Error(refuse);
      machine.logins.add(LOGIN);
      return { id: 'p1' };
    });
    return { client, imports, hello: machine };
  };
  const toHave = async (fake: { readonly client: Call }, onAdvanced?: () => void) => {
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'have' }));
    await draw(fake, onAdvanced, undefined, undefined, undefined, true);
  };

  it('is named first on "What do you have?", and one press takes it over and asks it to say hello', async () => {
    const m = taking();
    await toHave(m);
    expect(find('[data-express-go]')?.dataset.expressGo).toBe('found');
    expect(find('[data-express-go="found"]')?.textContent).toContain('Your Claude runs on Amazon Bedrock');
    expect(find('[data-express-go="found"]')?.textContent).toContain('Profile acme.');
    await press('[data-express-go="found"]');
    await turns(60);
    expect(m.imports).toEqual([{ kind: 'setup.import', include: ['claude-code'] }]);
    expect(find('[data-express-answer]')).not.toBeNull();
    expect(text()).toContain('Amazon Bedrock works');
    expect(m.hello.starts).toHaveLength(1);
    expect(m.hello.starts[0]?.body).toMatchObject({ runtime: `/bin/${LOGIN}` });
  });

  it('comes back to the same page after a reload, and Back leaves the login where it is', async () => {
    // The provider refuses: the page stays, says it in the provider's own words, and has a way back.
    const m = taking(BEDROCK, undefined, 'reported');
    m.hello.logins.add(LOGIN);
    const ready = { at: 'ready', have: 'taken', tool: 'claude-code', login: LOGIN, taken: 'Amazon Bedrock' };
    sessionStorage.setItem(PLACE, JSON.stringify(ready));
    await draw(m);
    await turns(40);
    expect(text()).toContain('Amazon Bedrock did not answer. It said: API Error: 402 Insufficient Balance');
    await press('[data-step-back]');
    await turns(30);
    expect(text()).toContain('What do you have?');
    expect([...m.hello.logins]).toEqual([LOGIN]);
  });

  it('says why nothing was taken over, and stays on the page', async () => {
    await toHave(taking(BEDROCK, 'This device may not change that.'));
    await press('[data-express-go="found"]');
    await turns(20);
    expect(find('[data-express-found-problem]')?.textContent).toBe('This device may not change that.');
    expect(find('[data-express-go="found"]')?.textContent).toContain('Use it here');
  });

  it('with its key missing, imports nothing: it leads to the Advanced way', async () => {
    const m = taking({ name: 'gate.example.test', detail: 'your own gateway', lacksKey: 'command' });
    let asked = 0;
    await toHave(m, () => {
      asked += 1;
    });
    expect(find('[data-express-go="found"]')?.textContent).toContain('Enter the key yourself.');
    await press('[data-express-go="found"]');
    expect(asked).toBe(1);
    expect(m.imports).toEqual([]);
  });

  it('with its key missing and a page of its own for one, it leads there', async () => {
    const m = taking({ preset: 'vercel-ai-gateway', name: 'Vercel AI Gateway', lacksKey: 'none' });
    await toHave(m);
    await press('[data-express-go="found"]');
    expect(find('.fy-ex-key__input')).not.toBeNull();
    expect(text()).toContain('Vercel');
    expect(m.imports).toEqual([]);
  });

  it('a person who picked something else meanwhile is not pulled back', async () => {
    const m = taking();
    const held = gate();
    const slow = routed(m.client, async (route, next) => {
      if (route === 'POST /v1/runtimes/proposals/:proposalId/apply') await held.open;
      return next();
    });
    await toHave({ client: slow });
    await press('[data-express-go="found"]');
    await turns();
    expect(find('[data-express-go="found"]')?.textContent).toContain('Taking it over…');
    await press('[data-express-go="deepseek"]');
    held.release();
    await turns(30);
    expect(find('[data-express-key-page]')).not.toBeNull();
  });
});

describe('Amazon Bedrock, entered by the person', () => {
  const type = (selector: string, value: string) =>
    interact(() => {
      const field = find(selector) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const next = () => find('[data-step-next]') as HTMLButtonElement;
  const machine = () => helloMachine({ others: [{ name: 'bedrock', available: true }] });
  const toHaveScanned = (fake: { readonly client: Call }) =>
    draw(fake, undefined, undefined, undefined, undefined, true);
  const open = async (fake: { readonly client: Call }, by = '[data-express-go="bedrock"]') => {
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'have' }));
    await toHaveScanned(fake);
    await press(by);
  };

  it('a profile and a region are all it asks; the first answer is the check', async () => {
    const m = machine();
    await open(m);
    expect(text()).toContain('Use Amazon Bedrock');
    await type('[data-express-profile]', 'acme');
    await type('[data-express-region]', 'eu-west-1');
    await press('[data-step-next]');
    await turns(60);
    expect([...m.logins]).toEqual(['bedrock']);
    expect(text()).toContain('Amazon Bedrock works');
    expect(find('[data-express-answer]')).not.toBeNull();
    expect(m.starts[0]?.body).toMatchObject({ runtime: '/bin/bedrock' });
  });

  it('goes on by Enter in a field, too', async () => {
    const m = machine();
    await open(m);
    await type('[data-express-profile]', 'acme');
    await interact(async () => {
      find('[data-express-cloud]')?.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    });
    await turns(60);
    expect([...m.logins]).toEqual(['bedrock']);
  });

  it('Next waits for a name and a region that can be one, and the line says which is missing', async () => {
    await open(machine());
    expect(next().disabled).toBe(false);
    await type('[data-express-region]', 'Ireland');
    expect(next().disabled).toBe(true);
    expect(find('[data-express-cloud-line]')?.textContent).toBe('Enter a region like us-east-1.');
    await type('[data-express-region]', 'eu-west-1');
    await type('[data-express-profile]', 'a b');
    expect(next().disabled).toBe(true);
    expect(find('[data-express-cloud-line]')?.textContent).toBe('Enter the name of a profile from your AWS files.');
  });

  it('takes a key instead, with its region, and keeps it out of the page and the tab', async () => {
    const m = machine();
    await open(m);
    await press('[data-express-other-way]');
    expect(next().disabled).toBe(true);
    expect(find('[data-express-cloud-line]')?.textContent).toBe('Paste the key first.');
    await paste(KEY);
    expect([...m.logins]).toEqual([]);
    await press('[data-step-next]');
    await turns(60);
    expect([...m.secrets]).toEqual(['AWS_BEARER_TOKEN_BEDROCK']);
    expect(view?.container.innerHTML).not.toContain(KEY);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(KEY);
  });

  it('is reached from the line for a person whose Bedrock stands in the shell, which is there only when nothing was found', async () => {
    await open(machine(), '[data-express-shell]');
    expect(find('[data-express-cloud]')).not.toBeNull();
    await view?.unmount();
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'have' }));
    await toHaveScanned({
      client: routed(machine().client, async (route, go) =>
        route === 'GET /v1/runtimes/setup/scan' ? foundScan({ name: 'gate.example.test' }) : go(),
      ),
    });
    expect(find('[data-express-shell]')).toBeNull();
  });

  it('says why the computer did not take it, and leaves nothing', async () => {
    const m = machine();
    const refusing = routed(m.client, async (route, go) => {
      if (route === 'POST /v1/logins/changes/:changeId/apply') throw new Error('This device may not change that.');
      return go();
    });
    await open({ client: refusing });
    await press('[data-step-next]');
    await turns(40);
    expect(find('[data-express-problem]')?.textContent).toBe('This device may not change that.');
    expect([...m.logins]).toEqual([]);
  });
});
