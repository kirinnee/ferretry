import { expect, test } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { ProxyTab } from '../../../app/features/proxy-tab.tsx';
import { click, recordingClient, settle, typeInto } from './support.tsx';

const ENTRY = {
  url: 'http://proxy.example:8080',
  username: '${secret:PROXY_POOL_US1_USER}',
  password: '${secret:PROXY_POOL_US1_PASS}',
};
const wait = async () => {
  await interact(async () => await new Promise(resolve => setTimeout(resolve, 30)));
  await settle();
};

async function world() {
  let text = 'pool: {}\n';
  let etag = 'before';
  let state = 'ok';
  let approved = false;
  let url = ENTRY.url;
  const w = recordingClient((route, init) => {
    if (route === 'GET /v1/grants')
      return { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] };
    if (route === 'GET /v1/proxies')
      return {
        machine: { via: 'off', onDown: 'stop' },
        pool: approved
          ? [{ name: 'us1', url, scheme: 'http', signsIn: true, usable: false, problem: 'Sign-in needed' }]
          : [],
      };
    if (route === 'GET /v1/config/file') return { text, etag, state };
    if (route === 'GET /v1/config/status') return { pending: [{ path: 'proxies.yaml', changes: ['new proxy'] }] };
    if (route === 'PUT /v1/config/file') {
      text = (init as { body: { text: string } }).body.text;
      state = 'pending';
      etag = 'approved-revision';
      return { outcome: 'pending', etag };
    }
    if (route === 'POST /v1/proxies/:name/sign-in') return { filed: true };
    return {};
  });
  const view = await mount(<ProxyTab client={w.client} confirmPollMs={5} />);
  await settle();
  const q = (selector: string) => view.container.querySelector(selector);
  await typeInto(q('[data-proxy-name]'), 'us1');
  await typeInto(q('[data-proxy-url]'), ENTRY.url);
  await typeInto(q('[data-proxy-user]'), 'original-user');
  await typeInto(q('[data-proxy-pass]'), 'original-password');
  await click(q('[data-proxy-add-save]'), 'Add proxy');
  return {
    ...w,
    view,
    q,
    approve: (replacement = false) => {
      approved = true;
      state = 'ok';
      if (replacement) {
        etag = 'replacement-revision';
        url = 'http://replacement.example:8080';
        text = text.replace('proxy.example', 'replacement.example');
      }
    },
    decline: () => {
      text = 'pool: {}\n';
      etag = 'declined';
      state = 'ok';
    },
    posted: () => w.calls.filter(call => call.route === 'POST /v1/proxies/:name/sign-in'),
  };
}

test('a held draft is cleared when a different approved entry reuses its name', async () => {
  // Arrange
  const w = await world();
  // Act
  w.approve(true);
  await wait();
  // Assert
  expect(w.posted()).toEqual([]);
  expect((w.q('[data-proxy-pass]') as HTMLInputElement).value).toBe('');
  expect(w.q('[data-setup-note="proxy-add-waiting"]')).toBeNull();
  await w.view.unmount();
});

test('after backgrounding clears a draft, the owner can finish the approved row with fresh input', async () => {
  // Arrange
  const w = await world();
  const prior = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  await interact(() => document.dispatchEvent(new Event('visibilitychange')));
  if (prior === undefined) delete (document as unknown as Record<string, unknown>).visibilityState;
  else Object.defineProperty(document, 'visibilityState', prior);
  // Act
  w.approve();
  await wait();
  expect(w.posted()).toEqual([]);
  await click(w.q('[data-proxy-finish="us1"]'), 'Finish sign-in');
  await typeInto(w.q('[data-proxy-row-user="us1"]'), 'fresh-user');
  await typeInto(w.q('[data-proxy-row-pass="us1"]'), 'fresh-password');
  await click(w.q('[data-proxy-row-save="us1"]'), 'Save sign-in');
  // Assert
  expect(w.posted()).toHaveLength(1);
  expect(w.posted()[0]?.body).toMatchObject({
    username: 'fresh-user',
    password: 'fresh-password',
    revision: 'approved-revision',
    entry: ENTRY,
  });
  expect(w.view.container.innerHTML).not.toContain('fresh-password');
  await w.view.unmount();
});

test('declining a held draft clears its inputs and never files it', async () => {
  // Arrange
  const w = await world();
  // Act
  w.decline();
  await wait();
  // Assert
  expect(w.posted()).toEqual([]);
  expect((w.q('[data-proxy-pass]') as HTMLInputElement).value).toBe('');
  await w.view.unmount();
});
