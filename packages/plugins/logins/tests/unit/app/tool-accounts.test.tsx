/** The own accounts of a tool that signs in by itself: the rows on the Logins page, and "Add another account" under the tool's sign-in. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { noteClientDaemon, RouterProvider, WithSlotPanels } from '@ferretry/app/testing';
import { AddLoginPanel } from '../../../app/features/add-login-panel.tsx';
import { SignInsTab } from '../../../app/features/sign-ins-tab.tsx';
import { addToolAccount } from '../../../app/lib/tool-accounts.ts';
import type { ToolLoginList, ToolLoginView } from '../../../contract/index.ts';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../contract/testing/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';

let view: Mounted | undefined;
beforeEach(() => window.history.pushState({}, '', '/'));
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  window.history.pushState({}, '', '/');
});

const account = (over: Partial<Record<keyof ToolLoginView, unknown>> = {}): ToolLoginView =>
  ({
    id: 'kiro-work',
    harness: 'kiro',
    tool: 'Kiro',
    label: 'Work',
    signedIn: 'yes',
    usedBy: ['kiro-2'],
    ...over,
  }) as never;
const KIRO = [{ harness: 'kiro', tool: 'Kiro' }] as unknown as ToolLoginList['tools'];
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const LIST = 'GET /v1/logins/tool';
const EDIT = 'PATCH /v1/logins/tool/:loginId';
const REMOVE = 'DELETE /v1/logins/tool/:loginId';

/** Kiro's own card, as its plugin places it: it shows which account it was given, and a press says "signed in". */
const CARD = {
  plugin: 'kiro',
  id: 'sign-in',
  view: (props: object) => {
    const given = props as { account?: string; name?: string; onSignedIn?: () => void };
    return (
      <button type="button" data-card={given.account ?? 'this-computer'} onClick={() => given.onSignedIn?.()}>
        {given.name ?? 'This computer'}
      </button>
    );
  },
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 1)));
};
const find = (name: string) => view?.container.querySelector<HTMLElement>(`[data-tool-account${name}]`) ?? null;
const press = async (element: HTMLElement | null, what: string) => {
  await interact(() => must(element, what).click());
  await settle();
};
const text = () => view?.container.textContent ?? '';

/** A machine whose accounts the case moves, and every change it was asked for. */
function machine(accounts: ToolLoginView[], tools = KIRO, logins = [login()]) {
  const calls: Call[] = [];
  const now = { accounts, refuse: undefined as Error | undefined, folderStays: false, unreadable: false };
  const changed = (change: string) => (call: Call) => {
    if (now.refuse !== undefined) throw now.refuse;
    const id = call.params?.loginId ?? (call.body as { id: string }).id;
    if (change === 'removed') now.accounts = now.accounts.filter(item => item.id !== id);
    return { id, change, ...(now.folderStays ? { folderStays: true } : {}) };
  };
  const client = scripted(
    {
      'GET /v1/logins': loginList(...logins),
      'GET /v1/grants': OPEN,
      'GET /v1/logins/presets': {
        presets: REAL_PROVIDER_PRESET_CATALOG.presets,
        tools: [{ key: 'kiro', label: 'Kiro', ownSignIn: true, machine: true, accepts: ['api-key'] }],
      },
      [LIST]: () => {
        if (now.unreadable) throw new Error('no answer');
        return { toolLogins: now.accounts, tools };
      },
      'POST /v1/logins/tool': changed('added'),
      [EDIT]: changed('edited'),
      [REMOVE]: changed('removed'),
    },
    calls,
  );
  noteClientDaemon(client, 'ws');
  const did = () => calls.filter(call => /^(?:POST|PATCH|DELETE) /u.test(call.route));
  return { client, now, did };
}
const page = async (m: ReturnType<typeof machine>, hash = '') => {
  window.history.pushState({}, '', `/${hash}`);
  view = await mount(
    <WithSlotPanels slots={{ settings: [CARD] }}>
      <SignInsTab client={m.client} now={() => Date.parse('2026-12-30T10:00:00.000Z')} />
    </WithSlotPanels>,
  );
  await settle();
};

describe('the rows on the Logins page', () => {
  it('each account by its name, whether it is signed in and who uses it; one that is signed out says what to do and signs in there', async () => {
    const m = machine([
      account(),
      account({
        id: 'kiro-2',
        label: undefined,
        signedIn: 'no',
        usedBy: [],
        problem:
          'The Kiro account kiro-2 is not signed in. Sign in to kiro-2 in Settings, Logins, or choose another account at the runtime',
      }),
    ]);
    await page(m);
    expect(find('="kiro-work"')?.textContent).toContain('Kiro · Signed in · used by kiro-2');
    // One key login and the two accounts.
    expect(view?.container.querySelector('[data-logins-heading]')?.textContent).toContain('3 logins on');
    const second = must(find('="kiro-2"'), 'the second row');
    expect(second.querySelector('[data-tool-account-label]')?.textContent).toBe('kiro-2');
    expect(second.textContent).toContain('Signed out · no runtime uses it yet');
    expect(second.textContent).toContain('or choose another account at the runtime.');
    expect(find('-open-sign-in="kiro-work"')).toBeNull();
    await press(find('-open-sign-in="kiro-2"'), 'Sign in');
    expect(view?.container.querySelector('[data-card="kiro-2"]')?.textContent).toBe('kiro-2');
    // Signed in: the page asks the machine again.
    m.now.accounts = [account(), account({ id: 'kiro-2', label: undefined, usedBy: undefined })];
    await press(view?.container.querySelector<HTMLElement>('[data-card="kiro-2"]') ?? null, 'the card');
    expect(find('="kiro-2"')?.textContent).toContain('Kiro · Signed in');
  });

  it('switched off and on: what it means for a ferret that runs now is said', async () => {
    const m = machine([account()]);
    await page(m);
    const flip = () => find('-switch="kiro-work"')?.querySelector<HTMLElement>('button') ?? null;
    m.now.accounts = [account({ disabled: {}, problem: 'The Kiro account kiro-work is switched off' })];
    await press(flip(), 'the switch');
    expect(find('-off')?.textContent).toBe(
      'Off: no ferret starts on it. A ferret that runs now may stay signed in until it starts again.',
    );
    await press(flip(), 'the switch again');
    expect(m.did().map(call => call.body)).toEqual([{ disabled: true }, { disabled: false }]);
    m.now.refuse = new Error('not now');
    await press(flip(), 'refused');
    expect(find('-refusal')?.textContent).toContain('not now');
  });

  it('removed: asked first, kept with one press; gone, it says so, and so when its folder stays', async () => {
    const m = machine([account()]);
    await page(m);
    await press(find('-remove="kiro-work"'), 'Remove');
    expect(text()).toContain('Remove Work? Its sign-in on this computer is deleted. The account at Kiro stays.');
    await press(find('-keep'), 'Keep it');
    expect(m.did()).toEqual([]);
    await press(find('-remove="kiro-work"'), 'Remove');
    m.now.folderStays = true;
    await press(find('-remove-yes="kiro-work"'), 'the yes');
    expect(m.did().map(call => [call.route, call.params])).toEqual([[REMOVE, { loginId: 'kiro-work' }]]);
    expect(find('="kiro-work"')).toBeNull();
    expect(find('-removed')?.textContent).toBe(
      'Work is removed, but its folder on this computer could not be deleted.',
    );
  });

  it('a link that names an account opens its sign-in, and never says that the login is gone', async () => {
    await page(machine([account({ signedIn: 'no', problem: 'x' })]), '#machines/box/sign-ins/kiro-work');
    expect(view?.container.querySelector('[data-login-missing]')).toBeNull();
    expect(view?.container.querySelector('[data-card="kiro-work"]')).not.toBeNull();
    await view?.unmount();
    await page(machine([account()]), '#machines/box/sign-ins/nobody');
    expect(view?.container.querySelector('[data-login-missing]')).not.toBeNull();
  });

  it('nothing but an own account: the page does not say that there is no login', async () => {
    const m = machine([account()], KIRO, []);
    await page(m);
    expect(view?.container.querySelector('[data-logins-empty]')).toBeNull();
    expect(view?.container.querySelector('[data-logins-heading]')?.textContent).toContain('1 login on');
  });

  it('a list that cannot be read says so; one that is on screen stays when a later read fails', async () => {
    const m = machine([account()]);
    m.now.unreadable = true;
    await page(m);
    expect(find('s-failed')?.textContent).toContain('sign in by themselves could not be read');
    await view?.unmount();
    m.now.unreadable = false;
    await page(m);
    m.now.unreadable = true;
    await press(find('-switch="kiro-work"')?.querySelector<HTMLElement>('button') ?? null, 'the switch');
    expect(find('s-failed')).toBeNull();
    expect(find('="kiro-work"')?.textContent).toContain('Kiro · Signed in');
  });

  it('none of them: no group and no heading', async () => {
    await page(machine([]));
    expect(view?.container.querySelector('[data-tool-accounts]')).toBeNull();
  });
});

describe('Add another account', () => {
  const add = async (m: ReturnType<typeof machine>) => {
    window.history.pushState({}, '', '/d/ws/settings/logins');
    view = await mount(
      <WithSlotPanels slots={{ settings: [CARD] }}>
        <RouterProvider>
          <AddLoginPanel client={m.client} />
        </RouterProvider>
      </WithSlotPanels>,
    );
    await settle();
  };
  const type = async (words: string) => {
    const field = must(find('-name') as HTMLInputElement | null, 'the name');
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, words);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
  };

  it('a name, whose rules apply, then the sign-in of that very account, and the way to a runtime once it is signed in', async () => {
    const m = machine([account()]);
    await add(m);
    // This computer's own sign-in stands as it always did.
    expect(view?.container.querySelector('[data-card="this-computer"]')).not.toBeNull();
    expect(find('-rules')).toBeNull();
    await press(find('-add="kiro"'), 'Add another');
    expect(find('-rules')?.textContent).toBe(
      'This account follows AWS’s rules, not ours. A second account to get around a limit is not allowed. Ferretry never switches accounts for you. Read AWS’s rules',
    );
    expect(find('-rules')?.querySelector('a')?.getAttribute('href')).toBe('https://aws.amazon.com/agreement/');
    expect((find('-create="kiro"') as HTMLButtonElement | null)?.disabled).toBe(true);
    await type('Home');
    await press(find('-create="kiro"'), 'Add and sign in');
    expect(m.did().map(call => call.body)).toEqual([{ id: 'kiro-home', harness: 'kiro', label: 'Home' }]);
    expect(view?.container.querySelector('[data-card="kiro-home"]')?.textContent).toBe('Home');
    // The rules stand above the sign-in button.
    expect(find('-rules')).not.toBeNull();
    expect(find('-runtime')).toBeNull();
    await press(view?.container.querySelector<HTMLElement>('[data-card="kiro-home"]') ?? null, 'the card');
    expect(find('-runtime')?.getAttribute('href')).toContain(encodeURIComponent('add:kiro:kiro-home'));
  });

  it('refused by the machine: its own sentence, and no sign-in is offered', async () => {
    const m = machine([]);
    m.now.refuse = new Error('There is a login kiro-home here already');
    await add(m);
    await press(find('-add="kiro"'), 'Add another');
    await type('Home');
    await press(find('-create="kiro"'), 'Add and sign in');
    expect(text()).toContain('There is a login kiro-home here already');
    expect(view?.container.querySelector('[data-card="kiro-home"]')).toBeNull();
    await press(find('-cancel'), 'Cancel');
    expect(find('-add="kiro"')).not.toBeNull();
  });

  it('a computer that takes none says why, and offers no button', async () => {
    await add(
      machine([], [{ harness: 'kiro', tool: 'Kiro', refused: 'Only this computer’s own sign-in on a Mac' }] as never),
    );
    expect(find('-refused="kiro"')?.textContent).toBe('Only this computer’s own sign-in on a Mac.');
    expect(find('-add="kiro"')).toBeNull();
  });

  it('a name that is an address stays the label: the id, which stands in files and sentences, never holds it', async () => {
    const m = machine([account({ id: 'kiro-other' })]);
    expect(await addToolAccount(m.client, 'kiro', 'ada@studio.example')).toBe('kiro-other-2');
    expect(m.did()[0]?.body).toEqual({ id: 'kiro-other-2', harness: 'kiro', label: 'ada@studio.example' });
  });

  it('an id that a ferret of an earlier account still has is passed over: the next one is taken, and the shown name stays', async () => {
    const refusal = (code: string) => Object.assign(new Error(`refused: ${code}`), { status: 409, code });
    const m = machine([]);
    const used = new Set(['kiro-work', 'kiro-work-2']);
    const client = {
      ...m.client,
      call: async (route: string, init: { body?: unknown } = {}) => {
        if (route === 'POST /v1/logins/tool' && used.has((init.body as { id: string }).id))
          throw refusal('tool_login_used');
        return await m.client.call(route as never, init as never);
      },
    } as unknown as typeof m.client;
    expect(await addToolAccount(client, 'kiro', 'Work')).toBe('kiro-work-3');
    expect(m.did().map(call => call.body)).toEqual([{ id: 'kiro-work-3', harness: 'kiro', label: 'Work' }]);
    // It ends: a machine that refuses every id is believed, and any other refusal at once.
    for (const [code, times] of [
      ['tool_login_used', 20],
      ['tool_login_refused', 1],
    ] as const) {
      m.now.refuse = refusal(code);
      const before = m.did().length;
      await expect(addToolAccount(m.client, 'kiro', 'Work')).rejects.toThrow(code);
      expect(m.did().length - before).toBe(times);
    }
  });
});
