/** Express as the person meets it: the pages, the one field, and what a press leaves on the machine. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, RouterProvider } from '@ferretry/app/testing';
import { ExpressFlow } from '../../../app/features/express/express-flow.tsx';
import { expressMachine, helloMachine, KEY } from '../../fixtures/express-machine.ts';

ensureDom();

let view: Mounted | undefined;
beforeEach(() => sessionStorage.clear());
afterEach(async () => {
  await view?.unmount();
  view = undefined;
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

  it('Back from a first ferret that could not start takes the login and its key away', async () => {
    const fake = expressMachine('ok');
    fake.logins.add('deepseek');
    fake.secrets.add('DEEPSEEK_API_KEY');
    const at = { at: 'ready', have: 'deepseek', tool: 'claude-code', login: 'deepseek', secret: 'DEEPSEEK_API_KEY' };
    sessionStorage.setItem('fy:onboarding:express:', JSON.stringify(at));
    await draw(fake);
    expect(text()).toContain('That did not work');
    await press('[data-step-back]');
    await turns();
    expect(text()).toContain('What do you have?');
    expect([[...fake.logins], [...fake.secrets]]).toEqual([[], []]);
  });

  it('shows the first real answer, and Start opens that ferret and ends Express for this tab', async () => {
    const at = { at: 'ready', have: 'deepseek', tool: 'claude-code', login: 'deepseek', secret: 'DEEPSEEK_API_KEY' };
    sessionStorage.setItem('fy:onboarding:express:', JSON.stringify(at));
    const opened: string[] = [];
    await draw(helloMachine(), undefined, (href, ferret) => opened.push(ferret, href));
    await turns(40);
    expect(find('[data-express-answer]')?.textContent).toBe('Hello! What should we build?');
    expect(text()).toContain('Juniper, your first ferret, just answered.');
    await press('[data-step-next]');
    expect(opened[0]).toBe('f1');
    expect(opened[1]).toContain('f1');
    expect(sessionStorage.getItem('fy:onboarding:express:')).toBe('{"at":"start"}');
  });

  it('a plan opens one page, takes one code back and goes on by itself; a refused code asks again', async () => {
    const at = '2026-12-22T19:00:00.000Z';
    const flow = (state: string, more: object = {}) => ({
      harness: 'claude-code',
      flowId: 'f1',
      loginId: 'claude',
      identity: 'claude-code:claude',
      startedAt: at,
      expiresAt: at,
      state,
      ...(state === 'complete' ? {} : { verificationUrl: 'https://claude.example.test/oauth' }),
      ...more,
    });
    const machine = helloMachine();
    const codes: unknown[] = [];
    const { call } = machine.client;
    const client = {
      ...machine.client,
      call: (async (route: string, init: { body?: { code?: string } } = {}) => {
        if (route === 'POST /v1/logins/sign-in') return flow('awaiting-code');
        if (route === 'POST /v1/logins/sign-in/:flowId') {
          codes.push(init.body?.code);
          return {
            outcome: 'accepted',
            flow: codes.length === 1 ? flow('awaiting-code', { lastCode: 'rejected' }) : flow('complete'),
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
      expect(sessionStorage.getItem('fy:onboarding:express:')).toContain('"login":"claude"');
    } finally {
      window.open = real;
    }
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
