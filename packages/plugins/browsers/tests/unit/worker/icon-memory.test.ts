import { describe, expect, it } from 'bun:test';
import { FAVICON_MAX_URL_CHARS } from '../../../daemon/worker/favicon.ts';
import {
  ICON_MEMORY_MAX_ORIGINS,
  IconMemory,
  type IconMemoryPorts,
  originOf,
  withRememberedIcons,
} from '../../../daemon/worker/icon-memory.ts';

const PNG16 = Buffer.from(
  Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 16, 8, 6,
    0, 0, 0, 0, 0, 0, 0,
  ]),
);
const ICON = `data:image/png;base64,${PNG16.toString('base64')}`;
const OTHER = `data:image/png;base64,${Buffer.concat([PNG16, Buffer.from([1])]).toString('base64')}`;
const settle = async (): Promise<void> => {
  for (let step = 0; step < 6; step += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

function fake(saved?: unknown): IconMemoryPorts & { readonly saves: unknown[] } {
  const saves: unknown[] = [];
  return {
    saves,
    load: async () => saved,
    save: async document => void saves.push(document),
  };
}

describe('the origin an icon is remembered for', () => {
  it('is the http(s) origin of a page address and nothing else', () => {
    expect(originOf('https://site.test/a/b?c#d')).toBe('https://site.test');
    expect(originOf('http://127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080');
    for (const bad of ['about:blank', 'file:///etc/passwd', 'data:text/html,x', 'not an address', 42, undefined])
      expect(originOf(bad)).toBeUndefined();
  });
});

describe('an identity’s icon memory', () => {
  it('remembers a checked icon per origin, recalls it, and saves the whole memory once per change', async () => {
    const ports = fake();
    const memory = new IconMemory(ports);
    await memory.ready();
    memory.remember('https://a.test', ICON);
    memory.remember('https://a.test', ICON);
    await settle();
    expect(memory.recall('https://a.test')).toBe(ICON);
    expect(memory.recall('https://b.test')).toBeUndefined();
    expect(ports.saves).toEqual([{ icons: { 'https://a.test': ICON } }]);
    memory.remember('https://a.test', OTHER);
    await settle();
    expect(ports.saves).toHaveLength(2);
    // A read writes nothing.
    memory.recall('https://a.test');
    await settle();
    expect(ports.saves).toHaveLength(2);
  });

  it('remembers nothing that is not exactly a checked icon for an http(s) origin', async () => {
    const ports = fake();
    const memory = new IconMemory(ports);
    for (const [origin, icon] of [
      ['https://a.test', 'https://a.test/i.png'],
      ['https://a.test', `data:image/png;base64,${Buffer.from('<svg/>').toString('base64')}`],
      ['https://a.test', `data:image/png;base64,${'A'.repeat(FAVICON_MAX_URL_CHARS)}`],
      ['https://a.test/page', ICON],
      ['about:blank', ICON],
    ] as const)
      memory.remember(origin, icon);
    await settle();
    expect(ports.saves).toEqual([]);
    expect(memory.recall('https://a.test')).toBeUndefined();
  });

  it('forgets the least recently used origin past the limit', async () => {
    const memory = new IconMemory(fake());
    for (let index = 0; index < ICON_MEMORY_MAX_ORIGINS; index += 1) memory.remember(`https://site${index}.test`, ICON);
    expect(memory.recall('https://site0.test')).toBe(ICON);
    memory.remember('https://extra.test', ICON);
    expect(memory.recall('https://site1.test')).toBeUndefined();
    expect(memory.recall('https://site0.test')).toBe(ICON);
    expect(memory.recall('https://extra.test')).toBe(ICON);
  });

  it('reads the saved memory back, re-checking every entry (a hand-edited file smuggles nothing) and the limit', async () => {
    const saved = {
      icons: {
        'https://ok.test': ICON,
        'https://svg.test': `data:image/png;base64,${Buffer.from('<svg/>').toString('base64')}`,
        'https://url.test': 'https://evil.test/i.png',
        'https://path.test/x': ICON,
        'javascript:alert(1)': ICON,
      },
    };
    const memory = new IconMemory(fake(saved));
    await memory.ready();
    expect(memory.recall('https://ok.test')).toBe(ICON);
    for (const refused of ['https://svg.test', 'https://url.test', 'https://path.test/x'])
      expect(memory.recall(refused)).toBeUndefined();
    const crowd = Object.fromEntries(
      Array.from({ length: ICON_MEMORY_MAX_ORIGINS + 5 }, (_, index) => [`https://s${index}.test`, ICON]),
    );
    const trimmed = new IconMemory(fake({ icons: crowd }));
    await trimmed.ready();
    expect(trimmed.recall('https://s0.test')).toBeUndefined();
    expect(trimmed.recall(`https://s${ICON_MEMORY_MAX_ORIGINS + 4}.test`)).toBe(ICON);
  });

  it('starts empty when the saved file is missing, unreadable or the wrong shape, and survives a failing save', async () => {
    for (const saved of [undefined, 'nonsense', { nope: 1 }, { icons: [] }]) {
      const memory = new IconMemory(fake(saved));
      await memory.ready();
      expect(memory.recall('https://a.test')).toBeUndefined();
    }
    const failing = new IconMemory({
      load: async () => {
        throw new Error('disk');
      },
      save: async () => {
        throw new Error('disk');
      },
    });
    failing.remember('https://a.test', ICON);
    await settle();
    expect(failing.recall('https://a.test')).toBe(ICON);
  });

  it('coalesces a burst of changes into one write after the one in flight', async () => {
    let release: () => void = () => undefined;
    const saves: unknown[] = [];
    const memory = new IconMemory({
      load: async () => undefined,
      save: async document => {
        saves.push(document);
        if (saves.length === 1) await new Promise<void>(resolve => (release = resolve));
      },
    });
    memory.remember('https://a.test', ICON);
    await settle();
    memory.remember('https://b.test', ICON);
    memory.remember('https://c.test', ICON);
    await settle();
    expect(saves).toHaveLength(1);
    release();
    await settle();
    expect(saves).toHaveLength(2);
    expect(Object.keys((saves[1] as { icons: object }).icons)).toEqual([
      'https://a.test',
      'https://b.test',
      'https://c.test',
    ]);
  });
});

describe('a worker reply with the memory applied', () => {
  const profile = { incognito: false };

  it('remembers the icon a profile page came with and fills a later page of that origin that has none, dropping its reason', async () => {
    const memory = new IconMemory(fake());
    await withRememberedIcons({ pages: [{ id: 'p1', url: 'https://a.test/one', ...profile, favicon: ICON }] }, memory);
    const later = (await withRememberedIcons(
      { pages: [{ id: 'p2', url: 'https://a.test/two', ...profile, faviconWhy: 'unavailable' }], other: 1 },
      memory,
    )) as { pages: Record<string, unknown>[]; other: number };
    expect(later.other).toBe(1);
    expect(later.pages[0]).toEqual({ id: 'p2', url: 'https://a.test/two', incognito: false, favicon: ICON });
  });

  it('leaves a page alone when it has its own icon, no remembered one, no http(s) origin, or is not attested to be in the profile', async () => {
    const memory = new IconMemory(fake());
    memory.remember('https://a.test', ICON);
    const reply = {
      pages: [
        { id: '1', url: 'https://a.test/', incognito: false, favicon: OTHER },
        { id: '2', url: 'https://b.test/', incognito: false, faviconWhy: 'none' },
        { id: '3', url: 'about:blank', incognito: false },
        { id: '4', url: 'https://a.test/', incognito: true },
        { id: '5', url: 'https://a.test/' },
        'not a page',
      ],
    };
    const out = (await withRememberedIcons(reply, memory)) as { pages: unknown[] };
    expect(out.pages).toEqual(reply.pages);
    // A page of the profile that came with an icon of its own replaced what was remembered.
    expect(memory.recall('https://a.test')).toBe(OTHER);
    // An incognito page's icon is never written down.
    await withRememberedIcons(
      { pages: [{ id: '9', url: 'https://secret.test/', incognito: true, favicon: ICON }] },
      memory,
    );
    expect(memory.recall('https://secret.test')).toBeUndefined();
  });

  it('passes a reply that is no page list straight through', async () => {
    const memory = new IconMemory(fake());
    for (const reply of [undefined, 'text', { pages: 'no' }, { url: 'https://a.test/' }, null])
      expect(await withRememberedIcons(reply, memory)).toBe(reply);
  });
});

describe('an icon the status would not show exactly as it is', () => {
  const profile = { incognito: false };
  const flush = async (): Promise<void> => {
    for (let n = 0; n < 8; n += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };

  it('is never remembered, never written, and not shown from the memory either', async () => {
    const ports = fake();
    const memory = new IconMemory(ports, async favicon => favicon !== OTHER);
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    await withRememberedIcons({ pages: [{ id: '2', url: 'https://b.test/', ...profile, favicon: OTHER }] }, memory);
    await flush();
    expect(memory.recall('https://b.test')).toBeUndefined();
    expect(JSON.stringify(ports.saves)).toContain(ICON);
    expect(JSON.stringify(ports.saves)).not.toContain(OTHER);
  });

  it('is forgotten, and so rewritten out of the file, when the memory held it before the redaction learned it', async () => {
    const ports = fake();
    let secret = '';
    const memory = new IconMemory(ports, async favicon => secret === '' || !favicon.includes(secret));
    memory.remember('https://a.test', ICON);
    await flush();
    secret = ICON.slice(40, 52);
    const shown = (await withRememberedIcons(
      { pages: [{ id: '1', url: 'https://a.test/x', ...profile }] },
      memory,
    )) as {
      pages: Record<string, unknown>[];
    };
    await flush();
    expect(shown.pages[0]).not.toHaveProperty('favicon');
    expect(memory.recall('https://a.test')).toBeUndefined();
    expect(JSON.stringify(ports.saves.at(-1))).not.toContain(secret);
  });

  it('fails closed when the decision itself fails', async () => {
    const ports = fake();
    const memory = new IconMemory(ports, async () => {
      throw new Error('vault locked');
    });
    expect(await memory.admits(ICON)).toBe(false);
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    await flush();
    expect(memory.recall('https://a.test')).toBeUndefined();
    expect(ports.saves).toEqual([]);
    memory.forget('https://never-there.test');
  });
});
