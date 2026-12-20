import { describe, expect, test } from 'bun:test';
import { copySession, type SessionFile, type SessionName, type SessionSource } from '../../daemon/lib/session-copy.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

/** A source over a map of folder -> names and file -> answer, recording every folder asked for. */
function source(tree: Record<string, readonly SessionName[]>, files: Record<string, SessionFile>) {
  const asked: string[] = [];
  const made: SessionSource = {
    names: async folder => {
      asked.push(folder);
      return tree[folder] ?? [];
    },
    read: async file => files[file] ?? { outcome: 'skipped' },
  };
  return { made, asked };
}

describe('copySession', () => {
  test('hands every regular file under its path inside the session; a link or other leaf is never asked for', async () => {
    const s = source(
      {
        s: [
          { name: 'a.json', kind: 'file' },
          { name: 'nested', kind: 'directory' },
          { name: 'alias', kind: 'other' },
        ],
        's/nested': [
          { name: 'deep', kind: 'directory' },
          { name: 'hard.txt', kind: 'file' },
        ],
        's/nested/deep': [{ name: 'part.json', kind: 'file' }],
      },
      {
        's/a.json': { outcome: 'bytes', bytes: bytes('a') },
        's/nested/deep/part.json': { outcome: 'bytes', bytes: bytes('p') },
        's/nested/hard.txt': { outcome: 'skipped' },
      },
    );
    const put: [string, string][] = [];
    const count = await copySession(s.made, 's', async (relative, content) => {
      put.push([relative, new TextDecoder().decode(content)]);
    });
    expect(count).toBe(2);
    expect(put).toEqual([
      ['a.json', 'a'],
      ['nested/deep/part.json', 'p'],
    ]);
    expect(s.asked).toEqual(['s', 's/nested', 's/nested/deep']);
  });

  test('a session that holds no file answers zero', async () => {
    const s = source({ s: [{ name: 'empty', kind: 'directory' }] }, {});
    expect(await copySession(s.made, 's', async () => {})).toBe(0);
  });

  test('a file past the size cap stops the carry', async () => {
    const s = source({ s: [{ name: 'huge.bin', kind: 'file' }] }, { 's/huge.bin': { outcome: 'too_large' } });
    await expect(copySession(s.made, 's', async () => {})).rejects.toThrow('too large');
  });

  test('more names than the cap stops the carry', async () => {
    const names: SessionName[] = ['a', 'b', 'c'].map(name => ({ name, kind: 'other' as const }));
    const s = source({ s: names }, {});
    await expect(copySession(s.made, 's', async () => {}, 3)).resolves.toBe(0);
    await expect(copySession(s.made, 's', async () => {}, 2)).rejects.toThrow('too many');
  });
});
