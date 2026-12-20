import { describe, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { ProxyTab } from '../../../app/features/proxy-tab.tsx';
import { editedProxiesText, routeWords, secretNamesFor } from '../../../app/lib/proxies-config.ts';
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
      ? { problem: `the secret PROXY_${name.toUpperCase()}_PASS is not stored (fy secret set)` }
      : {}),
  }));

interface Script {
  readonly via?: string;
  readonly onDown?: 'stop' | 'direct';
  readonly pool?: ReturnType<typeof poolOf>;
  readonly put?: unknown;
  readonly pending?: readonly string[];
  readonly secretFails?: boolean;
  readonly staleOnce?: boolean;
  readonly browserText?: string;
  /** The text of proxies.yaml before the first write (default: one plain entry). */
  readonly yaml?: string;
  /** The text after a write has landed (default: the same). */
  readonly yamlAfter?: string;
  /** Every delete of a secret fails with this sentence. */
  readonly deleteFails?: string;
}

const tab = async (script: Script = {}) => {
  let state: 'ok' | 'pending' = 'ok';
  let etag = 'e1';
  let staled = false;
  let written = false;
  const recorded = recordingClient((route, init) => {
    if (route === 'GET /v1/proxies')
      return {
        machine: { via: script.via ?? 'off', onDown: script.onDown ?? 'stop', scope: ['ferrets'] },
        pool: script.pool ?? poolOf(['eu1']),
      };
    if (route === 'GET /v1/config/file') {
      const path = (init as { query: { path: string } }).query.path;
      return {
        path,
        exists: true,
        text:
          path === 'browsers.yaml'
            ? (script.browserText ?? '')
            : written
              ? (script.yamlAfter ?? script.yaml ?? YAML)
              : (script.yaml ?? YAML),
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
      written = true;
      etag = `${etag}+`; // a write, held or not, changes the file on disk
      if (script.put !== undefined && (script.put as { outcome: string }).outcome === 'pending') state = 'pending';
      return script.put ?? { path: 'proxies.yaml', etag: 'e2', outcome: 'applied' };
    }
    if (route === 'GET /v1/config/status')
      return { pending: [{ path: 'proxies.yaml', etag: 'e', changes: script.pending ?? [] }] };
    if (route === 'GET /v1/grants') return OPEN;
    if (route === 'POST /v1/secrets')
      return script.secretFails === true ? new Error('The secret store is locked.') : { ok: true };
    if (route === 'DELETE /v1/secrets/:name')
      return script.deleteFails === undefined ? { ok: true } : new Error(script.deleteFails);
    return new Error(`no route ${route}`);
  });
  const view = await mount(<ProxyTab client={recorded.client} />);
  await settle();
  return { ...recorded, view };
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
    expect(q(view.container, '[data-proxy-problem]')?.textContent).toContain('PROXY_US1_PASS is not stored');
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
    expect(q(view.container, '[data-proxy-held-why]')?.textContent).toContain('stays until you confirm');
    await view.unmount();
  });

  it('keeps the held note after the save reloads the file with a new etag, and on a revisit', async () => {
    const held = { path: 'proxies.yaml', etag: 'e2', outcome: 'pending' };
    const { client, view } = await tab({ put: held, pending: ['it sends traffic through "eu1"'] });
    await click(q(view.container, '[data-setup-choice="eu1"] input'), 'the eu1 choice');
    await click(q(view.container, '[data-proxy-machine-save]'), 'Save machine proxy');
    expect(q(view.container, '[data-proxy-held-why]')?.textContent).toContain('it sends traffic through "eu1"');
    await view.unmount();
    const again = await mount(<ProxyTab client={client} />);
    await settle();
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

  it('files the sign-in in the secret store, writes only references, and the typed value never lands in the page', async () => {
    const { calls, view } = await tab();
    await typeInto(q(view.container, '[data-proxy-name]'), 'us1');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://proxy.example:8080');
    await typeInto(q(view.container, '[data-proxy-user]'), 'planted-user-name-value');
    await typeInto(q(view.container, '[data-proxy-pass]'), PLANTED);
    await click(q(view.container, '[data-proxy-add-save]'), 'Add proxy');
    const filed = calls
      .filter(call => call.route === 'POST /v1/secrets')
      .map(call => (call.body as { name: string }).name);
    expect(filed).toEqual(['PROXY_US1_USER', 'PROXY_US1_PASS']);
    const text = lastPut(calls);
    expect(text).toContain('password: ${secret:PROXY_US1_PASS}');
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
    expect(calls.filter(call => call.route.includes('/v1/secrets')).length).toBe(0);
    expect(view.container.innerHTML).not.toContain(PLANTED);
    await view.unmount();
  });

  it('a held add writes the file first, then files the sign-in as before (the owner confirms the entry, not the secret)', async () => {
    const { calls, view } = await tab({ put: { path: 'proxies.yaml', etag: 'e2', outcome: 'pending' } });
    await typeInto(q(view.container, '[data-proxy-name]'), 'us1');
    await typeInto(q(view.container, '[data-proxy-url]'), 'http://proxy.example:8080');
    await typeInto(q(view.container, '[data-proxy-user]'), 'planted-user-name-value');
    await typeInto(q(view.container, '[data-proxy-pass]'), PLANTED);
    await click(q(view.container, '[data-proxy-add-save]'), 'Add proxy');
    const order = calls
      .filter(call => call.route === 'PUT /v1/config/file' || call.route === 'POST /v1/secrets')
      .map(call => call.route);
    expect(order).toEqual(['PUT /v1/config/file', 'POST /v1/secrets', 'POST /v1/secrets']);
    expect(view.container.innerHTML).not.toContain(PLANTED);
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
    await view.unmount();
  });

  describe('removing a proxy', () => {
    const SIGNED = (extra = '') =>
      'pool:\n  us1:\n    url: http://us1.example:8080\n    username: ' +
      ref('PROXY_A_USER') +
      '\n    password: ' +
      ref('PROXY_A_PASS') +
      '\n' +
      extra;
    const deletes = (calls: readonly { route: string; params?: { name: string } }[]) =>
      calls.filter(call => call.route === 'DELETE /v1/secrets/:name').map(call => call.params?.name);

    it('deletes the secrets the entry itself names (not names derived from the pool name), once nothing else names them', async () => {
      const { calls, view } = await tab({ pool: poolOf(['us1'], ['us1']), yaml: SIGNED(), yamlAfter: 'pool: {}\n' });
      await click(q(view.container, '[data-proxy-remove="us1"]'), 'remove');
      expect(deletes(calls)).toEqual(['PROXY_A_USER', 'PROXY_A_PASS']);
      await view.unmount();
    });

    it('keeps a secret another entry still names, and the derived-name secrets of other entries', async () => {
      const other =
        '  eu1:\n    url: http://eu1.example:8080\n    username: ' +
        ref('PROXY_A_USER') +
        '\n    password: ' +
        ref('PROXY_EU1_PASS') +
        '\n';
      const { calls, view } = await tab({
        pool: poolOf(['us1', 'eu1'], ['us1']),
        yaml: SIGNED(other),
        yamlAfter: 'pool:\n' + other,
      });
      await click(q(view.container, '[data-proxy-remove="us1"]'), 'remove');
      expect(deletes(calls)).toEqual(['PROXY_A_PASS']);
      await view.unmount();
    });

    it('a plain proxy touches no secret; a refused removal touches none either', async () => {
      const plain = await tab();
      await click(q(plain.view.container, '[data-proxy-remove="eu1"]'), 'remove');
      expect(deletes(plain.calls)).toEqual([]);
      await plain.view.unmount();
      const refused = await tab({
        pool: poolOf(['us1'], ['us1']),
        yaml: SIGNED(),
        put: new Error('held by another edit') as never,
      });
      await click(q(refused.view.container, '[data-proxy-remove="us1"]'), 'remove');
      expect(deletes(refused.calls)).toEqual([]);
      expect(q(refused.view.container, '[data-setup-note="proxy-remove-refusal"]')?.textContent).toContain('held by');
      await refused.view.unmount();
    });

    it('says why a delete failed (but not an already-absent secret) and lets the owner try again', async () => {
      const { calls, view } = await tab({
        pool: poolOf(['us1'], ['us1']),
        yaml: SIGNED(),
        yamlAfter: 'pool: {}\n',
        deleteFails: 'The secret store is locked.',
      });
      await click(q(view.container, '[data-proxy-remove="us1"]'), 'remove');
      expect(q(view.container, '[data-setup-note="proxy-cleanup"]')?.textContent).toContain(
        'The secret store is locked.',
      );
      const before = deletes(calls).length;
      await click(q(view.container, '[data-proxy-cleanup-retry]'), 'try again');
      expect(deletes(calls).length).toBeGreaterThan(before);
      await view.unmount();
    });

    it('treats a secret that is already gone as done', async () => {
      const { view } = await tab({
        pool: poolOf(['us1'], ['us1']),
        yaml: SIGNED(),
        yamlAfter: 'pool: {}\n',
        deleteFails: 'no secret named PROXY_A_USER',
      });
      await click(q(view.container, '[data-proxy-remove="us1"]'), 'remove');
      expect(q(view.container, '[data-setup-note="proxy-cleanup"]')).toBeNull();
      await view.unmount();
    });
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
        '  username: ' + ref('PROXY_USER'),
        '  password: ' + ref('PROXY_PASSWORD'),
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
    expect(secretNamesFor('us-1')).toEqual({ user: 'PROXY_US_1_USER', pass: 'PROXY_US_1_PASS' });
  });
});
