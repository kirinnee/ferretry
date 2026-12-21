/** The path check before any open: a path that climbs out of a home by `..` (or `.`, or an empty part) is refused, never walked. */
import { describe, expect, test } from 'bun:test';
import { nodeTranscriptFiles } from '../../../tail/adapters/transcript-files.ts';

/** A pinner that records what it was asked to open, and answers an invented regular file. */
function rig() {
  const opened: { root: string; rel: string }[] = [];
  const files = nodeTranscriptFiles({
    roots: ['/homes/a'],
    pinner: {
      pin: async (root: string) => ({
        open: async (rel: string) => {
          opened.push({ root, rel });
          return {
            metadata: { type: 'file', size: 1 },
            identities: [{ dev: 1n, ino: 2n }],
            read: async () => new Uint8Array([10]),
            close: async () => undefined,
          };
        },
        close: async () => undefined,
      }),
    } as never,
  });
  return { files, opened };
}

describe('the path fence of the Tail host', () => {
  test('a path inside a home is opened beneath it', async () => {
    const r = rig();
    expect((await r.files.read('/homes/a/data/opencode.db', 0, 1)).ok).toBe(true);
    expect(r.opened).toEqual([{ root: '/homes/a', rel: 'data/opencode.db' }]);
  });

  test.each([
    '/homes/a/../b/opencode.db',
    '/homes/a/data/../../b/x',
    '/homes/a/..',
    '/homes/a/data/./opencode.db',
    '/homes/a//data/opencode.db',
    '/homes/a/data/opencode.db/',
  ])('%s is refused before anything is opened', async path => {
    const r = rig();
    expect(await r.files.read(path, 0, 1)).toEqual({ ok: false, error: 'unreadable' });
    expect(r.opened).toEqual([]);
  });
});
