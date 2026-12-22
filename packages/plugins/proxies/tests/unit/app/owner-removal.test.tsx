import { expect, test } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { ProxyPoolSection } from '../../../app/features/proxy-pool-section.tsx';
import { click, recordingClient, settle } from './support.tsx';

const USER = 'PROXY_POOL_US1_USER';
const PASS = 'PROXY_POOL_US1_PASS';
const text =
  'pool:\n  us1:\n    url: http://proxy.test:8080\n    username: ${secret:PROXY_POOL_US1_USER}\n    password: ${secret:PROXY_POOL_US1_PASS}\n';
const document = {
  text,
  etag: 'e1',
  waiting: [],
  status: {
    machine: { via: 'off', onDown: 'stop' as const, scope: ['ferrets' as const] },
    pool: [{ name: 'us1', url: 'http://proxy.test:8080', scheme: 'http' as const, signsIn: true, usable: true }],
  },
};
async function world(
  options: {
    refuseSave?: boolean;
    refuseDelete?: boolean;
    listFailure?: boolean;
    pending?: boolean;
    recipes?: readonly { name: string; origin: string }[];
    poolText?: string;
  } = {},
) {
  const order: string[] = [];
  const recorded = recordingClient((route, init) => {
    if (route === 'GET /v1/secrets') {
      if (options.listFailure) return new Error('Secret names could not be checked.');
      return {
        v: 1,
        health: 'ready',
        secrets: [
          {
            name: USER,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            everyTerminal: true,
          },
        ],
        references: (
          options.recipes ?? [{ name: PASS, origin: 'config/vault.yaml → secretEnvironment.PROXY_PASSWORD' }]
        ).map(one => ({ ...one, resolved: true })),
      };
    }
    if (route === 'DELETE /v1/secrets/:name') {
      order.push(init!.params!.name);
      if (options.refuseDelete) return new Error('Passkey confirmation was declined.');
      return { name: init!.params!.name, removed: true };
    }
    return new Error('unexpected route ' + route);
  });
  const view = await mount(
    <ProxyPoolSection
      client={recorded.client}
      document={{ ...document, text: options.poolText ?? text }}
      mayChange
      save={async () => {
        order.push('remove-proxy');
        return options.refuseSave
          ? { kind: 'refused', sentence: 'The config changed.' }
          : options.pending
            ? { kind: 'pending' }
            : { kind: 'saved' };
      }}
      reload={() => {}}
    />,
  );
  await settle();
  await click(view.container.querySelector('[data-proxy-remove="us1"]'), 'remove proxy');
  return { ...recorded, view, order };
}

test('removal offers an unchecked owner delete with exact names and owner-list use warnings', async () => {
  const w = await world();
  try {
    expect(w.order).toEqual([]);
    const tick = w.view.container.ownerDocument.querySelector<HTMLInputElement>('[data-proxy-remove-sign-in]');
    expect(tick).not.toBeNull();
    expect(tick!.disabled).toBe(false);
    expect(tick!.checked).toBe(false);
    const words = w.view.container.ownerDocument.body.textContent!;
    expect(words).toContain(USER);
    expect(words).toContain(PASS);
    expect(words).toContain('In every terminal');
    await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-confirm]'), 'confirm removal');
    expect(w.order).toEqual(['remove-proxy']);
  } finally {
    await w.view.unmount();
  }
});

test('explicit opt-in removes the pool entry before calling only the owner secret DELETE route', async () => {
  const w = await world();
  try {
    await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-sign-in]'), 'also delete sign-in');
    await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-confirm]'), 'confirm removal');
    expect(w.order).toEqual(['remove-proxy', USER, PASS]);
    expect(
      w.calls.filter(one => one.route.startsWith('DELETE')).every(one => one.route === 'DELETE /v1/secrets/:name'),
    ).toBe(true);
  } finally {
    await w.view.unmount();
  }
});

test('a refused pool removal never deletes credentials; a refused owner delete says why', async () => {
  for (const options of [{ refuseSave: true }, { refuseDelete: true }]) {
    const w = await world(options);
    try {
      await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-sign-in]'), 'also delete sign-in');
      await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-confirm]'), 'confirm removal');
      if ('refuseSave' in options) expect(w.order).toEqual(['remove-proxy']);
      else expect(w.view.container.ownerDocument.body.textContent).toContain('Passkey confirmation was declined.');
    } finally {
      await w.view.unmount();
    }
  }
});

test('an unreadable owner listing keeps deletion off while proxy removal remains available', async () => {
  const w = await world({ listFailure: true });
  try {
    expect(
      w.view.container.ownerDocument.querySelector<HTMLInputElement>('[data-proxy-remove-sign-in]')!.disabled,
    ).toBe(true);
    await click(
      w.view.container.ownerDocument.querySelector('[data-proxy-remove-confirm]'),
      'remove without credentials',
    );
    expect(w.order).toEqual(['remove-proxy']);
  } finally {
    await w.view.unmount();
  }
});

test('an already absent name does not prevent the owner deleting the other field', async () => {
  const w = await world();
  const call = w.client.call.bind(w.client);
  w.client.call = (async (route: string, init: any) => {
    if (route === 'DELETE /v1/secrets/:name' && init.params.name === USER)
      throw Object.assign(new Error('already gone'), { status: 404, code: 'unknown_secret' });
    return await call(route, init);
  }) as typeof w.client.call;
  try {
    await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-sign-in]'), 'also delete');
    await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-confirm]'), 'remove');
    expect(w.order).toEqual(['remove-proxy', PASS]);
  } finally {
    await w.view.unmount();
  }
});

test('a held pool removal does not delete the sign-in', async () => {
  const w = await world({ pending: true });
  try {
    await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-sign-in]'), 'also delete');
    await click(w.view.container.ownerDocument.querySelector('[data-proxy-remove-confirm]'), 'remove');
    expect(w.order).toEqual(['remove-proxy']);
  } finally {
    await w.view.unmount();
  }
});

test('each recipe that uses the sign-in is named and told it will stop working if you delete this sign-in', async () => {
  const w = await world();
  try {
    const one = w.view.container.ownerDocument.body.textContent!;
    expect(one).toContain('The recipe “PROXY_PASSWORD” will stop working if you delete this sign-in.');
  } finally {
    await w.view.unmount();
  }
  const many = await world({
    recipes: [
      { name: USER, origin: 'config/vault.yaml → secretEnvironment.PROXY_USER' },
      { name: PASS, origin: 'config/vault.yaml → secretEnvironment.PROXY_PASSWORD' },
      { name: PASS, origin: 'config/vault.yaml → secretEnvironment.PROXY_USER' },
      { name: PASS, origin: 'config/daemon.json → agentEnvironment.API_BASE' },
    ],
  });
  try {
    const items = [...many.view.container.ownerDocument.querySelectorAll('[role="dialog"] li, dialog li')].map(
      li => li.textContent,
    );
    expect(items).toEqual([
      'The recipe “PROXY_USER” will stop working if you delete this sign-in.',
      'The recipe “PROXY_PASSWORD” will stop working if you delete this sign-in.',
      '“config/daemon.json → agentEnvironment.API_BASE” uses this sign-in and will stop working if you delete it.',
    ]);
  } finally {
    await many.view.unmount();
  }
});

test('the whole tick label is the tap target: tapping its words toggles it, and the label is at least 44 px high', async () => {
  const w = await world();
  try {
    const doc = w.view.container.ownerDocument;
    const tick = doc.querySelector<HTMLInputElement>('[data-proxy-remove-sign-in]')!;
    const label = tick.closest('label')!;
    // 44 px is the label's min-h-[44px] class; the size is a class, not measured here (no browser test by design).
    expect(label.classList.contains('min-h-[44px]')).toBe(true);
    const words = [...label.querySelectorAll('span')].find(one =>
      one.textContent!.includes('Also delete its sign-in'),
    )!;
    expect(tick.checked).toBe(false);
    await click(words, 'the tick text');
    expect(tick.checked).toBe(true);
    await click(words, 'the tick text again');
    expect(tick.checked).toBe(false);
  } finally {
    await w.view.unmount();
  }
});

test('every other pool proxy that names the same sign-in is named, and Runtimes and MCP servers are said to be unchecked', async () => {
  const shared =
    text +
    '  eu1:\n    url: socks5://eu.example:1080\n    username: ${secret:PROXY_POOL_US1_USER}\n    password: ${secret:PROXY_POOL_EU1_PASS}\n' +
    '  ap1:\n    url: http://ap.example:8080\n    username: ${secret:PROXY_POOL_AP1_USER}\n    password: ${secret:PROXY_POOL_AP1_PASS}\n';
  const w = await world({ poolText: shared, recipes: [] });
  try {
    const words = w.view.container.ownerDocument.body.textContent!;
    expect(words).toContain('The proxy “eu1” will stop working if you delete this sign-in.');
    expect(words).not.toContain('The proxy “ap1”');
    expect(words).not.toContain('The proxy “us1”');
    expect(words).toContain('Runtimes and MCP servers are not checked');
  } finally {
    await w.view.unmount();
  }
  const alone = await world({ recipes: [] });
  try {
    expect(alone.view.container.ownerDocument.body.textContent!).not.toContain('The proxy “');
  } finally {
    await alone.view.unmount();
  }
});
