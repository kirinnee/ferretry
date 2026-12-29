import { describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { interact, mount, noteClientDaemon } from '@ferretry/app/testing';
import { ProxyTab } from '../../../app/features/proxy-tab.tsx';
import { editedProxiesText, routeWords, secretNamesFor } from '../../../app/lib/proxies-config.ts';
import { pageClock } from '../support/page-clock.ts';
import { click, recordingClient, settle, typeInto } from './support.tsx';

/** A secret reference as a file spells it. */
const ref = (name: string): string => `\${secret:${name}}`;
const PLANTED = 'planted-proxy-password-value';
const YAML = 'pool:\n  eu1:\n    url: socks5://eu.example:1080\nmachine:\n  via: off\n  onDown: stop\n';
const OPEN = { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] };

const poolOf = (names: readonly string[], broken: readonly string[] = []) =>
  names.map(name => ({
    name,
    url: `socks5://${name}.example:1080`,
    scheme: 'socks5' as const,
    signsIn: broken.includes(name),
    usable: !broken.includes(name),
    ...(broken.includes(name)
      ? { problem: `the secret PROXY_POOL_${name.toUpperCase()}_PASS is not stored (fy secret set)` }
      : {}),
  }));

interface Script {
  readonly via?: string;
  readonly onDown?: 'stop' | 'direct';
  readonly pool?: ReturnType<typeof poolOf>;
  readonly put?: unknown;
  readonly pending?: readonly string[];
  readonly secretFails?: boolean;
  /** The daemon refuses because a secret of that name is already stored (a proxy added again under its old name). */
  readonly secretExists?: boolean;
  readonly staleOnce?: boolean;
  readonly browserText?: string;
}

it('a machine that asks for the passkey first: it says so with the way to it, and the press shows the proxies', async () => {
  const reads: unknown[] = [];
  const client = {
    call: async (route: string, init?: { quiet?: boolean }) => {
      if (route === 'GET /v1/proxies' || route === 'GET /v1/config/file') {
        reads.push(init?.quiet);
        if (init?.quiet !== false)
          throw Object.assign(new Error('needs a passkey confirmation'), {
            status: 403,
            code: 'grant_step_up_required',
          });
      }
      if (route === 'GET /v1/proxies') return { machine: { via: 'off', onDown: 'stop', scope: ['ferrets'] }, pool: [] };
      if (route === 'GET /v1/config/file')
        return { path: 'proxies.yaml', exists: true, text: YAML, etag: 'e1', state: 'ok' };
      throw new Error('not in this row');
    },
  } as never;
  const view = await mount(<ProxyTab client={client} />);
  await settle();
  expect(view.container.textContent).toBe(
    'This machine wants your passkey before it shows its proxies.Confirm it’s you to see this',
  );
  expect(reads).toEqual([undefined, undefined]);
  await click(view.container.querySelector('[data-confirm-to-see] button'), 'the way to it');
  expect(view.container.querySelector('[data-proxy-tab]')).not.toBeNull();
  await view.unmount();
});

const tab = async (script: Script = {}, confirmPollMs?: number) => {
  let state: 'ok' | 'pending' = 'ok';
  /** The owner confirmed the held add: the proxy is in the pool now. */
  let confirmed = false;
  let filed = false;
  let etag = 'e1';
  let text = YAML;
  let staled = false;
  const recorded = recordingClient((route, init) => {
    if (route === 'GET /v1/proxies')
      return {
        machine: { via: script.via ?? 'off', onDown: script.onDown ?? 'stop', scope: ['ferrets'] },
        pool:
          confirmed || filed
            ? poolOf(['eu1', 'us1']).map(one => (one.name === 'us1' ? { ...one, signsIn: true } : one))
            : (script.pool ?? poolOf(['eu1'])),
      };
    if (route === 'GET /v1/config/file') {
      const path = (init as { query: { path: string } }).query.path;
      return {
        path,
        exists: true,
        text: path === 'browsers.yaml' ? (script.browserText ?? '') : text,
        etag,
        state,
      };
    }
    if (route === 'PUT /v1/config/file') {
      const sent = (init as { body: { etag: string } }).body.etag;
      if (script.staleOnce === true && !staled) {
        staled = true;
        etag = 'e1+'; // another editor wrote first
      }
      if (sent !== etag) return new Error('the proxy file changed since it was read');
      text = (init as { body: { text: string } }).body.text;
      etag = `${etag}+`; // a write, held or not, changes the file on disk
      if (script.put !== undefined && (script.put as { outcome: string }).outcome === 'pending') state = 'pending';
      if (script.put instanceof Error) return script.put;
      return {
        path: 'proxies.yaml',
        outcome: (script.put as { outcome?: string } | undefined)?.outcome ?? 'applied',
        etag,
      };
    }
    if (route === 'GET /v1/config/status')
      return { pending: [{ path: 'proxies.yaml', etag: 'e', changes: script.pending ?? [] }] };
    if (route === 'GET /v1/grants') return OPEN;
    if (route === 'POST /v1/proxies/:name/sign-in') {
      if (script.secretFails === true) return new Error('The secret store is locked.');
      if (script.secretExists === true)
        return Object.assign(
          new Error('A secret for this proxy is already stored. This page never replaces an existing secret.'),
          {
            status: 409,
            code: 'secret_exists',
          },
        );
      filed = true;
      return { filed: true };
    }
    return new Error(`no route ${route}`);
  });
  const view = await mount(
    <ProxyTab client={recorded.client} {...(confirmPollMs === undefined ? {} : { confirmPollMs })} />,
  );
  await settle();
  return {
    ...recorded,
    view,
    /** The owner confirms the held add somewhere else: the pool has the proxy and nothing waits. */
    confirm: () => {
      confirmed = true;
      state = 'ok';
    },
    /** The owner declines it: nothing waits and the pool is as it was. */
    decline: () => {
      state = 'ok';
    },
  };
};

const q = (root: HTMLElement, selector: string): HTMLElement | null => root.querySelector(selector);
const lastPut = (calls: readonly { route: string; body?: unknown }[]): string =>
  (calls.filter(call => call.route === 'PUT /v1/config/file').at(-1)?.body as { text: string } | undefined)?.text ?? '';

describe('Settings › Proxy', () => {
  it('lists the pool with each address and whether it signs in, and says why an unusable one cannot be used', async () => {
    const { view } = await tab({ pool: poolOf(['eu1', 'us1'], ['us1']) });
    const rows = [...view.container.querySelectorAll('[data-proxy-row]')].map(row =>
      row.getAttribute('data-proxy-row'),
    );
    expect(rows).toEqual(['eu1', 'us1']);
    expect(q(view.container, '[data-proxy-row="eu1"]')?.textContent).toContain(
      'socks5://eu1.example:1080 · no sign-in',
    );
    expect(q(view.container, '[data-proxy-row="us1"]')?.textContent).toContain('signs in');
    expect(q(view.container, '[data-proxy-problem]')?.textContent).toContain('PROXY_POOL_US1_PASS is not stored');
    await view.unmount();
  });

  it('words the route: direct, via proxy, proxy down stopped, proxy down going direct', async () => {
    const pool = (usable: boolean) => ({ ...poolOf(['us1'])[0]!, usable });
    const status = (via: string, onDown: 'stop' | 'direct', usable = true) =>
      routeWords({ machine: { via, onDown, scope: ['ferrets'] }, pool: [pool(usable)] });
    expect(status('off', 'stop').words).toBe('Direct: no machine proxy');
    expect(status('us1', 'stop').words).toBe(
      'Set to go via us1. Not checked yet: if it is down, ferret traffic stops.',
    );
    expect(status('us1', 'direct').words).toBe(
      'Set to go via us1. Not checked yet: if it is down, ferret traffic goes out directly.',
    );
    expect(status('us1', 'stop').words).not.toContain('Via proxy');
    expect(status('us1', 'stop', false).words).toBe('Proxy down: stopped');
    expect(status('us1', 'direct', false).words).toBe('Proxy down: going direct');
    const { view } = await tab({ via: 'eu1', pool: poolOf(['eu1'], ['eu1']), onDown: 'direct' });
    expect(q(view.container, '[data-proxy-status]')?.textContent).toBe('Proxy down: going direct');
    await view.unmount();
  });

  it('moves the machine switch with a written change, and says in a sentence why a held one waits', async () => {
    const { calls, view } = await tab({
      put: { path: 'proxies.yaml', etag: 'e2', outcome: 'pending' },
      pending: ['everything the ferrets start now goes through the proxy "eu1"'],
    });
    await click(q(view.container, '[data-setup-choice="eu1"] input'), 'the eu1 choice');
    await click(
      q(view.container, '[data-proxy-machine-save] button, button[data-proxy-machine-save]'),
      'Save machine proxy',
    );
    expect(lastPut(calls)).toContain('via: eu1');
    expect(q(view.container, '[data-proxy-held-why]')?.textContent).toContain('goes through the proxy "eu1"');
    expect(q(view.container, '[data-proxy-held-why]')?.textContent).toContain('stays until you allow it');
    await view.unmount();
  });

  it('keeps the held note after the save reloads the file with a new etag, and on a revisit', async () => {
    const held = { path: 'proxies.yaml', etag: 'e2', outcome: 'pending' };
    const { client, view } = await tab({ put: held, pending: ['it sends traffic through "eu1"'] });
    await click(q(view.container, '[data-setup-choice="eu1"] input'), 'the eu1 choice');
    await click(q(view.container, '[data-proxy-machine-save]'), 'Save machine proxy');
    expect(q(view.container, '[data-proxy-held-why]')?.textContent).toContain('it sends traffic through "eu1"');
    await view.unmount();
    noteClientDaemon(client, 'proxy-machine');
    const again = await mount(<ProxyTab client={client} />);
    await settle();
    await interact(() => publishHeldFiles('proxy-machine', new Map([['proxies.yaml', 'A3']])));
    expect(again.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
    expect(again.container.textContent).not.toContain('Settings › Files');
    expect(
      [...again.container.querySelectorAll('button')].filter(each => /^confirm/iu.test(each.textContent ?? '')),
    ).toEqual([]);
    await click(q(again.container, '[data-held-decide-button]'), 'Decide');
    expect(requestOpens.take('proxy-machine')).toBe('A3');
    await interact(() => publishHeldFiles('proxy-machine', undefined));
    expect(q(again.container, '[data-proxy-held-why]')?.textContent).toContain('it sends traffic through "eu1"');
    await again.unmount();
  });

  it('reads the file again after a refused write, so the next try carries the fresh etag and succeeds', async () => {
    const { calls, view } = await tab({ staleOnce: true });
    await click(q(view.container, '[data-proxy-on-down] [role="radio"]:last-child'), 'Direct');
    await click(q(view.container, '[data-proxy-machine-save]'), 'Save machine proxy');
    expect(q(view.container, '[data-setup-note="proxy-machine-refusal"]')?.textContent).toContain('changed since');
    await click(q(view.container, '[data-proxy-machine-save]'), 'Save machine proxy');
    const puts = calls
      .filter(call => call.route === 'PUT /v1/config/file')
      .map(call => (call.body as { etag: string }).etag);
    expect(puts).toEqual(['e1', 'e1+']);
    expect(q(view.container, '[data-setup-note="proxy-machine-refusal"]')).toBeNull();
    await view.unmount();
  });

  it('does not ask for a confirmation to keep Direct when Direct is already in effect', async () => {
    const { view } = await tab({ via: 'eu1', onDown: 'direct' });
    const words = q(view.container, '[data-proxy-on-down-words]')?.textContent ?? '';
    expect(words).toContain('Direct: traffic goes out');
    expect(words).not.toContain('You confirm');
    await view.unmount();
  });

  it('Direct is a loosening: it is written for the owner to confirm, never applied around the hold', async () => {
    const { calls, view } = await tab({
      via: 'eu1',
      put: { path: 'proxies.yaml', etag: 'e2', outcome: 'pending' },
      pending: ['when the proxy is down, traffic now goes out directly instead of stopping'],
    });
    await click(q(view.container, '[data-proxy-on-down] [role="radio"]:last-child'), 'Direct');
    expect(q(view.container, '[data-proxy-on-down-words]')?.textContent).toContain('You confirm this choice');
    await click(q(view.container, '[data-proxy-machine-save]'), 'Save machine proxy');
    expect(lastPut(calls)).toContain('onDown: direct');
    expect(q(view.container, '[data-proxy-held-why]')?.textContent).toContain('goes out directly instead of stopping');
    await view.unmount();
  });

  it('hands the sign-in to the daemon, writes only references, and the typed value never lands in the page', async () => {
    const { calls, view } = await tab();
    await typeInto(q(view.container, '[data-proxy-name]'), 'us1');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://proxy.example:8080');
    await typeInto(q(view.container, '[data-proxy-user]'), 'planted-user-name-value');
    await typeInto(q(view.container, '[data-proxy-pass]'), PLANTED);
    await click(q(view.container, '[data-proxy-add-save]'), 'Add proxy');
    const filed = calls.filter(call => call.route === 'POST /v1/proxies/:name/sign-in');
    expect(filed.map(call => call.params?.name)).toEqual(['us1']);
    expect(filed[0]?.body).toMatchObject({ username: 'planted-user-name-value', password: PLANTED });
    expect(calls.some(call => call.route === 'POST /v1/secrets')).toBe(false);
    const text = lastPut(calls);
    expect(text).toContain('password: ${secret:PROXY_POOL_US1_PASS}');
    expect(text).not.toContain(PLANTED);
    expect(view.container.innerHTML).not.toContain(PLANTED);
    expect(view.container.innerHTML).not.toContain('planted-user-name-value');
    expect((q(view.container, '[data-proxy-pass]') as HTMLInputElement | null)?.value ?? '').toBe('');
    await view.unmount();
  });

  it('a refused add files nothing, so it can never delete a secret that was already there', async () => {
    const { calls, view } = await tab({ put: new Error('the proxy file is held by another edit') as never });
    await typeInto(q(view.container, '[data-proxy-name]'), 'us1');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://proxy.example:8080');
    await typeInto(q(view.container, '[data-proxy-user]'), 'planted-user-name-value');
    await typeInto(q(view.container, '[data-proxy-pass]'), PLANTED);
    await click(q(view.container, '[data-proxy-add-save]'), 'Add proxy');
    expect(q(view.container, '[data-setup-note="proxy-add-refusal"]')?.textContent).toContain('held by another edit');
    expect(calls.filter(call => call.route.includes('sign-in')).length).toBe(0);
    expect(view.container.innerHTML).not.toContain(PLANTED);
    await view.unmount();
  });

  const typeProxy = async (view: { container: HTMLElement }): Promise<void> => {
    await typeInto(q(view.container, '[data-proxy-name]'), 'us1');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://proxy.example:8080');
    await typeInto(q(view.container, '[data-proxy-user]'), 'planted-user-name-value');
    await typeInto(q(view.container, '[data-proxy-pass]'), PLANTED);
    await click(q(view.container, '[data-proxy-add-save]'), 'Add proxy');
  };
  it('an immediately approved sign-in refreshes its row after filing', async () => {
    // Arrange
    const { view } = await tab();
    // Act
    await typeProxy(view);
    // Assert
    expect(q(view.container, '[data-proxy-row="us1"]')?.textContent).toContain('signs in');
    expect(q(view.container, '[data-proxy-finish="us1"]')).toBeNull();
    await view.unmount();
  });

  const signIns = (calls: readonly { route: string }[]) =>
    calls.filter(call => call.route === 'POST /v1/proxies/:name/sign-in').length;
  // The page's timers run on a hand-moved clock: the held add's wait costs no real time.
  const clock = pageClock();
  const wait = async (ms: number): Promise<void> => {
    await clock.wait(ms);
    await settle();
  };

  it('a held add files nothing until the owner confirms it, then files the sign-in once', async () => {
    const { calls, view, confirm } = await tab({ put: { path: 'proxies.yaml', etag: 'e2', outcome: 'pending' } }, 10);
    await typeProxy(view);
    expect(q(view.container, '[data-setup-note="proxy-add-waiting"]')?.textContent).toContain('Keep this page open');
    await wait(60);
    expect(signIns(calls)).toBe(0);
    confirm();
    await wait(60);
    expect(signIns(calls)).toBe(1);
    expect(q(view.container, '[data-setup-note="proxy-add-waiting"]')).toBeNull();
    expect(view.container.innerHTML).not.toContain(PLANTED);
    await view.unmount();
  });

  it('a held add the owner declines files nothing and says so', async () => {
    const { calls, view, decline } = await tab({ put: { path: 'proxies.yaml', etag: 'e2', outcome: 'pending' } }, 10);
    await typeProxy(view);
    decline();
    await wait(60);
    expect(signIns(calls)).toBe(0);
    expect(q(view.container, '[data-setup-note="proxy-add-refusal"]')?.textContent).toContain('was not confirmed');
    expect((q(view.container, '[data-proxy-pass]') as HTMLInputElement | null)?.value ?? '').toBe('');
    await view.unmount();
  });

  it('discarding a held add stops the wait and files nothing', async () => {
    const { calls, view, confirm } = await tab({ put: { path: 'proxies.yaml', etag: 'e2', outcome: 'pending' } }, 10);
    await typeProxy(view);
    await click(q(view.container, '[data-proxy-add-discard]'), 'Discard');
    confirm();
    await wait(60);
    expect(signIns(calls)).toBe(0);
    await view.unmount();
  });

  it('says so when the proxy was added but its sign-in did not save', async () => {
    const { view } = await tab({ secretFails: true });
    await typeInto(q(view.container, '[data-proxy-name]'), 'us1');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://proxy.example:8080');
    await typeInto(q(view.container, '[data-proxy-user]'), 'planted-user-name-value');
    await typeInto(q(view.container, '[data-proxy-pass]'), PLANTED);
    await click(q(view.container, '[data-proxy-add-save]'), 'Add proxy');
    expect(q(view.container, '[data-setup-note="proxy-add-refusal"]')?.textContent).toContain(
      'did not save: The secret store is locked.',
    );
    expect(q(view.container, '[data-setup-note="proxy-add-refusal"]')?.textContent).toContain(
      'Enter it again on the approved row.',
    );
    await view.unmount();
  });

  it('says to change it in Secrets when a secret of that name is already stored', async () => {
    const { view } = await tab({ secretExists: true });
    await typeInto(q(view.container, '[data-proxy-name]'), 'us1');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://proxy.example:8080');
    await typeInto(q(view.container, '[data-proxy-user]'), 'planted-user-name-value');
    await typeInto(q(view.container, '[data-proxy-pass]'), PLANTED);
    await click(q(view.container, '[data-proxy-add-save]'), 'Add proxy');
    const note = q(view.container, '[data-setup-note="proxy-add-refusal"]')?.textContent ?? '';
    expect(note).toContain('already stored.');
    expect(note).toContain('Change it in Secrets.');
    expect(note).not.toContain('approved row');
    await view.unmount();
  });

  it('draws the Proxy down status in the warn colour, and the Stop | Direct choice hugs its labels', async () => {
    const { view } = await tab({ via: 'ghost' });
    expect(q(view.container, '[data-proxy-status]')?.className).toContain('text-warn');
    expect(q(view.container, '[data-proxy-on-down]')?.className).toContain('self-start');
    await view.unmount();
  });

  it('refuses a bad name, a duplicate, an address with a password in it, or half a sign-in, each with a sentence', async () => {
    const { view } = await tab();
    const problem = () => q(view.container, '[data-proxy-add-problem]')?.textContent ?? '';
    await typeInto(q(view.container, '[data-proxy-name]'), 'Bad Name');
    expect(problem()).toContain('lower-case letters');
    await typeInto(q(view.container, '[data-proxy-name]'), 'eu1');
    expect(problem()).toBe('There is already a proxy named eu1.');
    await typeInto(q(view.container, '[data-proxy-name]'), 'us1');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://user:pw@proxy.example:8080');
    expect(problem()).toContain('never carries a user name or password');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://proxy.example:8080');
    await typeInto(q(view.container, '[data-proxy-user]'), 'someone');
    expect(problem()).toContain('needs both a username and a password');
    await view.unmount();
  });

  it('copy from the Browser tab fills the address only, never its sign-in', async () => {
    const { view } = await tab({
      browserText: [
        'proxy:',
        '  url: http://browser.example:3128',
        `  username: ${ref('PROXY_POOL_USER')}`,
        `  password: ${ref('PROXY_POOL_PASSWORD')}`,
        '',
      ].join('\n'),
    });
    await click(q(view.container, '[data-proxy-copy]'), 'copy');
    expect((q(view.container, '[data-proxy-url]') as HTMLInputElement | null)?.value).toBe(
      'http://browser.example:3128',
    );
    expect((q(view.container, '[data-proxy-user]') as HTMLInputElement | null)?.value ?? '').toBe('');
    await view.unmount();
  });

  it('writes a removal and never builds a secret name from anything but the pool name', () => {
    expect(editedProxiesText(YAML, { remove: 'eu1' })).not.toContain('eu1.example');
    expect(secretNamesFor('us-1')).toEqual({ user: 'PROXY_POOL_US_1_USER', pass: 'PROXY_POOL_US_1_PASS' });
  });
});
