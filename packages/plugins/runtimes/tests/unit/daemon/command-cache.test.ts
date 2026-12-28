/** A command is answered synchronously from what was looked up before, and a name never looked up is not found. */
import { describe, expect, it } from 'bun:test';
import { CommandCache } from '../../../daemon/adapters/command-cache.ts';

describe('the command cache', () => {
  it('finds nothing before a prime, then the path the host found, and not found for a name the host did not find', async () => {
    const asked: string[] = [];
    const cache = new CommandCache(
      {
        which: async name => {
          asked.push(name);
          return name === 'claude' ? '/bin/claude' : undefined;
        },
      },
      () => 0,
    );
    expect(cache.which('claude')).toBeUndefined();

    await cache.prime(['claude', 'codex', 'claude']);

    expect(cache.which('claude')).toBe('/bin/claude');
    expect(cache.which('codex')).toBeUndefined();
    expect(asked.toSorted()).toEqual(['claude', 'codex']);
  });

  it('asks again only once the window has passed, so a tool installed since is seen by a later read', async () => {
    let now = 0;
    let installed = false;
    let asks = 0;
    const cache = new CommandCache(
      {
        which: async () => {
          asks += 1;
          return installed ? '/bin/codex' : undefined;
        },
      },
      () => now,
      1_000,
    );
    await cache.prime(['codex']);
    installed = true;
    now = 999;
    await cache.prime(['codex']);
    expect(cache.which('codex')).toBeUndefined();
    expect(asks).toBe(1);

    now = 1_000;
    await cache.prime(['codex']);

    expect(cache.which('codex')).toBe('/bin/codex');
    expect(asks).toBe(2);
  });

  it('keeps no answer given before the owner of the tool could be asked: the next read asks again, within the window', async () => {
    const owner = { started: false };
    let asks = 0;
    const cache = new CommandCache(
      {
        settled: () => owner.started,
        which: async () => {
          asks += 1;
          return owner.started ? '/own/claude' : undefined;
        },
      },
      () => 0,
    );
    await cache.prime(['claude']);
    expect(cache.which('claude')).toBeUndefined();
    expect(cache.silent('claude')).toBe('unasked');

    owner.started = true;
    await cache.prime(['claude']);
    await cache.prime(['claude']);

    expect(cache.which('claude')).toBe('/own/claude');
    expect(cache.silent('claude')).toBeUndefined();
    expect(asks).toBe(2);
  });

  it('lets no lookup that began earlier and answers later change a newer answer', async () => {
    const early = Promise.withResolvers<void>();
    let started = false;
    const cache = new CommandCache(
      {
        settled: () => started,
        which: async () => {
          if (started) return '/own/claude';
          await early.promise;
          return undefined;
        },
      },
      () => 0,
    );
    const first = cache.prime(['claude']);
    started = true;
    await cache.prime(['claude']);
    early.resolve();
    await first;

    expect(cache.which('claude')).toBe('/own/claude');
    expect(cache.silent('claude')).toBeUndefined();
  });

  it('counts a lookup that throws as not found, says that it failed, and asks again at the next read', async () => {
    let broken = true;
    const cache = new CommandCache(
      {
        which: async () => {
          if (broken) throw new Error('the lookup failed');
          return '/bin/claude';
        },
      },
      () => 0,
    );

    await cache.prime(['claude']);

    expect(cache.which('claude')).toBeUndefined();
    expect(cache.silent('claude')).toBe('failed');
    broken = false;
    await cache.prime(['claude']);
    expect(cache.which('claude')).toBe('/bin/claude');
    expect(cache.silent('claude')).toBeUndefined();
  });

  it('refresh asks again inside the window, which prime would not', async () => {
    let found: string | undefined;
    const cache = new CommandCache({ which: async () => found }, () => 0);
    await cache.prime(['claude']);
    found = '/bin/claude';
    await cache.prime(['claude']);
    expect(cache.which('claude')).toBeUndefined();

    await cache.refresh(['claude']);

    expect(cache.which('claude')).toBe('/bin/claude');
  });
});

describe('the command cache bound', () => {
  it('keeps at most 256 lookups and forgets the least recently used one', async () => {
    const cache = new CommandCache({ which: async name => `/bin/${name}` }, () => 0);
    const names = Array.from({ length: 257 }, (_, i) => `tool${i}`);
    await cache.prime(names.slice(0, 256));
    expect(cache.which('tool0')).toBe('/bin/tool0'); // tool0 becomes the newest
    await cache.prime([names[256] as string]); // the 257th lookup evicts tool1
    expect(cache.which('tool1')).toBeUndefined();
    expect(cache.which('tool0')).toBe('/bin/tool0');
    expect(cache.which('tool256')).toBe('/bin/tool256');
  });
});
