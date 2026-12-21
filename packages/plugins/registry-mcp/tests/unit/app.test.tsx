import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, mount, panelsInSlot } from '@ferretry/app/testing';
import { REGISTRY_ADD_LIST_SLOT } from '@ferretry/plugin-registry/contract';
import type { McpRegistryOffers, McpRegistryStatus } from '../../contract/index.ts';
import app from '../../app/index.ts';
import { McpRegistryRow } from '../../app/views/mcp-registry-row.tsx';
import { BEFORE_ADDING, lineOf, serversOf } from '../../app/lib/words.ts';

ensureDom();

beforeEach(() => {
  document.body.replaceChildren();
});

const NOW = '2026-12-20T09:00:00.000Z';
const status = (over: Partial<McpRegistryStatus>): McpRegistryStatus => ({
  added: true,
  state: 'on',
  rows: 97_961,
  readAt: NOW,
  ...over,
});

/** A client that answers GET with the current status and PUT by moving it as the daemon would. */
function client(first: McpRegistryStatus) {
  const calls: string[] = [];
  const box = {
    status: first,
    failWrites: false,
    failReads: false,
    failOffers: false,
    offers: {
      state: 'read',
      offers: [{ name: 'io.github.acme/weather', version: '1.2.0' }, { name: 'com.example/pdf' }],
      more: true,
    } as McpRegistryOffers,
  };
  return {
    calls,
    box,
    call: async <Answer,>(route: string, init?: { body?: unknown }): Promise<Answer> => {
      calls.push(route);
      if (route === 'POST /v1/registry-mcp/offers') {
        if (box.failOffers) throw new Error('offline');
        return box.offers as Answer;
      }
      if (route.startsWith('PUT')) {
        if (box.failWrites) throw new Error('refused');
        const { added } = (init as { body: { added: boolean } }).body;
        box.status = added ? { added: true, state: 'reading', rows: 0 } : { added: false, state: 'off', rows: 0 };
        return box.status as Answer;
      }
      if (box.failReads) throw new Error('offline');
      return box.status as Answer;
    },
  };
}

const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const settle = async (): Promise<void> => {
  await interact(async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
  });
};
const click = async (selector: string): Promise<void> => {
  await interact(() => q(selector)?.click());
  await settle();
};

afterEach(() => {
  document.body.replaceChildren();
});

describe('the MCP Registry row in "Add a registry"', () => {
  test('before it is added, says what it is and costs, and offers Add', async () => {
    // Arrange
    const c = client({ added: false, state: 'off', rows: 0 });

    // Act
    const view = await mount(<McpRegistryRow client={c} />);
    await settle();

    // Assert
    expect(q('[data-add-list="mcp-registry"]')?.getAttribute('data-state')).toBe('off');
    expect(document.body.textContent).toContain('MCP Registry');
    expect(q('[data-add-list-line]')?.textContent).toBe(BEFORE_ADDING);
    // The will-install list is on the row before the person says yes, with the honest line.
    expect(q('[data-will-install]')?.textContent).toContain('MCP servers');
    // It names real servers and their kind, not just the category, and says it is a sample.
    expect(q('[data-will-install-item="io.github.acme/weather"]')?.textContent).toContain('MCP server');
    expect(q('[data-will-install-item="io.github.acme/weather"]')?.textContent).toContain('1.2.0');
    expect(q('[data-will-install-item="com.example/pdf"]')).not.toBeNull();
    expect(q('[data-will-install-more]')?.textContent).toContain('And more');
    expect(q('[data-will-install-note]')?.textContent).toBe(
      'A first look at what this list offers today; it can change.',
    );
    expect(q('[data-will-install-line]')?.textContent).toBe('This lists what it installs, not what it does.');
    expect(q('[data-will-install-unavailable]')).toBeNull();
    expect(c.calls.filter(call => call === 'POST /v1/registry-mcp/offers')).toHaveLength(1);
    expect(q('[data-add-list-add]')).not.toBeNull();
    expect(q('[data-add-list-remove]')).toBeNull();
    await view.unmount();
  });

  test('when the list cannot be read it says so, keeps the kind and the disclosure, and still offers Add', async () => {
    for (const failed of ['network', 'unavailable'] as const) {
      // Arrange
      const c = client({ added: false, state: 'off', rows: 0 });
      if (failed === 'network') c.box.failOffers = true;
      else c.box.offers = { state: 'unavailable', sentence: 'The MCP Registry answered 500.' };

      // Act
      const view = await mount(<McpRegistryRow client={c} />);
      await settle();

      // Assert
      expect(q('[data-will-install-unavailable]')?.textContent).toContain('could not be read just now');
      expect(q('[data-will-install-item]')).toBeNull();
      expect(q('[data-will-install]')?.textContent).toContain('MCP servers');
      expect(q('[data-will-install-line]')?.textContent).toBe('This lists what it installs, not what it does.');
      expect(q('[data-add-list-add]')).not.toBeNull();
      await view.unmount();
      document.body.replaceChildren();
    }
  });

  test.each([
    ['an empty page that goes on', { state: 'read', offers: [], more: true }],
    ['an empty page that ends', { state: 'read', offers: [], more: false }],
  ] as const)(
    'a first look with no names to show (%s) says the preview is unavailable, then Add works',
    async (_name, offers) => {
      const c = client({ added: false, state: 'off', rows: 0 });
      c.box.offers = { ...offers, offers: [] }; // a fresh mutable array: the `as const` table holds a readonly one
      const view = await mount(<McpRegistryRow client={c} />);
      await settle();
      expect(q('[data-will-install-unavailable]')?.textContent).toContain('could not be read just now');
      expect(q('[data-will-install-item]')).toBeNull();
      expect(q('[data-will-install-loading]')).toBeNull();
      expect(q('[data-will-install-kind="MCP server"]')).not.toBeNull();
      // Add is open only because the unavailable message is on screen
      expect((q('[data-add-list-add]') as HTMLButtonElement).disabled).toBe(false);
      await click('[data-add-list-add]');
      expect(c.calls).toContain('PUT /v1/registry-mcp/added');
      await view.unmount();
    },
  );

  test('says it is reading what the list offers until the first look answers', async () => {
    const c = client({ added: false, state: 'off', rows: 0 });
    const slow = new Promise<never>(() => undefined);
    const call = c.call;
    c.call = async <Answer,>(route: string, init?: { body?: unknown }): Promise<Answer> =>
      route === 'POST /v1/registry-mcp/offers' ? await slow : await call<Answer>(route, init);
    const view = await mount(<McpRegistryRow client={c} />);
    await settle();
    expect(q('[data-will-install-loading]')?.textContent).toContain('Reading what it offers');
    expect(q('[data-will-install-kind="MCP server"]')).not.toBeNull();
    // Add waits for the first look: a person never adds a list whose names they have not been shown
    expect(q('[data-add-list-add]')).not.toBeNull();
    expect((q('[data-add-list-add]') as HTMLButtonElement).disabled).toBe(true);
    await click('[data-add-list-add]');
    expect(c.calls).not.toContain('PUT /v1/registry-mcp/added');
    await view.unmount();
  });

  test('Add opens once the first look shows names, and also once it shows it is unavailable', async () => {
    for (const unavailable of [false, true]) {
      const c = client({ added: false, state: 'off', rows: 0 });
      if (unavailable) c.box.failOffers = true;
      const view = await mount(<McpRegistryRow client={c} />);
      await settle();
      expect((q('[data-add-list-add]') as HTMLButtonElement).disabled).toBe(false);
      await view.unmount();
      document.body.replaceChildren();
    }
  });

  test('asks what it offers only while it is off, and only once', async () => {
    const c = client(status({}));
    const view = await mount(<McpRegistryRow client={c} />);
    await settle();
    expect(c.calls).not.toContain('POST /v1/registry-mcp/offers');
    await click('[data-add-list-remove]');
    await settle();
    expect(c.calls.filter(call => call === 'POST /v1/registry-mcp/offers')).toHaveLength(1);
    await click('[data-add-list-add]');
    await click('[data-add-list-remove]');
    await settle();
    expect(c.calls.filter(call => call === 'POST /v1/registry-mcp/offers')).toHaveLength(1);
    await view.unmount();
  });

  test('Add turns it on, and then says how far the first read is while it goes on', async () => {
    // Arrange
    const c = client({ added: false, state: 'off', rows: 0 });
    const view = await mount(<McpRegistryRow client={c} pollMs={5} />);
    await settle();

    // Act
    await click('[data-add-list-add]');
    c.box.status = { added: true, state: 'reading', rows: 12_300 };
    await settle();
    await settle();

    // Assert
    expect(c.calls).toContain('PUT /v1/registry-mcp/added');
    expect(q('[data-add-list="mcp-registry"]')?.getAttribute('data-state')).toBe('reading');
    expect(q('[data-add-list-line]')?.textContent).toContain('12,300 servers so far');
    expect(q('[data-add-list-line]')?.textContent).toContain('goes on if you leave');
    await view.unmount();
  });

  test('once read it shows the count and when, and Remove takes it away', async () => {
    // Arrange
    const c = client(status({}));
    const view = await mount(<McpRegistryRow client={c} />);
    await settle();
    const line = q('[data-add-list-line]')?.textContent ?? '';

    // Act
    await click('[data-add-list-remove]');

    // Assert
    expect(line).toContain('97,961 servers · last read ');
    expect(q('[data-add-list="mcp-registry"]')?.getAttribute('data-state')).toBe('off');
    expect(q('[data-add-list-add]')).not.toBeNull();
    expect(q('[data-will-install]')).not.toBeNull();
    await view.unmount();
  });

  test('a failed read says why, that it tries again by itself, and still offers Remove', async () => {
    // Arrange
    const c = client(status({ state: 'failed', note: 'The MCP Registry answered 500.' }));

    // Act
    const view = await mount(<McpRegistryRow client={c} />);
    await settle();

    // Assert
    expect(q('[data-add-list-line]')?.textContent).toBe('The MCP Registry answered 500. It tries again by itself.');
    expect(q('[data-add-list-remove]')).not.toBeNull();
    await view.unmount();
  });

  test('a switch that does not go through says so, and the row stays as it was', async () => {
    // Arrange
    const c = client({ added: false, state: 'off', rows: 0 });
    c.box.failWrites = true;
    const view = await mount(<McpRegistryRow client={c} />);
    await settle();

    // Act
    await click('[data-add-list-add]');

    // Assert
    expect(q('[role="alert"]')?.textContent).toContain('did not go through');
    expect(q('[data-add-list="mcp-registry"]')?.getAttribute('data-state')).toBe('off');
    await view.unmount();
  });

  test('draws nothing until the machine has answered, and keeps what it knew when a later read fails', async () => {
    // Arrange
    const c = client(status({}));
    c.box.failReads = true;

    // Act
    const view = await mount(<McpRegistryRow client={c} />);
    await settle();

    // Assert
    expect(q('[data-add-list]')).toBeNull();
    await view.unmount();
  });
});

describe('the row keeps up with the list', () => {
  test('after a failed read it asks again, slower, so a later success shows', async () => {
    // Arrange
    const c = client(status({ state: 'failed', note: 'The MCP Registry answered 500.' }));
    const view = await mount(<McpRegistryRow client={c} pollMs={1_000} failedPollMs={5} />);
    await settle();
    const first = q('[data-add-list="mcp-registry"]')?.getAttribute('data-state');

    // Act
    c.box.status = status({});
    await settle();
    await settle();

    // Assert
    expect([first, q('[data-add-list="mcp-registry"]')?.getAttribute('data-state')]).toEqual(['failed', 'on']);
    await view.unmount();
  });

  test('when the machine cannot be asked it keeps asking, gently, and shows the answer once it comes', async () => {
    // Arrange
    const c = client(status({}));
    c.box.failReads = true;
    const view = await mount(<McpRegistryRow client={c} failedPollMs={5} />);
    await settle();
    const before = q('[data-add-list]');

    // Act
    c.box.failReads = false;
    await settle();
    await settle();

    // Assert
    expect([before, q('[data-add-list="mcp-registry"]')?.getAttribute('data-state')]).toEqual([null, 'on']);
    await view.unmount();
  });

  test('an answer asked for before Add or Remove is thrown away', async () => {
    // Arrange: the list has failed, so the row asks again; that second read is slow and will still say "failed".
    const failed = status({ state: 'failed', note: 'The MCP Registry answered 500.' });
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => {
      release = resolve;
    });
    let reads = 0;
    const c = {
      call: async <Answer,>(route: string): Promise<Answer> => {
        if (route.startsWith('PUT')) return { added: false, state: 'off', rows: 0 } as Answer;
        reads += 1;
        if (reads === 2) await slow;
        return failed as Answer;
      },
    };
    const view = await mount(<McpRegistryRow client={c} failedPollMs={5} />);
    await settle();
    await settle();

    // Act: Remove is pressed while that read is on its way, and then the read arrives.
    await click('[data-add-list-remove]');
    release();
    await settle();

    // Assert
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(q('[data-add-list="mcp-registry"]')?.getAttribute('data-state')).toBe('off');
    await view.unmount();
  });
});

describe('the words', () => {
  test('every state has one line, and a count is singular for one', () => {
    expect(serversOf(1)).toBe('1 server');
    expect(lineOf(status({ readAt: undefined }))).toBe('97,961 servers');
    expect(lineOf({ added: true, state: 'reading', rows: 0 })).toContain('first time');
    expect(lineOf({ added: true, state: 'failed', rows: 0 })).toContain('The last read did not work.');
  });
});

describe('where the row is drawn', () => {
  test('it sits in the slot Registries offers, and the plugin gives that panel', () => {
    expect(panelsInSlot(REGISTRY_ADD_LIST_SLOT)).toContain('registry-mcp.mcp-registry');
    expect(typeof app).toBe('object');
  });
});
