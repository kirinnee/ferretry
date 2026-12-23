/** Express as the person meets it: the pages, the one field, and what a press leaves on the machine. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, RouterProvider } from '@ferretry/app/testing';
import { ExpressFlow } from '../../../app/features/express/express-flow.tsx';
import { expressMachine, helloMachine, KEY } from '../../fixtures/express-machine.ts';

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
  expiresAt: AT,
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

async function draw(
  fake: { readonly client: ReturnType<typeof expressMachine>['client'] },
  onAdvanced = () => {},
  onDone: (href: string, ferret: string) => void = () => {},
) {
  view = await mount(
    <RouterProvider>
      <ExpressFlow
        client={{ ...fake.client, subscribe: () => () => undefined }}
        machine="Studio"
        onAdvanced={onAdvanced}
        onDone={onDone}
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
    sessionStorage.setItem(`${PLACE}:trying`, JSON.stringify({ login: 'deepseek', secret: 'DEEPSEEK_API_KEY' }));
    sessionStorage.setItem(PLACE, JSON.stringify({ at: 'key', have: 'deepseek', tool: 'claude-code' }));
    await draw(fake);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([[], []]);
    expect(sessionStorage.getItem(`${PLACE}:trying`)).toBeNull();
  });

  it('a reload after "It works" goes on with that key', async () => {
    const fake = expressMachine('ok');
    await draw(fake);
    await toKeyPage();
    await paste(KEY);
    expect(JSON.parse(sessionStorage.getItem(PLACE) ?? '')).toEqual(READY);
    expect(sessionStorage.getItem(`${PLACE}:trying`)).toBeNull();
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
    await press('[data-step-next]');
    await turns(40);
    expect(fake.stops).toEqual(['f1']);
    expect(new Set(fake.starts.map(start => start.requestId)).size).toBe(2);
    await press('[data-step-back]');
    await turns();
    expect(text()).toContain('What do you have?');
    expect(fake.stops).toEqual(['f1', 'f1']);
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

  it('a plan opens one page, takes one code back and goes on by itself; a refused code asks again', async () => {
    const machine = helloMachine();
    const codes: unknown[] = [];
    const { call } = machine.client;
    const client = {
      ...machine.client,
      call: (async (route: string, init: { body?: { code?: string } } = {}) => {
        if (route === 'POST /v1/logins/sign-in') return signInFlow('awaiting-code');
        if (route === 'POST /v1/logins/sign-in/:flowId') {
          codes.push(init.body?.code);
          return {
            outcome: 'accepted',
            flow: codes.length === 1 ? signInFlow('awaiting-code', { lastCode: 'rejected' }) : signInFlow('complete'),
          };
        }
        return call(route as never, init as never);
      }) as unknown as typeof call,
    };
    const pages: unknown[] = [];
    const real = window.open;
    window.open = ((url: string) => pages.push(url)) as unknown as typeof window.open;
    try {
      await draw({ client });
      await press('[data-express-go="express"]');
      await press('[data-express-go="claude"]');
      await turns();
      expect(text()).toContain('Claude will run in Claude Code. We install it for you.');
      await press('[data-step-next]');
      await turns();
      await press('[data-step-next]');
      expect(pages).toEqual(['https://claude.example.test/oauth']);
      await paste('wrong');
      expect(find('[data-express-problem]')?.textContent).toContain('Claude did not accept that.');
      await paste('right');
      expect(codes).toEqual(['wrong', 'right']);
      await turns(40);
      expect(JSON.stringify({ ...sessionStorage })).not.toContain('right');
      expect(sessionStorage.getItem(PLACE)).toContain('"login":"claude"');
    } finally {
      window.open = real;
    }
  });

  it('another way in the middle of a plan’s sign-in ends it and takes its empty login away', async () => {
    const machine = helloMachine();
    const ended: unknown[] = [];
    const { call } = machine.client;
    const client = {
      ...machine.client,
      call: (async (route: string, init: { params?: object } = {}) => {
        if (route === 'POST /v1/logins/sign-in') return signInFlow('awaiting-code');
        if (route === 'DELETE /v1/logins/sign-in/:flowId') return ended.push(init.params);
        return call(route as never, init as never);
      }) as unknown as typeof call,
    };
    await draw({ client });
    await press('[data-express-go="express"]');
    await press('[data-express-go="claude"]');
    await press('[data-step-next]');
    await turns();
    expect([...machine.logins]).toEqual(['claude']);
    await press('[data-step-back]');
    await turns();
    expect(ended).toEqual([{ flowId: 'f1' }]);
    expect([...machine.logins]).toEqual([]);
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
