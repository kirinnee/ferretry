import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { LoginListSchema } from '@ferretry/plugin-logins/contract';
import { afterEach, describe, expect, it } from 'bun:test';
import { RemoveLoginInUse } from '../../../../../../app/features/fleet/runtimes/remove-login-in-use.tsx';
import { RuntimeCatalogSchema } from '../../../../../../contract/index.ts';
import { chooseStarting, labelOf, openBox, optionsOpen } from '../../../../support/select-box.ts';
import { interact, type Mounted, mount as mountView, must } from '../../../../support/dom.ts';
import {
  type Call,
  CHANGE_ID,
  credential,
  DATA,
  machine,
  READS,
  runtime,
  type Route,
  scripted,
  stagedFrom,
  withStatus,
} from '../account-support.ts';

const PROPOSE = 'POST /v1/runtimes/proposals';
const APPLY = `POST /v1/runtimes/proposals/${CHANGE_ID}/apply`;
const SENTENCE = 'Moves claude-work to login claude-spare, starting with it the next time it launches.';
const REMOVED = { outcome: 'login-changed', result: 'applied', summary: 'Removed.' };
const refused = (message: string) =>
  Object.assign(new Error('No.'), { status: 409, code: 'fleet_change_refused', message });

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const click = async (container: ParentNode, selector: string): Promise<void> => {
  await interact(() => must(container.querySelector<HTMLElement>(selector), selector).click());
  await settle();
};

const logins = (...each: ReturnType<typeof credential>[]) =>
  LoginListSchema.parse({ format: 1, machine: 'studio-mac', logins: each });
const catalog = (...each: ReturnType<typeof runtime>[]) =>
  RuntimeCatalogSchema.parse({ format: 'present', runtimes: each });
const onLogin = (name: string, id = 'claude-work') =>
  runtime({ name, credential: { id, store: 'ferretry', status: 'ready' } });

const work = (usedBy: string[], extra: Record<string, unknown> = {}) =>
  credential({ id: 'claude-work', label: 'work', usedBy, ...extra });
const spare = credential({ id: 'claude-spare', label: 'spare' });

type Data = { credentials: ReturnType<typeof logins>; runtimes: ReturnType<typeof catalog> };
interface Options {
  readonly data: Data;
  readonly routes?: Record<string, Route>;
  readonly defaultRuntime?: string | null;
}

const open = async ({ data, routes, defaultRuntime = null }: Options) => {
  const calls: Call[] = [];
  const events: string[] = [];
  // What the daemon holds now: a route may change it, and the next read shows it.
  const state: Data = { ...data };
  const client = scripted(
    {
      ...READS({ ...DATA, ...data }),
      'GET /v1/logins': () => state.credentials,
      'GET /v1/runtimes': () => state.runtimes,
      'GET /v1/runtimes/machine': machine({ defaultRuntime }),
      [PROPOSE]: (call: Call) => ({
        ...stagedFrom(call),
        summary: 'Remove login claude-work, switching 1 runtime to claude-spare',
        consequences: [SENTENCE, '1 ferret is running on that runtime. It keeps running.'],
      }),
      [APPLY]: REMOVED,
      ...routes,
    },
    calls,
  );
  noteClientDaemon(client, 'logins-machine');
  const view = await mountView(
    <RemoveLoginInUse
      client={client}
      loginId="claude-work"
      name="work"
      onRemoved={() => events.push('removed')}
      onKeep={() => events.push('kept')}
    />,
  );
  mounted.push(view);
  await settle();
  const sent = (): unknown[] =>
    calls.filter(call => call.route === PROPOSE).map(call => (call.body as { change: unknown }).change);
  return { view, calls, events, sent, state };
};

const row = (view: Mounted, name: string): Element =>
  must(view.container.querySelector(`[data-login-remove-runtime="${name}"]`), name);
const box = (view: Mounted, name: string): Element =>
  must(row(view, name).querySelector('[role="combobox"]'), 'its choice');
const pickFirstReal = async (host: Element): Promise<void> => {
  await openBox(host);
  const option = must(
    optionsOpen().find(each => !labelOf(each).startsWith('Choose')),
    'a real option',
  );
  await interact(() => option.click());
};
const shown = (view: Mounted, name: string): string => box(view, name).textContent ?? '';
const check = (view: Mounted): HTMLButtonElement =>
  must(view.container.querySelector<HTMLButtonElement>('[data-login-remove-check]'), 'check');
const said = (view: Mounted): string => view.container.textContent ?? '';

describe('removing a login a runtime still uses', () => {
  it('chooses nothing beforehand; a move shows the daemon’s sentences and the order, then removes in one apply', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
    });
    expect(shown(view.view, 'claude-work')).toContain('Choose');
    expect(check(view.view).disabled).toBe(true);
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    expect(view.sent()).toEqual([
      { kind: 'credential.remove', id: 'claude-work', switchRuntimes: { 'claude-work': 'claude-spare' } },
    ]);
    expect(said(view.view)).toContain(SENTENCE);
    expect(said(view.view)).toContain('1 ferret is running on that runtime. It keeps running.');
    expect(said(view.view)).toContain(
      'The runtimes are changed first. If the login then cannot be removed, that change stays.',
    );
    expect(view.events).toEqual([]);
    const red = must(view.view.container.querySelector<HTMLElement>('[data-change-submit]'), 'the red button');
    expect(red.textContent).toBe('Remove login');
    await interact(() => red.click());
    await settle();
    expect(view.events).toEqual(['removed']);
  });

  it('asks about each of two runtimes, and sends a move and a removal together', async () => {
    const view = await open({
      data: {
        credentials: logins(work(['claude-a', 'claude-b']), spare),
        runtimes: catalog(onLogin('claude-a'), onLogin('claude-b')),
      },
    });
    await chooseStarting(box(view.view, 'claude-a'), 'Move to');
    expect(check(view.view).disabled).toBe(true);
    await chooseStarting(box(view.view, 'claude-b'), 'Remove it with this login');
    await click(view.view.container, '[data-login-remove-check]');
    expect(view.sent()).toEqual([
      {
        kind: 'credential.remove',
        id: 'claude-work',
        switchRuntimes: { 'claude-a': 'claude-spare' },
        removeRuntimes: ['claude-b'],
      },
    ]);
  });

  it('offers only a login that is ready: not one that needs a sign-in, is due a refresh, is checked or is off', async () => {
    const view = await open({
      data: {
        credentials: logins(
          work(['claude-work']),
          spare,
          credential({ id: 'signed-out', label: 'signed out', ...withStatus('needs_sign_in') }),
          credential({ id: 'due', label: 'due', ...withStatus('refresh_due') }),
          credential({ id: 'checking', label: 'checking', ...withStatus('checking') }),
          credential({ id: 'off', label: 'off', disabled: { source: 'login' } }),
        ),
        runtimes: catalog(onLogin('claude-work')),
      },
    });
    await openBox(box(view.view, 'claude-work'));
    expect(
      optionsOpen()
        .map(labelOf)
        .filter(label => label.startsWith('Move to')),
    ).toHaveLength(1);
  });

  it('no ready login: says so, offers only "Remove it with this login", and chooses nothing', async () => {
    const view = await open({
      data: {
        credentials: logins(
          work(['claude-work']),
          credential({ id: 'claude-spare', label: 'spare', ...withStatus('needs_sign_in') }),
        ),
        runtimes: catalog(onLogin('claude-work')),
      },
    });
    expect(shown(view.view, 'claude-work')).toContain('Choose');
    expect(check(view.view).disabled).toBe(true);
    await openBox(box(view.view, 'claude-work'));
    expect(
      optionsOpen()
        .map(labelOf)
        .filter(label => label.startsWith('Move to')),
    ).toEqual([]);
    expect(optionsOpen().map(labelOf)).toContain('Remove it with this login');
    expect(view.view.container.querySelector('[data-login-remove-no-target]')?.textContent).toContain(
      'No other login of the same kind is ready.',
    );
  });

  it('a ready key of another company is not offered to a runtime on a sign-in', async () => {
    const view = await open({
      data: {
        credentials: logins(
          work(['claude-work']),
          credential({
            id: 'zai-key',
            label: 'zai key',
            store: 'environment',
            environment: {
              preset: { id: 'zai', label: 'zai', docs: 'https://example.test/zai' },
              variables: [],
              quotaSource: 'zai-coding-plan',
              missingSecrets: [],
              test: { available: false, reason: 'No test.' },
            },
          }),
        ),
        runtimes: catalog(onLogin('claude-work')),
      },
    });
    await openBox(box(view.view, 'claude-work'));
    expect(
      optionsOpen()
        .map(labelOf)
        .filter(label => label.startsWith('Move to')),
    ).toEqual([]);
    expect(view.view.container.querySelector('[data-login-remove-no-target]')?.textContent).toContain('same kind');
  });

  it('says why only logins of the same kind are offered, and names a runtime Ferretry made that goes along', async () => {
    const view = await open({
      data: {
        credentials: logins(work(['claude-work', 'made-one'], { usedByDerived: ['made-one'] }), spare),
        runtimes: catalog(onLogin('claude-work'), onLogin('made-one')),
      },
    });
    expect(view.view.container.querySelector('[data-login-remove-kind]')?.textContent).toContain(
      'Only logins of the same kind are offered, because another company has other models.',
    );
    expect(view.view.container.querySelector('[data-login-remove-made]')?.textContent).toContain('made by Ferretry');
    expect(view.view.container.querySelector('[data-login-remove-runtime="made-one"]')).toBeNull();
  });

  it('no other login of the tool: only "Remove it with this login"', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work'])), runtimes: catalog(onLogin('claude-work')) },
    });
    await openBox(box(view.view, 'claude-work'));
    expect(
      optionsOpen()
        .map(labelOf)
        .filter(label => label.startsWith('Move to')),
    ).toEqual([]);
    expect(view.view.container.querySelector('[data-login-remove-no-target]')).not.toBeNull();
  });

  it('asks for another default when the default runtime is removed; none is chosen for the person', async () => {
    const view = await open({
      defaultRuntime: 'claude-work',
      data: {
        credentials: logins(work(['claude-work']), spare),
        runtimes: catalog(onLogin('claude-work'), runtime({ name: 'claude-other' })),
      },
    });
    expect(view.view.container.querySelector('[data-login-remove-default]')).toBeNull();
    await chooseStarting(box(view.view, 'claude-work'), 'Remove it with this login');
    const defaults = must(view.view.container.querySelector('[data-login-remove-default]'), 'the default');
    expect(defaults.textContent).toContain('Choose');
    expect(check(view.view).disabled).toBe(true);
    await pickFirstReal(must(defaults.querySelector('[role="combobox"]'), 'its box'));
    await click(view.view.container, '[data-login-remove-check]');
    expect(view.sent()).toEqual([
      { kind: 'credential.remove', id: 'claude-work', removeRuntimes: ['claude-work'], defaultRuntime: 'claude-other' },
    ]);
  });

  it('refused: never says removed; the daemon’s sentence stays, the page is read again and says what is true', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
      routes: {
        [APPLY]: () => {
          throw refused('The login could not be removed.');
        },
      },
    });
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    const reads = view.calls.filter(call => call.route === 'GET /v1/logins').length;
    await click(view.view.container, '[data-change-submit]');
    expect(view.events).toEqual([]);
    expect(said(view.view)).toContain('The login could not be removed.');
    expect(said(view.view)).toContain('Claude · work is still on this login.');
    expect(said(view.view)).toContain('The login is still here.');
    expect(view.calls.filter(call => call.route === 'GET /v1/logins').length).toBeGreaterThan(reads);
  });

  it('the passkey window closed without a proof: the step stays, says it was not confirmed, the button works again, nothing says removed', async () => {
    let asked = 0;
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
      routes: {
        [APPLY]: () => {
          asked += 1;
          if (asked > 1) return REMOVED;
          throw Object.assign(
            new Error(
              'to remove this login from this device, confirm with a passkey: it changes settings that need your OK, and one passkey covers all of it',
            ),
            { status: 403, code: STEP_UP_REQUIRED_CODE },
          );
        },
      },
    });
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    await click(view.view.container, '[data-change-submit]');
    expect(view.events).toEqual([]);
    expect(view.view.container.querySelector('[data-change-refusal]')?.textContent).toBe(
      'Nothing was changed, because it was not confirmed with a passkey.',
    );
    expect(view.view.container.querySelector('[data-change-submit]')).not.toBeNull();
    expect(view.view.container.querySelector('[data-change-submit]')?.hasAttribute('disabled')).toBe(false);
    expect(said(view.view)).not.toContain('The login is gone');
    // The second press applies the SAME staged change (one stage, the same apply route twice) and now it lands, once.
    await click(view.view.container, '[data-change-submit]');
    expect(asked).toBe(2);
    expect(view.calls.filter(call => call.route === PROPOSE)).toHaveLength(1);
    expect(view.events).toEqual(['removed']);
  });

  it('held after the runtimes were changed: says they moved, that the login waits, and is not "removed"', async () => {
    const holder: { view?: Awaited<ReturnType<typeof open>> } = {};
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
      routes: {
        [APPLY]: () => {
          // The runtimes landed first; the login is held for the owner.
          if (holder.view !== undefined) {
            holder.view.state.runtimes = catalog(onLogin('claude-work', 'claude-spare'));
            holder.view.state.credentials = logins(work([]), spare);
          }
          return { outcome: 'login-changed', result: 'held', sentences: ['A budget is removed.'], summary: 'Held.' };
        },
      },
    });
    holder.view = view;
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    await click(view.view.container, '[data-change-submit]');
    expect(view.events).toEqual([]);
    expect(said(view.view)).toContain('A budget is removed.');
    expect(said(view.view)).toContain('Claude · work moved to Claude · spare.');
    expect(said(view.view)).toContain('The login stays until you allow it.');
    expect(said(view.view)).not.toContain('is gone');
    // One Decide for this login's own file; once it is allowed and the login is gone, the card hears it.
    await interact(() => publishHeldFiles('logins-machine', new Map([['logins/claude-work.yaml', 'A3']])));
    expect(view.view.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
    await click(view.view.container, '[data-held-decide-button]');
    expect(requestOpens.take('logins-machine')).toBe('A3');
    expect(view.events).toEqual([]);
    view.state.credentials = logins(spare);
    await interact(() => publishHeldFiles('logins-machine', new Map()));
    await settle();
    expect(view.events).toEqual(['removed']);
    await interact(() => publishHeldFiles('logins-machine', undefined));
  });

  it('lost answer: never says removed; reads again and says the runtime moved and the login is still here', async () => {
    const holder: { view?: Awaited<ReturnType<typeof open>> } = {};
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
      routes: {
        [APPLY]: () => {
          // The move landed, then the answer was lost.
          if (holder.view !== undefined) {
            holder.view.state.runtimes = catalog(onLogin('claude-work', 'claude-spare'));
            holder.view.state.credentials = logins(work([]), spare);
          }
          throw new Error('the connection dropped');
        },
      },
    });
    holder.view = view;
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    await click(view.view.container, '[data-change-submit]');
    expect(view.events).toEqual([]);
    expect(said(view.view)).toContain('connection dropped');
    expect(said(view.view)).toContain('Claude · work moved to Claude · spare.');
    expect(said(view.view)).toContain('The login is still here.');
  });

  it('a runtime another device added: the stage is refused, the page reads again, asks anew for the new one and keeps the first choice', async () => {
    const holder: { view?: Awaited<ReturnType<typeof open>> } = {};
    let refusals = 1;
    const view = await open({
      data: { credentials: logins(work(['claude-a']), spare), runtimes: catalog(onLogin('claude-a')) },
      routes: {
        [PROPOSE]: (call: Call) => {
          if (refusals > 0) {
            refusals -= 1;
            if (holder.view !== undefined) {
              holder.view.state.credentials = logins(work(['claude-a', 'claude-new']), spare);
              holder.view.state.runtimes = catalog(onLogin('claude-a'), onLogin('claude-new'));
            }
            throw refused(
              '1 runtime still uses this login (claude-new). Switch it to another login or remove it first.',
            );
          }
          return { ...stagedFrom(call), summary: 'Remove login claude-work', consequences: [SENTENCE] };
        },
      },
    });
    holder.view = view;
    await chooseStarting(box(view.view, 'claude-a'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    expect(said(view.view)).toContain('Switch it to another login or remove it first.');
    expect(shown(view.view, 'claude-a')).toContain('Move to');
    expect(shown(view.view, 'claude-new')).toContain('Choose');
    expect(check(view.view).disabled).toBe(true);
    await chooseStarting(box(view.view, 'claude-new'), 'Remove it with this login');
    await click(view.view.container, '[data-login-remove-check]');
    expect(view.sent().at(-1)).toEqual({
      kind: 'credential.remove',
      id: 'claude-work',
      switchRuntimes: { 'claude-a': 'claude-spare' },
      removeRuntimes: ['claude-new'],
    });
  });

  it('a target that is no longer ready after a refused stage: the choice is dropped and asked anew', async () => {
    const holder: { view?: Awaited<ReturnType<typeof open>> } = {};
    const view = await open({
      data: { credentials: logins(work(['claude-a']), spare), runtimes: catalog(onLogin('claude-a')) },
      routes: {
        [PROPOSE]: () => {
          if (holder.view !== undefined) {
            holder.view.state.credentials = logins(
              work(['claude-a']),
              credential({ id: 'claude-spare', label: 'spare', ...withStatus('needs_sign_in') }),
            );
          }
          throw refused('login claude-spare needs a sign-in. Sign it in first, or pick a login that is ready.');
        },
      },
    });
    holder.view = view;
    await chooseStarting(box(view.view, 'claude-a'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    expect(said(view.view)).toContain('needs a sign-in');
    expect(shown(view.view, 'claude-a')).toContain('Choose');
    expect(check(view.view).disabled).toBe(true);
  });

  const proposeWith = (runtimes: unknown[]) => (call: Call) => ({
    ...stagedFrom(call),
    summary: 'Remove login Claude · work',
    consequences: [SENTENCE],
    preview: { kind: 'apply', operations: [], documents: [], runtimes },
  });

  it('a moved runtime that could not start afterwards is said before the red button, and the button stays off', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
      routes: {
        [PROPOSE]: proposeWith([
          {
            name: 'claude-work',
            harness: 'claude-code',
            launch: { available: false, reason: 'Login claude-spare serves none of the models Claude · work uses.' },
          },
        ]),
      },
    });
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    expect(said(view.view)).toContain('Login claude-spare serves none of the models Claude · work uses.');
    expect(view.view.container.querySelector('[data-login-remove-stuck]')).not.toBeNull();
    expect(
      must(view.view.container.querySelector<HTMLButtonElement>('[data-change-submit]'), 'the red button').disabled,
    ).toBe(true);
  });

  it('holds the phone touch size (44 px) on every control of the asking and choosing steps, so it cannot come back', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
    });
    // jsdom has no layout, so the floor is read where it is written: the buttons carry the phone floor, the choice fields the
    // important one (their own class sets a height). The pictures run measures the real heights at 390 at all three steps.
    const floors = (): string[] =>
      [
        ...view.view.container.querySelectorAll<HTMLElement>(
          '[data-login-remove-in-use] button, [data-login-remove-in-use] [role="combobox"]',
        ),
      ]
        .filter(each => !/(^|\s)min-h-\[44px\]|max-sm:!min-h-\[44px\]/u.test(each.className))
        .map(each => (each.textContent ?? '').trim());
    expect(floors()).toEqual([]); // step 1: asking
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    expect(floors()).toEqual([]); // step 2: chosen, before the check
  });

  it('a moved runtime that can start is said so, and the red button is on', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
      routes: {
        [PROPOSE]: proposeWith([{ name: 'claude-work', harness: 'claude-code', launch: { available: true } }]),
      },
    });
    expect(
      view.view.container.querySelector('[data-login-remove-runtime="claude-work"] [data-login-remove-runtime-name]')
        ?.textContent,
    ).toBe('claude-work');
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    expect(said(view.view)).toContain('claude-work: can start after the move.');
    expect(
      must(view.view.container.querySelector<HTMLButtonElement>('[data-change-submit]'), 'the red button').disabled,
    ).toBe(false);
  });

  it('a same-name runtime that is a new one is not staged: it stops with a sentence and asks again', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
    });
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    // Another device removed it and made one by the same name: a new id.
    view.state.runtimes = catalog({ ...onLogin('claude-work'), id: 'rt-new-id' });
    await click(view.view.container, '[data-login-remove-check]');
    expect(view.calls.some(call => call.route === PROPOSE)).toBe(false);
    expect(said(view.view)).toContain('changed while you were looking');
    expect(shown(view.view, 'claude-work')).toContain('Choose');
  });

  it('a page that cannot be read again switches the choices off until it is read', async () => {
    let reads = 0;
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
      routes: {
        'GET /v1/logins': () => {
          reads += 1;
          if (reads > 1) throw new Error('the connection dropped');
          return logins(work(['claude-work']), spare);
        },
      },
    });
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    expect(view.calls.some(call => call.route === PROPOSE)).toBe(false);
    expect(check(view.view).disabled).toBe(true);
    expect(view.view.container.querySelector('[data-login-remove-reread]')).not.toBeNull();
    expect((box(view.view, 'claude-work') as HTMLButtonElement).disabled).toBe(true);
  });

  it('after a refused apply the choices that no longer fit are cleared', async () => {
    const holder: { view?: Awaited<ReturnType<typeof open>> } = {};
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
      routes: {
        [APPLY]: () => {
          if (holder.view !== undefined)
            holder.view.state.credentials = logins(
              work(['claude-work']),
              credential({ id: 'claude-spare', label: 'spare', ...withStatus('needs_sign_in') }),
            );
          throw refused('The login could not be removed.');
        },
      },
    });
    holder.view = view;
    await chooseStarting(box(view.view, 'claude-work'), 'Move to');
    await click(view.view.container, '[data-login-remove-check]');
    await click(view.view.container, '[data-change-submit]');
    expect(shown(view.view, 'claude-work')).toContain('Choose');
  });

  it('keeps the login when asked', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onLogin('claude-work')) },
    });
    await click(view.view.container, '[data-login-remove-keep]');
    expect(view.events).toEqual(['kept']);
    expect(view.calls.some(call => call.route === PROPOSE)).toBe(false);
  });
});
