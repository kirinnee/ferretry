import { describe, expect, it } from 'bun:test';
import { FAVICON_MAX_URL_CHARS } from '../../../daemon/worker/favicon.ts';
import {
  ICON_MEMORY_MAX_ORIGINS,
  type IconAdmission,
  IconMemory,
  admittedBy,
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
/** Another valid icon that does NOT hold ICON's middle: a 17-pixel-wide picture differs from ICON inside it. */
const WIDER = `data:image/png;base64,${Buffer.concat([PNG16.subarray(0, 19), Buffer.from([17]), PNG16.subarray(20)]).toString('base64')}`;
const SECRET = ICON.slice(42, 54);
const profile = { incognito: false };

describe('the origin an icon is remembered for', () => {
  it('is the http(s) origin of a page address and nothing else', () => {
    expect(originOf('https://site.test/a/b?c#d')).toBe('https://site.test');
    expect(originOf('http://127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080');
    for (const bad of ['about:blank', 'file:///etc/passwd', 'data:text/html,x', 'nope', '', undefined, 5, null])
      expect(originOf(bad)).toBeUndefined();
  });
});

describe('an identity’s icon memory (RAM only)', () => {
  it('remembers a checked icon per origin and recalls it', () => {
    const memory = new IconMemory();
    memory.remember('https://a.test', ICON);
    expect(memory.recall('https://a.test')).toBe(ICON);
    expect(memory.recall('https://b.test')).toBeUndefined();
    memory.remember('https://a.test', OTHER);
    expect(memory.recall('https://a.test')).toBe(OTHER);
    memory.forget('https://a.test');
    expect(memory.recall('https://a.test')).toBeUndefined();
  });

  it('is only memory: nothing about it can reach a disk', () => {
    // The class takes no ports and has no save, load, flush or timer: a restart is a fresh, empty memory.
    expect(new IconMemory().recall('https://a.test')).toBeUndefined();
    expect(Object.getOwnPropertyNames(IconMemory.prototype).sort()).toEqual(
      ['admits', 'constructor', 'forget', 'recall', 'remember'].sort(),
    );
  });

  it('remembers nothing that is not exactly a checked icon for an http(s) origin', () => {
    const memory = new IconMemory();
    for (const [origin, icon] of [
      ['https://a.test', 'https://a.test/i.png'],
      ['https://a.test', `data:image/png;base64,${Buffer.from('<svg/>').toString('base64')}`],
      ['https://a.test', `data:image/png;base64,${'A'.repeat(FAVICON_MAX_URL_CHARS)}`],
      ['https://a.test/page', ICON],
      ['about:blank', ICON],
    ] as const) {
      memory.remember(origin, icon);
      expect(memory.recall(origin)).toBeUndefined();
    }
    expect(memory.recall('https://a.test')).toBeUndefined();
  });

  it('keeps at most ICON_MEMORY_MAX_ORIGINS origins, forgetting the least recently used first', () => {
    const memory = new IconMemory();
    for (let index = 0; index < ICON_MEMORY_MAX_ORIGINS; index += 1) memory.remember(`https://site${index}.test`, ICON);
    expect(memory.recall('https://site0.test')).toBe(ICON);
    memory.remember('https://extra.test', ICON);
    expect(memory.recall('https://site1.test')).toBeUndefined();
    expect(memory.recall('https://site0.test')).toBe(ICON);
    expect(memory.recall('https://extra.test')).toBe(ICON);
  });
});

describe('a worker reply with the memory applied', () => {
  it('remembers the icon a profile page came with and fills a later page of that origin that has none, dropping its reason', async () => {
    const memory = new IconMemory();
    await withRememberedIcons({ pages: [{ id: 'p1', url: 'https://a.test/one', ...profile, favicon: ICON }] }, memory);
    const later = (await withRememberedIcons(
      { pages: [{ id: 'p2', url: 'https://a.test/two', ...profile, faviconWhy: 'unavailable' }], other: 1 },
      memory,
    )) as { pages: Record<string, unknown>[]; other: number };
    expect(later.other).toBe(1);
    expect(later.pages[0]).toEqual({ id: 'p2', url: 'https://a.test/two', incognito: false, favicon: ICON });
  });

  it('leaves a page alone when it has its own icon, no remembered one, no http(s) origin, or is not attested to be in the profile', async () => {
    const memory = new IconMemory();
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
    // An incognito page's icon is never remembered.
    await withRememberedIcons(
      { pages: [{ id: '9', url: 'https://secret.test/', incognito: true, favicon: ICON }] },
      memory,
    );
    expect(memory.recall('https://secret.test')).toBeUndefined();
  });

  it('passes a reply that is no page list straight through', async () => {
    const memory = new IconMemory();
    for (const reply of [undefined, 'text', { pages: 'no' }, { url: 'https://a.test/' }, null])
      expect(await withRememberedIcons(reply, memory)).toBe(reply);
  });
});

describe('a pair the status would not show exactly as it is', () => {
  /** A decision that denies a pair when either text holds a string the "redaction" has learned. */
  const learning = () => {
    const known: string[] = [];
    const admit: IconAdmission = async (origin, icon) =>
      known.every(secret => !origin.includes(secret) && !icon.includes(secret));
    return { known, admit };
  };

  it('is never remembered and not shown from the memory either', async () => {
    const memory = new IconMemory(async (_origin, icon) => icon !== OTHER);
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    await withRememberedIcons({ pages: [{ id: '2', url: 'https://b.test/', ...profile, favicon: OTHER }] }, memory);
    expect(memory.recall('https://a.test')).toBe(ICON);
    expect(memory.recall('https://b.test')).toBeUndefined();
  });

  it('is forgotten when the memory held it before the redaction learned it, and not shown', async () => {
    const { known, admit } = learning();
    const memory = new IconMemory(admit);
    memory.remember('https://a.test', ICON);
    known.push(SECRET);
    const shown = (await withRememberedIcons(
      { pages: [{ id: '1', url: 'https://a.test/x', ...profile }] },
      memory,
    )) as {
      pages: Record<string, unknown>[];
    };
    expect(shown.pages[0]).not.toHaveProperty('favicon');
    expect(memory.recall('https://a.test')).toBeUndefined();
  });

  it('evicts what was remembered when the page keeps supplying the same icon after the redaction learned a value in it', async () => {
    const { known, admit } = learning();
    const memory = new IconMemory(admit);
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    expect(memory.recall('https://a.test')).toBe(ICON);
    known.push(SECRET);
    await withRememberedIcons({ pages: [{ id: '2', url: 'https://a.test/again', ...profile, favicon: ICON }] }, memory);
    expect(memory.recall('https://a.test')).toBeUndefined();
  });

  it('is judged with its ORIGIN too: an ordinary icon under an origin the status would mask is not remembered', async () => {
    const { known, admit } = learning();
    known.push('secret-host');
    const memory = new IconMemory(admit);
    await withRememberedIcons(
      { pages: [{ id: '1', url: 'https://secret-host.test/', ...profile, favicon: WIDER }] },
      memory,
    );
    await withRememberedIcons({ pages: [{ id: '2', url: 'https://ok.test/', ...profile, favicon: WIDER }] }, memory);
    expect(memory.recall('https://secret-host.test')).toBeUndefined();
    expect(memory.recall('https://ok.test')).toBe(WIDER);
  });

  it('fails closed when the decision itself fails', async () => {
    const memory = new IconMemory(async () => {
      throw new Error('vault locked');
    });
    expect(await memory.admits('https://a.test', ICON)).toBe(false);
    await withRememberedIcons({ pages: [{ id: '1', url: 'https://a.test/', ...profile, favicon: ICON }] }, memory);
    expect(memory.recall('https://a.test')).toBeUndefined();
  });

  it('is decided by the status’s own redaction: origin and icon each through the sliced door when there is one', async () => {
    const asked: string[] = [];
    const admit = admittedBy({
      read: async fn =>
        await fn({
          text: text => {
            asked.push(`text ${text}`);
            return text;
          },
          textAsync: async text => {
            asked.push(`sliced ${text.slice(0, 12)}`);
            return text.replace(SECRET, '***');
          },
        }),
    });
    expect(await admit('https://a.test', WIDER)).toBe(true);
    expect(await admit('https://a.test', ICON)).toBe(false);
    expect(asked.every(line => line.startsWith('sliced'))).toBe(true);
    const plain = admittedBy({ read: async fn => await fn({ text: text => text.replace('secret', '*') }) });
    expect(await plain('https://a.test', ICON)).toBe(true);
    expect(await plain('https://secret.test', ICON)).toBe(false);
  });
});

describe('a page the worker withheld its icon from', () => {
  it('neither remembers a fresh icon nor falls back to a remembered one', async () => {
    const memory = new IconMemory();
    memory.remember('https://a.test', ICON);
    const withheld = { id: '1', url: 'https://a.test/login', incognito: false, faviconWithheld: true };
    const out = (await withRememberedIcons(
      { pages: [withheld, { ...withheld, id: '2', favicon: OTHER }] },
      memory,
    )) as {
      pages: Record<string, unknown>[];
    };
    expect(out.pages[0]).not.toHaveProperty('favicon');
    expect(out.pages[0]).not.toHaveProperty('faviconWhy');
    expect(memory.recall('https://a.test')).toBe(ICON);
  });
});
