import { describe, expect, test } from 'bun:test';
import type { RootHandle } from '@ferretry/kernel/contract';
import { ProjectWordFiles } from '../../daemon/adapters/project-words.ts';

interface Held {
  text: string;
  mtimeMs: number;
}

/** A project folder as a map of relative places; `opens` counts the files really read. */
const folder = (files: Record<string, Held>, refused: readonly string[] = []) => {
  const state = { opens: 0, reads: 0, files };
  const handle = {
    resolve: (relative: string) =>
      refused.includes(relative) ? { ok: false, error: 'link_escape' } : { ok: true, value: relative },
    openBytes: async (path: string) => {
      const file = state.files[path];
      if (file === undefined) return undefined;
      state.opens += 1;
      const bytes = new TextEncoder().encode(file.text);
      return {
        stat: async () => ({ size: bytes.length, mtimeMs: file.mtimeMs }),
        read: async () => {
          state.reads += 1;
          return bytes;
        },
        close: async () => undefined,
      };
    },
  } as unknown as RootHandle;
  const said: string[] = [];
  const reader = new ProjectWordFiles(
    { root: () => handle },
    async project => (project === 'garden' ? '/work/garden' : undefined),
    what => said.push(what),
  );
  return { state, reader, said };
};
const LIST = (term: string, desc: string): string => `language:\n  ${term}:\n    desc: ${desc}\n`;

describe('the words of a project, from the UL.yaml of its repository', () => {
  test('the root list first, then docs: the nearest place keeps a name', async () => {
    const { reader } = folder({
      'UL.yaml': { text: LIST('bed', 'The root’s bed'), mtimeMs: 1 },
      'docs/UL.yaml': { text: `${LIST('bed', 'The docs’ bed')}  heap:\n    desc: Where scraps rot\n`, mtimeMs: 1 },
    });
    expect((await reader.read('garden')).map(word => [word.term, word.meaning])).toEqual([
      ['bed', 'The root’s bed'],
      ['heap', 'Where scraps rot'],
    ]);
  });

  test('a file is read again only when its size or time moved', async () => {
    const { state, reader } = folder({ 'UL.yaml': { text: LIST('bed', 'A strip of earth'), mtimeMs: 1 } });
    await reader.read('garden');
    await reader.read('garden');
    expect(state.reads).toBe(1);
    state.files['UL.yaml'] = { text: LIST('bed', 'Another meaning'), mtimeMs: 2 };
    expect((await reader.read('garden'))[0]?.meaning).toBe('Another meaning');
    expect(state.reads).toBe(2);
  });

  test('a project nobody knows, a place that is a link and a missing file give no words and no error', async () => {
    const { reader } = folder({ 'UL.yaml': { text: LIST('bed', 'm'), mtimeMs: 1 } }, ['UL.yaml']);
    expect(await reader.read('garden')).toEqual([]);
    expect(await reader.read('shed')).toEqual([]);
  });

  test('a file over 64 KB is not read, and the others of the project still are', async () => {
    const { state, reader, said } = folder({
      'UL.yaml': { text: `language:\n  bed:\n    desc: ${'x'.repeat(70_000)}\n`, mtimeMs: 1 },
      'docs/UL.yaml': { text: LIST('heap', 'Scraps'), mtimeMs: 1 },
    });
    expect((await reader.read('garden')).map(word => word.term)).toEqual(['heap']);
    expect(state.reads).toBe(1);
    expect(said).toHaveLength(1);
  });

  test('a broken file is left out and said, and never throws', async () => {
    const { reader, said } = folder({
      'UL.yaml': { text: 'language: [unclosed', mtimeMs: 1 },
      'docs/UL.yaml': { text: LIST('heap', 'Scraps'), mtimeMs: 1 },
    });
    expect((await reader.read('garden')).map(word => word.term)).toEqual(['heap']);
    expect(said.length).toBeGreaterThan(0);
  });
});
