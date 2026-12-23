import { LoginListSchema } from '@ferretry/plugin-logins/contract';
import { afterEach, describe, expect, it } from 'bun:test';
import { RemoveLoginInUse } from '../../../../../../app/features/fleet/runtimes/remove-login-in-use.tsx';
import { RuntimeCatalogSchema } from '../../../../../../contract/index.ts';
import { chooseStarting, labelOf, openBox, optionsOpen } from '../../../../support/select-box.ts';
import { interact, type Mounted, mount as mountView, must } from '../../../../support/dom.ts';
import {
  type Call,
  CHANGE_ID,
  COMMITTED,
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
const onWork = (name: string) =>
  runtime({ name, credential: { id: 'claude-work', store: 'ferretry', status: 'ready' } });

const work = (usedBy: string[], extra: Record<string, unknown> = {}) =>
  credential({ id: 'claude-work', label: 'work', usedBy, ...extra });
const spare = credential({ id: 'claude-spare', label: 'spare' });

interface Options {
  readonly data: { credentials: ReturnType<typeof logins>; runtimes: ReturnType<typeof catalog> };
  readonly routes?: Record<string, Route>;
  readonly defaultRuntime?: string | null;
}

const open = async ({ data, routes, defaultRuntime = null }: Options) => {
  const calls: Call[] = [];
  const events: string[] = [];
  const client = scripted(
    {
      ...READS({ ...DATA, ...data }),
      'GET /v1/runtimes/machine': machine({ defaultRuntime }),
      [PROPOSE]: (call: Call) => ({
        ...stagedFrom(call),
        summary: 'Remove login claude-work, switching 1 runtime to claude-spare',
        consequences: [SENTENCE, '1 ferret is running on that runtime. It keeps running.'],
      }),
      [APPLY]: COMMITTED,
      ...routes,
    },
    calls,
  );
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
  return { view, calls, events, sent };
};

const row = (view: Mounted, name: string): Element =>
  must(view.container.querySelector(`[data-login-remove-runtime="${name}"]`), name);
const box = (view: Mounted, name: string): Element =>
  must(row(view, name).querySelector('[role="combobox"]'), 'its choice');
const shown = (view: Mounted, name: string): string => box(view, name).textContent ?? '';

describe('removing a login a runtime still uses', () => {
  it('moves the one runtime to the first ready login, shows the daemon’s sentences, then removes in one apply', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onWork('claude-work')) },
    });
    expect(shown(view.view, 'claude-work')).toContain('Move to');
    await click(view.view.container, '[data-login-remove-check]');
    expect(view.sent()).toEqual([
      { kind: 'credential.remove', id: 'claude-work', switchRuntimes: { 'claude-work': 'claude-spare' } },
    ]);
    expect(view.view.container.textContent).toContain(SENTENCE);
    expect(view.view.container.textContent).toContain('1 ferret is running on that runtime. It keeps running.');
    expect(view.events).toEqual([]);
    const red = must(view.view.container.querySelector<HTMLElement>('[data-change-submit]'), 'the red button');
    expect(red.textContent).toBe('Remove login');
    await interact(() => red.click());
    await settle();
    expect(view.calls.some(call => call.route === APPLY || call.route.endsWith('/apply'))).toBe(true);
    expect(view.events).toEqual(['removed']);
  });

  it('asks about each of two runtimes, and sends a move and a removal together', async () => {
    const view = await open({
      data: {
        credentials: logins(work(['claude-a', 'claude-b']), spare),
        runtimes: catalog(onWork('claude-a'), onWork('claude-b')),
      },
    });
    await chooseStarting(box(view.view, 'claude-b'), 'Remove it too');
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

  it('chooses nothing when no login is ready, marks one that needs sign-in, and waits for the person', async () => {
    const view = await open({
      data: {
        credentials: logins(
          work(['claude-work']),
          credential({ id: 'claude-spare', label: 'spare', ...withStatus('needs_sign_in') }),
        ),
        runtimes: catalog(onWork('claude-work')),
      },
    });
    expect(shown(view.view, 'claude-work')).toContain('Choose');
    const check = must(view.view.container.querySelector<HTMLButtonElement>('[data-login-remove-check]'), 'check');
    expect(check.disabled).toBe(true);
    await openBox(box(view.view, 'claude-work'));
    expect(
      optionsOpen()
        .map(labelOf)
        .some(label => label.includes('Move to') && label.includes('needs sign-in')),
    ).toBe(true);
  });

  it('offers only "Remove it too" when no other login drives the tool', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work'])), runtimes: catalog(onWork('claude-work')) },
    });
    await openBox(box(view.view, 'claude-work'));
    expect(
      optionsOpen()
        .map(labelOf)
        .filter(label => label.startsWith('Move to')),
    ).toEqual([]);
    expect(optionsOpen().map(labelOf)).toContain('Remove it too');
    expect(view.view.container.querySelector('[data-login-remove-no-target]')).not.toBeNull();
  });

  it('asks for another default when the default runtime is removed, and sends it', async () => {
    const view = await open({
      defaultRuntime: 'claude-work',
      data: {
        credentials: logins(work(['claude-work']), spare),
        runtimes: catalog(onWork('claude-work'), runtime({ name: 'claude-other' })),
      },
    });
    expect(view.view.container.querySelector('[data-login-remove-default]')).toBeNull();
    await chooseStarting(box(view.view, 'claude-work'), 'Remove it too');
    expect(view.view.container.querySelector('[data-login-remove-default]')).not.toBeNull();
    await click(view.view.container, '[data-login-remove-check]');
    expect(view.sent()).toEqual([
      { kind: 'credential.remove', id: 'claude-work', removeRuntimes: ['claude-work'], defaultRuntime: 'claude-other' },
    ]);
  });

  it('never says removed when the daemon refuses; it shows the sentence and reads the page again', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onWork('claude-work')) },
      routes: {
        [APPLY]: () => {
          throw Object.assign(new Error('No.'), {
            status: 409,
            code: 'fleet_change_refused',
            message: 'The login could not be removed.',
          });
        },
      },
    });
    await click(view.view.container, '[data-login-remove-check]');
    const before = view.calls.filter(call => call.route === 'GET /v1/logins').length;
    await click(view.view.container, '[data-change-submit]');
    expect(view.events).toEqual([]);
    expect(view.view.container.textContent).toContain('The login could not be removed.');
    expect(view.calls.filter(call => call.route === 'GET /v1/logins').length).toBe(before + 1);
  });

  it('never says removed when the daemon holds the removal for the owner', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onWork('claude-work')) },
      routes: { [APPLY]: { outcome: 'login-changed', result: 'held', sentences: ['A budget is removed.'] } },
    });
    await click(view.view.container, '[data-login-remove-check]');
    await click(view.view.container, '[data-change-submit]');
    expect(view.events).toEqual([]);
    expect(view.view.container.textContent).toContain('A budget is removed.');
  });

  it('never says removed when the answer is lost', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onWork('claude-work')) },
      routes: {
        [APPLY]: () => {
          throw new Error('the connection dropped');
        },
      },
    });
    await click(view.view.container, '[data-login-remove-check]');
    await click(view.view.container, '[data-change-submit]');
    expect(view.events).toEqual([]);
    expect(view.view.container.textContent).toContain('connection dropped');
  });

  it('keeps the login when asked', async () => {
    const view = await open({
      data: { credentials: logins(work(['claude-work']), spare), runtimes: catalog(onWork('claude-work')) },
    });
    await click(view.view.container, '[data-login-remove-keep]');
    expect(view.events).toEqual(['kept']);
    expect(view.calls.some(call => call.route === PROPOSE)).toBe(false);
  });
});
