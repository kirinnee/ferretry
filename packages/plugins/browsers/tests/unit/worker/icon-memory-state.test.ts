import { describe, expect, it } from 'bun:test';
import { PAGE_ICONS_FILE } from '../../../contract/wire.ts';
import { iconMemoryState } from '../../../daemon/worker/icon-memory-state.ts';

describe('an identity’s icon memory in kernel.state', () => {
  it('reads and writes the identity’s own page-icons file, by its name', async () => {
    const calls: unknown[][] = [];
    const ports = iconMemoryState(
      {
        read: (async (file: unknown, name: unknown) => {
          calls.push(['read', file, name]);
          return { ok: true, value: { icons: { 'https://a.test': 'data:image/png;base64,AAAA' } } };
        }) as never,
        write: (async (file: unknown, value: unknown, name: unknown) => {
          calls.push(['write', file, value, name]);
        }) as never,
      },
      'work',
    );
    expect(await ports.load()).toEqual({ icons: { 'https://a.test': 'data:image/png;base64,AAAA' } });
    await ports.save({ icons: { 'https://b.test': 'data:image/png;base64,BBBB' }, extra: 'dropped' });
    expect(calls).toEqual([
      ['read', PAGE_ICONS_FILE, 'work'],
      ['write', PAGE_ICONS_FILE, { icons: { 'https://b.test': 'data:image/png;base64,BBBB' } }, 'work'],
    ]);
  });

  it('starts empty when the file is damaged', async () => {
    const ports = iconMemoryState(
      {
        read: (async () => ({ ok: false, error: { kind: 'damaged' } })) as never,
        write: (async () => undefined) as never,
      },
      'work',
    );
    expect(await ports.load()).toBeUndefined();
  });

  it('is a collection file of its own per identity, owner-only, declared with a size limit', () => {
    expect(PAGE_ICONS_FILE.path).toBe('icons/*.json');
    expect(PAGE_ICONS_FILE.mode).toBe(0o600);
    expect(PAGE_ICONS_FILE.maxBytes).toBeGreaterThan(0);
  });
});
