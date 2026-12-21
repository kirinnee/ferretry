import { describe, expect, it } from 'bun:test';
import { FAVICON_MAX_URL_CHARS } from '../../../daemon/worker/favicon.ts';
import {
  ICON_MEMORY_MAX_ORIGINS,
  type IconAdmission,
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

describe('a pair the status would not show exactly as it is', () => {
  const profile = { incognito: false };
  const flush = async (): Promise<void> => {
    for (let n = 0; n < 12; n += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };
  /** A decision that denies a pair when either text holds a string the "redaction" has learned. */
  const learning = () => {
    const known: string[] = [];
    const admit: IconAdmission = async pairs =>
      pairs.map(([origin, icon]) => known.every(secret => !origin.includes(secret) && !icon.includes(secret)));
    return { known, admit };
  };
  // Another valid icon that does NOT hold the learned string: a 17-pixel-wide picture differs from ICON inside it.
  const WIDER = `data:image/png;base64,${Buffer.concat([PNG16.subarray(0, 19), Buffer.from([17]), PNG16.subarray(20)]).toString('base64')}`;
  const SECRET = ICON.slice(42, 54);
  const lastSaved = (ports: { saves: unknown[] }): string => JSON.stringify(ports.saves.at(-1) ?? {});

  it('is never remembered, never written, and not shown from the memory either', async () => {
    const ports = fake();
    const memory = new IconMemory(ports, async pairs => pairs.map(([, icon]) => icon !== OTHER));
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    await withRememberedIcons({ pages: [{ id: '2', url: 'https://b.test/', ...profile, favicon: OTHER }] }, memory);
    await flush();
    expect(memory.recall('https://b.test')).toBeUndefined();
    expect(JSON.stringify(ports.saves)).toContain(ICON);
    expect(JSON.stringify(ports.saves)).not.toContain(OTHER);
  });

  it('is forgotten, and so rewritten out of the file, when the memory held it before the redaction learned it', async () => {
    const ports = fake();
    const { known, admit } = learning();
    const memory = new IconMemory(ports, admit);
    memory.remember('https://a.test', ICON);
    await flush();
    known.push(SECRET);
    const shown = (await withRememberedIcons(
      { pages: [{ id: '1', url: 'https://a.test/x', ...profile }] },
      memory,
    )) as {
      pages: Record<string, unknown>[];
    };
    await flush();
    expect(shown.pages[0]).not.toHaveProperty('favicon');
    expect(memory.recall('https://a.test')).toBeUndefined();
    expect(lastSaved(ports)).not.toContain(SECRET);
  });

  it('is evicted from the file at once when the page keeps supplying the same icon after the redaction learned a value in it', async () => {
    const ports = fake();
    const { known, admit } = learning();
    const memory = new IconMemory(ports, admit);
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    await flush();
    expect(lastSaved(ports)).toContain(ICON);
    known.push(SECRET);
    // The page still has its icon: it is shown nowhere new, and what was stored for its origin goes.
    await withRememberedIcons({ pages: [{ id: '2', url: 'https://a.test/again', ...profile, favicon: ICON }] }, memory);
    await flush();
    expect(memory.recall('https://a.test')).toBeUndefined();
    expect(lastSaved(ports)).not.toContain(SECRET);
    expect(lastSaved(ports)).not.toContain('a.test');
  });

  it('leaves the file at the next flush whichever origin caused it, even if its own page never comes back', async () => {
    const ports = fake();
    const { known, admit } = learning();
    const memory = new IconMemory(ports, admit);
    memory.remember('https://a.test', ICON);
    await flush();
    known.push(SECRET);
    // Only ANOTHER origin is remembered: the flush it causes re-checks everything it writes.
    memory.remember('https://b.test', WIDER);
    await flush();
    expect(WIDER).not.toContain(SECRET);
    expect(lastSaved(ports)).toContain('b.test');
    expect(lastSaved(ports)).not.toContain('a.test');
    expect(lastSaved(ports)).not.toContain(SECRET);
    expect(memory.recall('https://a.test')).toBeUndefined();
  });

  it('is judged with its ORIGIN too: an ordinary icon under an origin the status would mask is never written, and a stored key that fails goes', async () => {
    const ports = fake();
    const { known, admit } = learning();
    const memory = new IconMemory(ports, admit);
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://ok.test/', ...profile, favicon: ICON }] }, memory);
    await withRememberedIcons(
      { pages: [{ id: '2', url: 'https://secret-host.test/', ...profile, favicon: ICON }] },
      memory,
    );
    await flush();
    expect(lastSaved(ports)).toContain('https://ok.test');
    expect(lastSaved(ports)).toContain('https://secret-host.test');
    // The redaction learns the hostname after it was stored: the next flush (for anything) drops the key.
    const stored = new IconMemory(fake(), admit);
    known.push('secret-host');
    expect(await stored.admits('https://secret-host.test', ICON)).toBe(false);
    expect(await stored.admits('https://ok.test', ICON)).toBe(true);
    await withRememberedIcons(
      { pages: [{ id: '3', url: 'https://secret-host.test/', ...profile, favicon: ICON }] },
      memory,
    );
    await withRememberedIcons({ pages: [{ id: '4', url: 'https://other.test/', ...profile, favicon: OTHER }] }, memory);
    await flush();
    expect(lastSaved(ports)).not.toContain('secret-host');
    expect(lastSaved(ports)).toContain('https://other.test');
    expect(memory.recall('https://secret-host.test')).toBeUndefined();
  });

  it('fails closed when the decision itself fails: nothing is shown, remembered or kept in the file', async () => {
    const ports = fake();
    const memory = new IconMemory(ports, async () => {
      throw new Error('vault locked');
    });
    expect(await memory.admits('https://a.test', ICON)).toBe(false);
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    memory.remember('https://b.test', ICON);
    await flush();
    expect(memory.recall('https://a.test')).toBeUndefined();
    expect(memory.recall('https://b.test')).toBeUndefined();
    expect(lastSaved(ports)).toBe(JSON.stringify({ icons: {} }));
    memory.forget('https://never-there.test');
  });

  it('is refused whole when the decision answers the wrong number of verdicts', async () => {
    const ports = fake();
    const memory = new IconMemory(ports, async () => []);
    memory.remember('https://a.test', ICON);
    await flush();
    expect(memory.recall('https://a.test')).toBeUndefined();
    expect(lastSaved(ports)).toBe(JSON.stringify({ icons: {} }));
  });
});

describe('a page the worker withheld its icon from', () => {
  const flush = async (): Promise<void> => {
    for (let n = 0; n < 12; n += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };

  it('neither persists a fresh icon nor falls back to a remembered one', async () => {
    const ports = fake();
    const memory = new IconMemory(ports);
    memory.remember('https://a.test', ICON);
    await flush();
    const saves = ports.saves.length;
    const withheld = { id: '1', url: 'https://a.test/login', incognito: false, faviconWithheld: true };
    const out = (await withRememberedIcons(
      { pages: [withheld, { ...withheld, id: '2', favicon: OTHER }] },
      memory,
    )) as {
      pages: Record<string, unknown>[];
    };
    await flush();
    expect(out.pages[0]).not.toHaveProperty('favicon');
    expect(out.pages[0]).not.toHaveProperty('faviconWhy');
    // Its own icon is not written (the stored one for the origin is left as it was).
    expect(memory.recall('https://a.test')).toBe(ICON);
    expect(ports.saves.length).toBe(saves);
    expect(JSON.stringify(ports.saves)).not.toContain(OTHER);
  });
});

describe('a save that fails', () => {
  const profile = { incognito: false };
  const flush = async (): Promise<void> => {
    for (let n = 0; n < 20; n += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  const SECRET = ICON.slice(42, 54);
  const timers = (delaysMs: readonly number[]) => ({
    delaysMs,
    after: (ms: number, run: () => void) => void setTimeout(run, ms),
  });

  /** A port whose saves can be made to fail, remembering the last document that really got written. */
  function flaky() {
    const state = { fail: false, attempts: 0, file: undefined as unknown };
    const ports: IconMemoryPorts = {
      load: async () => undefined,
      save: async document => {
        state.attempts += 1;
        if (state.fail) throw new Error('disk full');
        state.file = document;
      },
    };
    return { state, ports };
  }

  it('keeps the sanitized rewrite pending: another status for the same denied icon leaves the file clean', async () => {
    const { state, ports } = flaky();
    let learned = false;
    const memory = new IconMemory(
      ports,
      async pairs => pairs.map(([, icon]) => !learned || !icon.includes(SECRET)),
      timers([]),
    );
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    await flush();
    expect(JSON.stringify(state.file)).toContain(ICON);
    learned = true;
    state.fail = true;
    const denied = { pages: [{ id: '2', url: 'https://a.test/again', ...profile, favicon: ICON }] };
    await withRememberedIcons(denied, memory);
    await flush();
    // The save failed: the file still holds it, and memory has already let go of it.
    expect(JSON.stringify(state.file)).toContain(ICON);
    expect(memory.recall('https://a.test')).toBeUndefined();
    state.fail = false;
    await withRememberedIcons(denied, memory);
    await flush();
    expect(JSON.stringify(state.file)).not.toContain(SECRET);
    expect(JSON.stringify(state.file)).not.toContain('a.test');
  });

  it('is retried on its own after a delay, a bounded number of times', async () => {
    const { state, ports } = flaky();
    const memory = new IconMemory(ports, undefined, timers([1, 1]));
    state.fail = true;
    memory.remember('https://a.test', ICON);
    await flush();
    // One try and two retries, then it waits for the next status instead of looping.
    expect(state.attempts).toBe(3);
    state.fail = false;
    memory.forget('https://nothing-here.test');
    await flush();
    expect(state.attempts).toBe(4);
    expect(JSON.stringify(state.file)).toContain(ICON);
  });

  it('is retried by the timer and the file is written once the disk works again', async () => {
    const { state, ports } = flaky();
    const memory = new IconMemory(ports, undefined, timers([1, 1, 1]));
    state.fail = true;
    memory.remember('https://a.test', ICON);
    await new Promise(resolve => setTimeout(resolve, 2));
    state.fail = false;
    await flush();
    expect(JSON.stringify(state.file)).toContain(ICON);
  });
});
