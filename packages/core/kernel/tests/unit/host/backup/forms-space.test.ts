import { describe, expect, test } from 'bun:test';
import { storedFormsDigest } from '../../../../host/backup/forms.ts';
import { decideSpace, spaceNeeded } from '../../../../host/backup/space.ts';
import { defineState } from '../../../../contract/define.ts';

const manifest = (format: number) => ({
  id: 'board',
  data: { state: [defineState({ name: 'cards', path: 'cards.json', store: 'json', format })] },
});

describe('the digest of stored forms', () => {
  test('it is the same for the same forms, and moves when a format or a worker program does', () => {
    const program = { plugin: 'board', name: 'db', digest: 'aaa' };
    const base = storedFormsDigest([manifest(1)], [program], 7);
    expect(storedFormsDigest([manifest(1)], [program], 99)).toBe(base);
    expect(storedFormsDigest([manifest(2)], [program], 7)).not.toBe(base);
    expect(storedFormsDigest([manifest(1)], [{ ...program, digest: 'bbb' }], 7)).not.toBe(base);
  });

  test('a worker program nobody could read never compares equal across builds', () => {
    const unread = { plugin: 'board', name: 'db', digest: undefined };
    expect(storedFormsDigest([manifest(1)], [unread], 7)).not.toBe(storedFormsDigest([manifest(1)], [unread], 8));
  });
});

describe('room for a copy', () => {
  const need = spaceNeeded({ files: 10, bytes: 100_000_000, biggest: 80_000_000 });
  test('the need is the copy, a block per file, the biggest file and 64 MB', () => {
    expect(need).toBe(100_000_000 + 10 * 4096 + 80_000_000 + 64_000_000);
  });
  test('enough, or a disk that will not say, is room', () => {
    expect(decideSpace({ need, free: need, sameForms: false })).toEqual({ kind: 'room' });
    expect(decideSpace({ need, free: undefined, sameForms: false })).toEqual({ kind: 'room' });
  });
  test('too little: other forms refuse with the number to free, the same forms start without a copy', () => {
    const refuse = decideSpace({ need, free: 1_000_000, sameForms: false });
    expect(refuse.kind === 'refuse' && refuse.sentence).toContain('Free 244 MB or more');
    expect(decideSpace({ need, free: 1_000_000, sameForms: true }).kind).toBe('without-copy');
  });
});
