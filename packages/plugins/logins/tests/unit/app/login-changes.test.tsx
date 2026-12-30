import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { SignInsTab } from '../../../app/features/sign-ins-tab.tsx';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';

// Opening a login writes its address, so the window's hash is reset around every test here: the
// tab must never start on a page a previous test happened to leave behind, nor leave one behind.
beforeEach(() => {
  window.history.pushState({}, '', '/');
});
afterEach(() => {
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const LIST = 'GET /v1/logins';
const GRANTS = 'GET /v1/grants';
const STAGE = 'POST /v1/logins/changes';
const APPLY = 'POST /v1/logins/changes/:changeId/apply';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const STEP_UP = {
  capabilities: [{ capability: 'fleet', use: true, configure: false, configureRefusal: 'step-up-required' }],
};
const NOT_GRANTED = {
  capabilities: [{ capability: 'fleet', use: true, configure: false, configureRefusal: 'not-granted' }],
};

const staged = (change: unknown, extra: Record<string, unknown> = {}) => ({
  id: 'chg1',
  change,
  summary: 'Do it',
  consequences: [],
  expiresAt: '2026-11-01T10:15:00.000Z',
  state: 'pending',
  ...extra,
});

const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 2_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

const click = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await until(() => !(target as HTMLButtonElement).disabled, `${what} to be enabled`);
  await interact(() => target.click());
};

const type = async (element: Element | null, value: string): Promise<void> => {
  const input = must(element as HTMLInputElement | null, 'the field');
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const openPage = async (routes: Record<string, unknown>, calls: Call[] = []) => {
  // Start from the list: a remount inside one test must not open on the page the address still
  // names from the round before.
  window.history.pushState({}, '', '/');
  const client = scripted(routes, calls);
  noteClientDaemon(client, 'sign-ins-machine');
  const view = await mount(<SignInsTab client={client} now={() => Date.parse('2026-11-01T10:00:00.000Z')} />);
  await until(() => view.container.querySelector('[data-login-row]') !== null, 'the row');
  await click(view.container.querySelector('[data-login-row]'), 'the row');
  return view;
};

describe('changing a login from its page', () => {
  it('saves a label as one staged, applied change, and clears it with an empty one', async () => {
    const calls: Call[] = [];
    const view = await openPage(
      {
        [LIST]: loginList(login({ label: 'work' })),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.label', id: 'claude-you', label: 'Home' }),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    await type(view.container.querySelector('#login-label-claude-you'), 'Home');
    await click(view.container.querySelector('[data-login-label] [data-change-submit]'), 'Save label');
    await until(() => calls.some(call => call.route === APPLY), 'the apply');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({
      kind: 'login.label',
      id: 'claude-you',
      label: 'Home',
    });
    await type(view.container.querySelector('#login-label-claude-you'), '');
    await click(view.container.querySelector('[data-login-label] [data-change-submit]'), 'Save label');
    await until(() => calls.filter(call => call.route === STAGE).length === 2, 'the second stage');
    expect(calls.filter(call => call.route === STAGE)[1]?.body).toEqual({
      kind: 'login.label',
      id: 'claude-you',
      label: null,
    });
    await view.unmount();
  });

  it('sends a signed-in login to an address, says before Save what goes there, and takes it back', async () => {
    const calls: Call[] = [];
    const address = 'https://gateway.example';
    const routes = {
      [LIST]: loginList(login({ goesTo: {} })),
      [GRANTS]: OPEN,
      [STAGE]: staged({ kind: 'login.address', id: 'claude-you', address }),
      [APPLY]: { outcome: 'applied' },
    };
    const view = await openPage(routes, calls);
    expect(view.container.querySelector('[data-login-address] [data-change-submit]')).toBeNull();
    await type(view.container.querySelector('#login-address-claude-you'), address);
    expect(view.container.querySelector('[data-login-address-sends]')?.textContent).toContain(
      'Your sign-in itself is sent',
    );
    expect(view.container.querySelector('[data-login-address-old]')).toBeNull();
    await click(view.container.querySelector('[data-login-address] [data-change-submit]'), 'Save address');
    await until(() => calls.some(call => call.route === APPLY), 'the apply');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({
      kind: 'login.address',
      id: 'claude-you',
      address,
    });
    await view.unmount();

    const there = await openPage({ ...routes, [LIST]: loginList(login({ goesTo: { address } })) }, calls);
    expect(there.container.querySelector('[data-login-address-old]')).toBeNull();
    // Emptied or changed: before Save it says that a tool which runs may go on to the old one.
    for (const [next, sends] of [
      ['https://other.example', true],
      ['', false],
    ] as const) {
      await type(there.container.querySelector('#login-address-claude-you'), next);
      expect(there.container.querySelector('[data-login-address-sends]') !== null).toBe(sends);
      expect(there.container.querySelector('[data-login-address-old]')?.textContent).toContain(
        'may go on sending to the old address',
      );
    }
    await click(there.container.querySelector('[data-login-address] [data-change-submit]'), 'Save address');
    await until(() => calls.filter(call => call.route === STAGE).length === 2, 'the second stage');
    expect(calls.filter(call => call.route === STAGE)[1]?.body).toEqual({
      kind: 'login.address',
      id: 'claude-you',
      address: null,
    });
    await there.unmount();
  });

  it('offers no address on a login that names it among its variables', async () => {
    const view = await openPage({ [LIST]: loginList(login()), [GRANTS]: OPEN });
    expect(view.container.querySelector('[data-login-address]')).toBeNull();
    await view.unmount();
  });

  it('switches a login off with a reason and a wait, and back on', async () => {
    const calls: Call[] = [];
    const routes = {
      [LIST]: loginList(login()),
      [GRANTS]: OPEN,
      [STAGE]: staged({ kind: 'login.enable', id: 'claude-you' }),
      [APPLY]: { outcome: 'applied' },
    };
    const view = await openPage(routes, calls);
    await type(view.container.querySelector('#login-disable-reason-claude-you'), 'over budget');
    const wait = must(
      view.container.querySelector<HTMLElement>('[data-login-disable] [role="radiogroup"][aria-label="For how long"]'),
      'the wait',
    );
    const choices = Array.from(wait.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(choices.map(radio => radio.value)).toEqual(['until-on', '1h', '1d', '1w']);
    expect(Array.from(wait.querySelectorAll('label')).map(label => label.textContent)).toEqual([
      'No limit',
      '1 hour',
      '1 day',
      '1 week',
    ]);
    await interact(() => must(choices[2] ?? null, 'a day').click());
    await click(view.container.querySelector('[data-login-disable="on"] [data-change-submit]'), 'Switch off');
    await until(() => calls.some(call => call.route === STAGE), 'the stage');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({
      kind: 'login.disable',
      id: 'claude-you',
      reason: 'over budget',
      until: '2026-11-02T10:00:00.000Z',
    });
    await view.unmount();

    const offCalls: Call[] = [];
    const off = await openPage(
      {
        ...routes,
        [LIST]: loginList(login({ disabled: { reason: 'quota', source: 'login' } })),
      },
      offCalls,
    );
    expect(off.container.querySelector('[data-login-disabled-note]')?.textContent).toContain('Switched off: quota');
    await click(off.container.querySelector('[data-login-disable="off"] [data-change-submit]'), 'Switch back on');
    await until(() => offCalls.some(call => call.route === STAGE), 'the stage');
    expect(offCalls.find(call => call.route === STAGE)?.body).toEqual({ kind: 'login.enable', id: 'claude-you' });
    await off.unmount();
  });

  it('asks before signing out with the daemon’s own sentence, and changes nothing on "Keep signed in"', async () => {
    const calls: Call[] = [];
    const view = await openPage(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.signout', id: 'claude-you' }),
        [APPLY]: { outcome: 'signed-out', login: login() },
      },
      calls,
    );
    await click(view.container.querySelector('[data-login-sign-out-ask]'), 'Sign out…');
    expect(view.container.querySelector('[data-login-sign-out]')?.textContent).toContain('Sign out?');
    await click(view.container.querySelector('[data-sign-out-keep]'), 'Keep signed in');
    expect(view.container.querySelector('[data-login-sign-out]')).toBeNull();
    expect(calls.some(call => call.route === STAGE)).toBe(false);
    await click(view.container.querySelector('[data-login-sign-out-ask]'), 'Sign out…');
    await click(view.container.querySelector('[data-login-sign-out] [data-change-submit]'), 'Sign out');
    await until(() => calls.some(call => call.route === APPLY), 'the apply');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({ kind: 'login.signout', id: 'claude-you' });
    await view.unmount();
  });

  it('says a failed sign-out failed, in the harness’s words', async () => {
    const view = await openPage({
      [LIST]: loginList(login()),
      [GRANTS]: OPEN,
      [STAGE]: staged({ kind: 'login.signout', id: 'claude-you' }),
      [APPLY]: { outcome: 'sign-out-failed', reason: 'the harness could not sign out', login: login() },
    });
    await click(view.container.querySelector('[data-login-sign-out-ask]'), 'Sign out…');
    await click(view.container.querySelector('[data-login-sign-out] [data-change-submit]'), 'Sign out');
    await until(() => view.container.querySelector('[data-change-refusal]') !== null, 'the failure');
    expect(view.container.querySelector('[data-login-sign-out] [data-change-refusal]')?.textContent).toBe(
      'Could not sign out: the harness could not sign out',
    );
    await view.unmount();
  });

  it('says a held change is held for the owner, and names what it loosens', async () => {
    const calls: Call[] = [];
    const view = await openPage(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.signout', id: 'claude-you' }),
        [APPLY]: { outcome: 'held', sentences: ['raises the budget', 'widens a model'] },
      },
      calls,
    );
    await click(view.container.querySelector('[data-login-sign-out-ask]'), 'Sign out…');
    await click(view.container.querySelector('[data-login-sign-out] [data-change-submit]'), 'Sign out');
    await until(() => view.container.querySelector('[data-change-refusal]') !== null, 'the hold');
    expect(view.container.querySelector('[data-login-sign-out] [data-change-refusal]')?.textContent).toBe(
      'Not in effect yet, it waits for your OK: raises the budget; widens a model.',
    );
    await interact(() => publishHeldFiles('sign-ins-machine', new Map([['logins/claude-you.yaml', 'A3']])));
    expect(view.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
    expect(view.container.textContent).not.toMatch(/Settings › |config confirm/u);
    await click(view.container.querySelector('[data-held-decide-button]'), 'Decide');
    expect(requestOpens.take('sign-ins-machine')).toBe('A3');
    // Allowed: the sentence about waiting ends and the logins are read again.
    const reads = calls.filter(call => call.route === LIST).length;
    await interact(() => publishHeldFiles('sign-ins-machine', new Map()));
    await until(() => calls.filter(call => call.route === LIST).length > reads, 'the list read again');
    expect(view.container.querySelector('[data-change-refusal]')).toBeNull();
    await interact(() => publishHeldFiles('sign-ins-machine', undefined));
    await view.unmount();
  });

  it('writes the mark “Allow automatic moves” through one staged, applied change, and takes it away again', async () => {
    let allowed = false;
    const calls: Call[] = [];
    const view = await openPage(
      {
        [LIST]: () => loginList(login(allowed ? { allowAutoMove: true } : {})),
        [GRANTS]: OPEN,
        [STAGE]: (call: Call) => staged(call.body),
        [APPLY]: () => {
          allowed = !allowed;
          return { outcome: 'applied' };
        },
      },
      calls,
    );
    const mark = () => view.container.querySelector('[data-login-auto-move]');
    const toggle = () => view.container.querySelector<HTMLElement>('[data-login-auto-move] [role="switch"]');
    expect(mark()?.getAttribute('data-login-auto-move')).toBe('off');
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(mark()?.textContent).toContain('Allow automatic moves');

    await click(toggle(), 'the mark');
    await until(() => mark()?.getAttribute('data-login-auto-move') === 'on', 'the mark to read on');
    expect(calls.filter(call => call.route === STAGE).map(call => call.body)).toEqual([
      { kind: 'login.auto-move', id: 'claude-you', allowed: true },
    ]);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');

    await click(toggle(), 'the mark');
    await until(() => mark()?.getAttribute('data-login-auto-move') === 'off', 'the mark to read off');
    expect(calls.filter(call => call.route === STAGE)[1]?.body).toEqual({
      kind: 'login.auto-move',
      id: 'claude-you',
      allowed: false,
    });
    await view.unmount();
  });

  it('says the mark is held for the owner when someone but the owner turned it on, and keeps it reading off', async () => {
    const view = await openPage({
      [LIST]: loginList(login()),
      [GRANTS]: OPEN,
      [STAGE]: (call: Call) => staged(call.body),
      [APPLY]: { outcome: 'held', sentences: ['login "claude-you" is allowed for automatic moves'] },
    });
    await click(view.container.querySelector('[data-login-auto-move] [role="switch"]'), 'the mark');
    await until(() => view.container.querySelector('[data-login-auto-move-note]') !== null, 'the hold');
    expect(view.container.querySelector('[data-login-auto-move-note]')?.textContent).toContain(
      'it waits for your OK: login "claude-you" is allowed for automatic moves.',
    );
    expect(view.container.querySelector('[data-login-auto-move]')?.getAttribute('data-login-auto-move')).toBe('off');
    await view.unmount();
  });

  it('locks the mark for a caller who may never change a login, and says why', async () => {
    const view = await openPage({ [LIST]: loginList(login()), [GRANTS]: NOT_GRANTED });
    await until(
      () =>
        view.container.querySelector<HTMLButtonElement>('[data-login-auto-move] [role="switch"]')?.disabled === true,
      'the mark to lock',
    );
    expect(
      view.container.querySelector('[data-login-auto-move] [role="switch"]')?.getAttribute('title'),
    ).not.toBeNull();
    await view.unmount();
  });

  it('stages a removal first and shows the daemon’s consequences before it is confirmed', async () => {
    const calls: Call[] = [];
    const view = await openPage(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [STAGE]: staged(
          { kind: 'login.remove', id: 'claude-you' },
          { summary: 'Remove login claude-you', consequences: ['1 saved secret (ZAI_KEY) stays in the secret store.'] },
        ),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    await click(view.container.querySelector('[data-login-remove-ask]'), 'Remove this login…');
    await until(() => view.container.querySelector('[data-login-remove]') !== null, 'the confirm card');
    expect(view.container.querySelector('[data-login-remove]')?.textContent).toContain('ZAI_KEY');
    expect(calls.some(call => call.route === APPLY)).toBe(false);
    await click(view.container.querySelector('[data-login-remove] [data-change-submit]'), 'Remove');
    await until(() => calls.some(call => call.route === APPLY), 'the apply');
    expect(calls.find(call => call.route === APPLY)?.params).toEqual({ changeId: 'chg1' });
    await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'back at the list');
    await view.unmount();
  });

  it('shows a remote caller that needs a passkey the sentence, and still offers the button', async () => {
    const view = await openPage({ [LIST]: loginList(login()), [GRANTS]: STEP_UP });
    await until(() => view.container.querySelector('[data-change-step-up]') !== null, 'the passkey sentence');
    expect(view.container.querySelector('[data-change-step-up]')?.textContent).toBe(
      'box will ask you to confirm with your passkey when you save.',
    );
    await view.unmount();
  });

  it('disables every change button and gives the grant guidance for a caller that is not granted', async () => {
    const view = await openPage({ [LIST]: loginList(login()), [GRANTS]: NOT_GRANTED });
    await until(() => view.container.querySelector('[data-change-grant-refused]') !== null, 'the guidance');
    expect(view.container.querySelector('[data-change-grant-refused]')?.textContent).toContain(
      'switched off the agent fleet for paired devices',
    );
    const buttons = Array.from(view.container.querySelectorAll<HTMLButtonElement>('[data-change-submit]'));
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every(button => button.disabled)).toBe(true);
    await view.unmount();
  });
});

const openList = async (routes: Record<string, unknown>, calls: Call[] = []) => {
  window.history.pushState({}, '', '/');
  const view = await mount(
    <SignInsTab client={scripted(routes, calls)} now={() => Date.parse('2026-11-01T10:00:00.000Z')} />,
  );
  await until(() => view.container.querySelector('[data-login-card-wrap]') !== null, 'the card');
  return view;
};

describe('changing a login from its card on the list', () => {
  it('shows the on/off switch and Remove on the card, beside the row that opens the page', async () => {
    const view = await openList({ [LIST]: loginList(login()), [GRANTS]: OPEN });
    const card = must(view.container.querySelector('[data-login-card-wrap="claude-you"]'), 'the card');
    expect(card.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    expect(card.querySelector('[data-login-card-remove="claude-you"]')?.textContent).toBe('Remove');
    // Nothing interactive sits inside the row button.
    expect(card.querySelector('[data-login-row] button')).toBeNull();
    await view.unmount();
  });

  it('asks for a reason and a wait before switching off, and stages the same change as the page', async () => {
    const calls: Call[] = [];
    const view = await openList(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.disable', id: 'claude-you' }),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    await click(view.container.querySelector('[data-login-switch] button'), 'the switch');
    await click(view.container.querySelector('[data-login-disable="on"] [data-change-submit]'), 'Switch off');
    await until(() => calls.some(call => call.route === STAGE), 'the stage');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({ kind: 'login.disable', id: 'claude-you' });
    await view.unmount();
  });

  it('switches a login that is off back on at once', async () => {
    const calls: Call[] = [];
    const view = await openList(
      {
        [LIST]: loginList(login({ disabled: { source: 'login', reason: 'over budget' } })),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.enable', id: 'claude-you' }),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    const toggle = must(view.container.querySelector('[data-login-switch] button'), 'the switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await click(toggle, 'the switch');
    await until(() => calls.some(call => call.route === APPLY), 'the apply');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({ kind: 'login.enable', id: 'claude-you' });
    await view.unmount();
  });

  it('shows the daemon’s consequences first when Remove is pressed, then removes on the second press', async () => {
    const calls: Call[] = [];
    const view = await openList(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [STAGE]: staged(
          { kind: 'login.remove', id: 'claude-you' },
          { summary: 'Remove login claude-you', consequences: ['Its saved sign-in stays on this machine.'] },
        ),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    await click(view.container.querySelector('[data-login-card-remove]'), 'Remove');
    await until(() => view.container.querySelector('[data-login-remove]') !== null, 'the confirm card');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({ kind: 'login.remove', id: 'claude-you' });
    expect(calls.some(call => call.route === APPLY)).toBe(false);
    expect(view.container.querySelector('[data-login-remove]')?.textContent).toContain('saved sign-in stays');
    await click(view.container.querySelector('[data-login-remove] [data-change-submit]'), 'Remove');
    await until(() => calls.some(call => call.route === APPLY), 'the apply');
    await view.unmount();
  });

  it('folds the confirmation away when the login is kept, and gives the staged removal back', async () => {
    const calls: Call[] = [];
    const view = await openList(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.remove', id: 'claude-you' }),
        'DELETE /v1/logins/changes/:changeId': { discarded: true },
      },
      calls,
    );
    await click(view.container.querySelector('[data-login-card-remove]'), 'Remove');
    await until(() => view.container.querySelector('[data-login-remove]') !== null, 'the confirm card');
    await click(view.container.querySelector('[data-login-remove-keep]'), 'Keep it');
    await until(() => view.container.querySelector('[data-login-card-remove]') !== null, 'the Remove button again');
    expect(view.container.querySelector('[data-login-remove]')).toBeNull();
    await until(() => calls.some(call => call.route.startsWith('DELETE')), 'the staged removal given back');
    expect(calls.filter(call => call.route.startsWith('DELETE')).map(call => call.params)).toEqual([
      { changeId: 'chg1' },
    ]);
    await view.unmount();
  });

  it('stages a removal anew when the held one is gone, instead of applying the same dead id again', async () => {
    const calls: Call[] = [];
    let stages = 0;
    const gone = Object.assign(new Error('no login change with id chg1'), {
      status: 404,
      code: 'login_change_unknown',
    });
    const view = await openList(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [STAGE]: () => {
          stages += 1;
          return staged({ kind: 'login.remove', id: 'claude-you' }, { id: `chg${String(stages)}` });
        },
        [APPLY]: (call: Call) => (call.params?.changeId === 'chg1' ? gone : { outcome: 'applied' }),
        'DELETE /v1/logins/changes/:changeId': { discarded: true },
      },
      calls,
    );
    await click(view.container.querySelector('[data-login-card-remove]'), 'Remove');
    await until(() => view.container.querySelector('[data-login-remove]') !== null, 'the confirm card');
    await click(view.container.querySelector('[data-login-remove] [data-change-submit]'), 'Remove');
    await until(() => stages === 2, 'the removal staged anew');
    await until(() => view.container.querySelector('[data-login-remove]') !== null, 'the new confirm card');
    expect(view.container.querySelector('[data-login-remove-ran-out]')?.textContent).toBe(
      'The first one had run out. Press Remove once more.',
    );
    await click(view.container.querySelector('[data-login-remove] [data-change-submit]'), 'Remove again');
    await until(() => calls.some(call => call.route === APPLY && call.params?.changeId === 'chg2'), 'the new apply');
    await view.unmount();
  });

  it('keeps the staged removal through a declined passkey, so Remove can be pressed again, and gives back nothing then', async () => {
    const calls: Call[] = [];
    const declined = Object.assign(new Error('confirm with a passkey'), {
      status: 403,
      code: 'grant_step_up_required',
    });
    let accepted = false;
    const view = await openList(
      {
        [LIST]: loginList(login()),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.remove', id: 'claude-you' }),
        [APPLY]: () => (accepted ? { outcome: 'applied' } : declined),
        'DELETE /v1/logins/changes/:changeId': { discarded: true },
      },
      calls,
    );
    await click(view.container.querySelector('[data-login-card-remove]'), 'Remove');
    await until(() => view.container.querySelector('[data-login-remove]') !== null, 'the confirm card');
    await click(view.container.querySelector('[data-login-remove] [data-change-submit]'), 'Remove');
    await until(() => calls.some(call => call.route === APPLY), 'the first apply');
    await until(() => view.container.querySelector('[data-change-refusal]') !== null, 'the guidance');
    expect(view.container.querySelector('[data-login-remove]')).not.toBeNull();
    expect(calls.some(call => call.route.startsWith('DELETE'))).toBe(false);

    accepted = true;
    await click(view.container.querySelector('[data-login-remove] [data-change-submit]'), 'Remove again');
    await until(() => calls.filter(call => call.route === APPLY).length === 2, 'the second apply');
    expect(calls.filter(call => call.route === STAGE)).toHaveLength(1);
    expect(calls.some(call => call.route.startsWith('DELETE'))).toBe(false);
    await view.unmount();
  });
});

describe('the card acts are one at a time, honest about authority, and close when they are done', () => {
  const two = loginList(login(), login({ id: 'second', email: 'b@example.com' }));
  const wrap = (view: { container: Element }, id: string) =>
    must(view.container.querySelector(`[data-login-card-wrap="${id}"]`), `the ${id} card`);

  it('lets only one card act at a time, scopes a refusal to the card that asked, and cancels in every state', async () => {
    const calls: Call[] = [];
    const view = await openList(
      {
        [LIST]: two,
        [GRANTS]: OPEN,
        [STAGE]: (call: Call) =>
          (call.body as { id: string }).id === 'second'
            ? new Error('second cannot be removed')
            : staged(call.body, { summary: 'Remove login claude-you', consequences: ['It is forgotten.'] }),
      },
      calls,
    );
    // Remove the first: its confirmation opens, and the other card's controls wait.
    await click(wrap(view, 'claude-you').querySelector('[data-login-card-remove]'), 'Remove (first)');
    await until(() => wrap(view, 'claude-you').querySelector('[data-login-remove]') !== null, 'the confirmation');
    const secondRemove = wrap(view, 'second').querySelector<HTMLButtonElement>('[data-login-card-remove]');
    const secondSwitch = wrap(view, 'second').querySelector<HTMLButtonElement>('[data-login-switch] button');
    expect(secondRemove?.disabled).toBe(true);
    expect(secondSwitch?.disabled).toBe(true);
    // Keeping it frees the other card.
    await click(wrap(view, 'claude-you').querySelector('[data-login-remove-keep]'), 'Keep it');
    await until(() => wrap(view, 'claude-you').querySelector('[data-login-card-remove]') !== null, 'the button back');
    // The second is refused: the refusal shows under IT only, and it can still be cancelled.
    await click(wrap(view, 'second').querySelector('[data-login-card-remove]'), 'Remove (second)');
    await until(() => wrap(view, 'second').querySelector('[data-change-refusal]') !== null, 'the refusal');
    expect(wrap(view, 'claude-you').querySelector('[data-change-refusal]')).toBeNull();
    expect(wrap(view, 'claude-you').querySelector<HTMLButtonElement>('[data-login-card-remove]')?.disabled).toBe(true);
    await click(wrap(view, 'second').querySelector('[data-login-remove-keep]'), 'Keep it');
    await until(() => wrap(view, 'second').querySelector('[data-login-card-remove]') !== null, 'the button back');
    expect(wrap(view, 'second').querySelector('[data-change-refusal]')).toBeNull();
    expect(calls.some(call => call.route === APPLY)).toBe(false);
    await view.unmount();
  });

  it('keeps Remove off, and says why, for a caller the operator has not allowed — and stages nothing', async () => {
    const calls: Call[] = [];
    const view = await openList({ [LIST]: loginList(login()), [GRANTS]: NOT_GRANTED }, calls);
    await until(() => view.container.querySelector('[data-login-card-locked]') !== null, 'the explanation');
    const remove = must(view.container.querySelector<HTMLButtonElement>('[data-login-card-remove]'), 'Remove');
    expect(remove.disabled).toBe(true);
    expect(view.container.querySelector('[data-login-card-locked]')?.textContent).toContain('Remove is off here');
    await interact(() => remove.click());
    expect(calls.some(call => call.route === STAGE)).toBe(false);
    await view.unmount();
  });

  it('keeps Remove on for a caller who only needs a passkey, which the carrier asks for when it applies', async () => {
    const view = await openList({ [LIST]: loginList(login()), [GRANTS]: STEP_UP });
    await until(() => view.container.querySelector('[data-login-card-remove]') !== null, 'Remove');
    expect(view.container.querySelector<HTMLButtonElement>('[data-login-card-remove]')?.disabled).toBe(false);
    expect(view.container.querySelector('[data-login-card-locked]')).toBeNull();
    await view.unmount();
  });

  it('closes the switch-off form once it has applied, and does not bring it back on switching on again', async () => {
    let off = false;
    let kind = '';
    const view = await openList({
      [LIST]: () => loginList(login(off ? { disabled: { source: 'login', reason: 'over budget' } } : {})),
      [GRANTS]: OPEN,
      [STAGE]: (call: Call) => {
        kind = (call.body as { kind: string }).kind;
        return staged(call.body);
      },
      [APPLY]: () => {
        off = kind === 'login.disable';
        return { outcome: 'applied' };
      },
    });
    const state = () => view.container.querySelector('[data-login-switch]')?.getAttribute('data-login-switch-state');
    // On: the form opens on a tap, and is gone once the switch-off has applied.
    await click(view.container.querySelector('[data-login-switch] button'), 'the switch');
    await until(() => view.container.querySelector('[data-login-disable="on"]') !== null, 'the form');
    await click(view.container.querySelector('[data-login-disable="on"] [data-change-submit]'), 'Switch off');
    await until(() => state() === 'off', 'the switch to read off');
    expect(view.container.querySelector('[data-login-disable]')).toBeNull();
    // Off -> on: switched back on at once, and no form appears.
    await click(view.container.querySelector('[data-login-switch] button'), 'the switch');
    await until(() => state() === 'on', 'the switch to read on');
    expect(view.container.querySelector('[data-login-disable]')).toBeNull();
    await view.unmount();
  });
});
