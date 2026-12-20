import { describe, expect, test } from 'bun:test';
import { copySession, type SessionFile, type SessionName, type SessionSource } from '../../daemon/lib/session-copy.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

/** A source over a map of folder -> names and file -> answer, recording every folder asked for. */
function source(tree: Record<string, readonly SessionName[]>, files: Record<string, SessionFile>) {
  const asked: string[] = [];
  const read: string[] = [];
  const made: SessionSource = {
    names: async folder => {
      asked.push(folder);
      return tree[folder] ?? [];
    },
    inspect: async file => {
      const found = files[file];
      return found === undefined || found.outcome === 'skipped'
        ? 'skipped'
        : found.outcome === 'too_large'
          ? 'too_large'
          : 'carry';
    },
    read: async file => {
      read.push(file);
      return files[file] ?? { outcome: 'skipped' };
    },
  };
  return { made, asked, read };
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

  test('a file past the size cap stops the carry BEFORE any file is put or read', async () => {
    const s = source(
      {
        s: [
          { name: 'a.json', kind: 'file' },
          { name: 'huge.bin', kind: 'file' },
        ],
      },
      { 's/a.json': { outcome: 'bytes', bytes: bytes('a') }, 's/huge.bin': { outcome: 'too_large' } },
    );
    const put: string[] = [];
    await expect(copySession(s.made, 's', async relative => void put.push(relative))).rejects.toThrow('too large');
    expect(put).toEqual([]);
    expect(s.read).toEqual([]);
  });

  test('a file that grew past the cap after it was looked at stops the carry', async () => {
    let looked = false;
    const made: SessionSource = {
      names: async () => [{ name: 'grew.bin', kind: 'file' }],
      inspect: async () => 'carry',
      read: async () => {
        looked = true;
        return { outcome: 'too_large' };
      },
    };
    await expect(copySession(made, 's', async () => {})).rejects.toThrow('too large');
    expect(looked).toBe(true);
  });

  test('more names than the cap stops the carry', async () => {
    const names: SessionName[] = ['a', 'b', 'c'].map(name => ({ name, kind: 'other' as const }));
    const s = source({ s: names }, {});
    await expect(copySession(s.made, 's', async () => {}, 3)).resolves.toBe(0);
    await expect(copySession(s.made, 's', async () => {}, 2)).rejects.toThrow('too many');
  });
});
